/** Obtain geometry locally, then bind process-specific balloon numbering to the archived version. */
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { balloonCandidates, legacyThreadSignatures } from './cad-balloon-candidates.ts'
import {
  balloonPlan, balloonRequest, balloonSource, type BalloonPlan, type BalloonPlans,
  type BalloonSource, type BalloonTarget,
} from './cad-balloon-contract.ts'
import { balloonScene } from './cad-balloon-scene.ts'
import { feedbackHole } from './cad-feedback-contract.ts'
import { inspectionDrawing } from './cad-inspection-read.ts'
import type { CadLocalResultStore } from './cad-local-result-store.ts'
import { CadActivationRejected, requestCadManagement } from './cad-management.ts'
import type { CadMeasurementArchive } from './cad-measurement-archive.ts'
import { assertReportDimensions } from './cad-report-audit.ts'

type Store = Pick<CadLocalResultStore, 'read'>
type Drawing = Awaited<ReturnType<typeof inspectionDrawing>>
type LocalSource = Awaited<ReturnType<typeof localSource>>
const envelope = z.object({ code: z.int(), data: z.unknown().optional(), reason: z.string().optional() })
const savedKey = z.tuple([z.string(), z.string().nullable()])
const mismatch = '气泡草稿与图版或工序不符，请重新读取。'
const stale = '气泡编号或版本已变化，请重新读取后核对。'

class ArchiveUnavailable extends Error {}

function serviceError(code: number, reason?: string) {
  if (code === 401 || code === 403) return new Error('请核对桌面授权和企业成员权限。')
  if (code === 404) return new ArchiveUnavailable('图版归档不可用，请核对图版或稍后重试。')
  if (code === 409 && reason === 'INSPECTION_MISMATCH') {
    return new Error('检验范围与归档清单不符，请核对特性。旧图缺少清单时，请全选后保存。')
  }
  if (code === 409) return new Error(stale)
  if (code === 400) return new Error('请核对工序、检验范围和气泡位置。')
  return new Error('气泡服务暂不可用，请稍后重试。')
}

async function post(origin: URL, body: BalloonTarget | (BalloonPlan & { requestId: string })) {
  const path = 'requestId' in body ? '/cad/desktop/balloons' : '/cad/desktop/balloons/read'
  const signal = AbortSignal.timeout(15_000)
  const response = await requestCadManagement(origin, path, { body: JSON.stringify(body), signal }).catch((cause: unknown) => {
    if (cause instanceof CadActivationRejected) throw cause
    throw new Error('无法连接气泡服务，请检查连接后重试。', { cause })
  })
  if (!response.ok && response.status !== 409) throw serviceError(response.status)
  const result = envelope.safeParse(await response.json().catch(() => null))
  if (!response.ok) throw serviceError(response.status, result.data?.reason)
  if (!result.success) throw new Error('气泡服务响应无效，请稍后重试。')
  if (result.data.code !== 200) throw serviceError(result.data.code, result.data.reason)
  const plan = balloonPlan.safeParse(result.data.data)
  if (!plan.success || plan.data.jobId !== body.jobId || plan.data.operation !== body.operation ||
      plan.data.mode !== body.mode || (plan.data.revision === 0) !== (plan.data.rows.length === 0) ||
      (!plan.data.revision && plan.data.itemIds)) throw new Error(mismatch)
  if ('requestId' in body && (plan.data.revision !== body.revision + 1 ||
      !isDeepStrictEqual(plan.data.itemIds, body.itemIds) || !isDeepStrictEqual(plan.data.rows, body.rows))) {
    throw new Error('保存回执与当前布局不符，请重新读取后核对。')
  }
  return plan.data
}

/**
 * @param origin 已激活的管理服务。
 * @param target 当前图版、工序及编号方式。
 * @param local 同会话图版及直接父版的本机读取入口。
 * @returns 本版和父版草稿。已有本版草稿时单独标记父版归档缺失。
 */
export async function loadBalloonPlans(origin: URL, target: BalloonTarget, local: LocalSource): Promise<BalloonPlans> {
  const { source } = local
  const current = await post(origin, target)
  if (!source.parentId) return { current, parent: null }
  try {
    const parent = await post(origin, { ...target, jobId: source.parentId })
    if (!parent.revision) return { current, parent: null }
    const file = await local.readParent()
    if (!file) throw new ArchiveUnavailable('本机缺少可核对的父版图纸。')
    if (file.sheet.versionId !== parent.jobId || file.sheet.drawingId !== source.sheet.drawingId ||
        file.sheet.part !== source.sheet.part) throw new Error(mismatch)
    verifiedBalloonCandidates(sourceOf(file), parent, parent)
    return { current, parent }
  } catch (cause) {
    if (!(cause instanceof ArchiveUnavailable)) throw cause
    if (current.revision > 0) return { current, parent: null, parentUnavailable: true }
    throw new Error('父版归档不可用，无法核对继承编号。请恢复父版归档后再首次保存本版气泡草稿。', { cause })
  }
}

// 停用行不在本版候选中，不能仅与草稿自身比对。保留祖先版本的编号和锁定位置。
function checkRetiredKey(source: BalloonSource, plan: BalloonPlan, key: string) {
  let value: unknown
  try {
    value = JSON.parse(key)
  } catch (cause) {
    throw new Error(stale, { cause })
  }
  const parsed = savedKey.safeParse(value)
  if (!parsed.success || JSON.stringify(parsed.data) !== key) throw new Error(stale)
  const [item, hole] = parsed.data
  const prefix = source.sheet.drawingId + '/'
  if (!item.startsWith(prefix) || item.length === prefix.length || item.includes('\0')) throw new Error(stale)
  if (hole === null) return
  const instance = feedbackHole(hole)
  const group = /^g\d+(?=\/)/u.exec(item.slice(prefix.length))?.[0]
  if (plan.mode !== 'hole' || source.sheet.part !== 'flange' || !instance || instance.groupId !== group) throw new Error(stale)
}

/**
 * @param source 本机核对后的图版。
 * @param proposed 待核对的完整排布，含停用号。
 * @param baseline 编号继承依据，首次编号时可省略。
 * @param initialOrder 无历史编号时由操作员指定的特性顺序。
 * @returns 与排布逐项匹配的活动特性和测点。
 */
export function verifiedBalloonCandidates(
  source: BalloonSource, proposed: BalloonPlan, baseline?: BalloonPlan, initialOrder?: string[],
) {
  const { candidates, retired, issues } = balloonCandidates(source, proposed.mode, baseline, proposed.itemIds, initialOrder)
  const rows = new Map(proposed.rows.map(row => [row.key, row]))
  if (issues.length || !candidates.length || candidates.length + retired.length !== rows.size) throw new Error(stale)
  for (const candidate of candidates) {
    const row = rows.get(candidate.key)
    if (!row || row.retired || row.signature !== candidate.signature || row.number !== candidate.number) throw new Error(stale)
  }
  // 首版只有缩小工序范围才能停用气泡，原号必须属于本图且签名一致。
  const original = retired.length && !source.parentId
    ? new Map(balloonCandidates(source, proposed.mode).candidates.map(row => [row.key, row.signature]))
    : undefined
  for (const row of retired) {
    if (!isDeepStrictEqual(rows.get(row.key), row)) throw new Error(stale)
    if (original && original.get(row.key) !== row.signature) throw new Error(stale)
    checkRetiredKey(source, proposed, row.key)
  }
  return candidates
}

function sourceOf({ sheet, parentId, drawing }: Drawing, legacy?: Record<string, string>) {
  return balloonSource.parse({
    ...legacy && { legacyThreadSignatures: legacy },
    sheet, parentId, scene: balloonScene(drawing, sheet),
  })
}

async function localSource(store: Store, sessionId: string, jobId: string, checkReport = false) {
  const file = await inspectionDrawing({ action: 'inspection-read', sessionId, jobId }, store)
  if (file.sheet.versionId !== jobId || file.parentId === jobId) throw new Error(mismatch)
  if (checkReport) assertReportDimensions(jobId, file.maiyulaoAudit)
  const { sheet, parentId } = file
  const thread = sheet.part === 'stem' && sheet.characteristics.some(item =>
    item.designation === null && /-thread-(?:internal|external)$/u.test(item.featureId))
  // 螺纹兼容比对和草稿核对共用同一次父版读取。父版不可用时仍可预览本版。
  let pending: Promise<Drawing | undefined> | undefined
  function readParent() {
    if (!parentId) return
    pending ??= inspectionDrawing({ action: 'inspection-read', sessionId, jobId: parentId }, store).catch(() => undefined)
    return pending
  }
  const parent = thread ? await readParent() : undefined
  const legacy = parent?.sheet.versionId === parentId ? legacyThreadSignatures(sheet, parent.sheet) : undefined
  return { source: sourceOf(file, legacy), readParent }
}

/**
 * @param request 当前会话与图版。
 * @param store 本机图纸记录。
 * @param archive 实测与检验草稿共用的归档任务。
 * @param options 读取时可重试归档。创建和下载报告时先核对当前版的尺寸异常。
 * @returns 从同一份清单读取的图面、检验特性和按需核对父版的本机入口。
 */
export async function archivedBalloonSource(request: { sessionId: string; jobId: string }, store: Store,
  archive: Pick<CadMeasurementArchive, 'ensureArchive'>, options: { retry: boolean; checkReport?: boolean }) {
  const { sessionId, jobId } = request
  const local = await localSource(store, sessionId, jobId, options.checkReport)
  const item = local.source.sheet.characteristics.find(row => !row.reference && row.positions.length)
  const position = item?.positions[0]
  if (!item || !position) throw new Error('本版缺少可标泡的检验特性。')
  await archive.ensureArchive({ sessionId, jobId, itemId: item.id, positionId: position.id }, options.retry)
  return local
}

/**
 * @param input Narrow IPC request. Geometry and parent IDs always come from the selected delivery.
 * @param store Session-owned local drawing store.
 * @param archive Upload coordination shared with measurements.
 * @param origin Activated enterprise service.
 * @returns Local preview, saved plans for comparison or a verified save receipt.
 */
export async function drawingBalloons(input: unknown, store: Store,
  archive: Pick<CadMeasurementArchive, 'ensureArchive'>, origin?: URL) {
  const parsed = balloonRequest.safeParse(input)
  if (!parsed.success || (parsed.data.action === 'balloon-save' && parsed.data.revision === Number.MAX_SAFE_INTEGER)) {
    throw new Error('气泡请求无效，请核对图版、工序和编号。')
  }
  const request = parsed.data
  const { sessionId, jobId } = request
  if (request.action === 'balloon-source') return (await localSource(store, sessionId, jobId)).source
  if (!origin) throw new Error('请先连接企业气泡服务。')
  const { operation, mode } = request
  const target = { jobId, operation, mode }
  const local = await archivedBalloonSource(request, store, archive, { retry: request.action === 'balloon-read' })
  const { source } = local
  const plans = await loadBalloonPlans(origin, target, local)
  if (plans.current.revision) verifiedBalloonCandidates(source, plans.current, plans.current)
  if (request.action === 'balloon-read') return plans
  const { rows, revision, requestId, initialOrder } = request
  if (initialOrder && revision > 0) throw new Error(stale)
  // 模型空间纵坐标取反可产生 -0，JSON 回执中的同一坐标为 0。
  for (const { center } of rows) {
    if (!center) continue
    if (Object.is(center[0], -0)) center[0] = 0
    if (Object.is(center[1], -0)) center[1] = 0
  }
  const proposed = { ...target, rows, revision, ...request.itemIds && { itemIds: request.itemIds } }
  // A lost receipt can be replayed with its original ID. The server checks the payload atomically.
  const baseline = plans.current.revision ? plans.current : plans.parent ?? undefined
  if (plans.current.revision === revision) verifiedBalloonCandidates(source, proposed, baseline, initialOrder)
  else {
    if (plans.current.revision !== revision + 1 || !isDeepStrictEqual(plans.current.itemIds, request.itemIds) ||
        !isDeepStrictEqual(plans.current.rows, rows)) throw new Error(stale)
    if (initialOrder) verifiedBalloonCandidates(source, proposed, undefined, initialOrder)
  }
  return post(origin, { ...proposed, requestId })
}
