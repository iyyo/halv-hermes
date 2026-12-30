/** D04 在主进程复核已保存的气泡与本机图版，历史下载取报告冻结的排布。 */
import { z } from 'zod'
import { archivedBalloonSource, loadBalloonPlans, verifiedBalloonCandidates } from './cad-balloon.ts'
import { balloonCandidates } from './cad-balloon-candidates.ts'
import {
  balloonPlan, type BalloonCandidate, type BalloonPlan, type BalloonSource, type BalloonTarget,
} from './cad-balloon-contract.ts'
import { layoutBalloons } from './cad-balloon-layout.ts'
import { saveCadDownload } from './cad-file-open.ts'
import type { CadLocalResultStore } from './cad-local-result-store.ts'
import { CadActivationRejected, requestCadManagement } from './cad-management.ts'
import type { CadMeasurementArchive } from './cad-measurement-archive.ts'
import { measurementDesignOf, measurementTarget } from './cad-measurement-contract.ts'
import { reportHistory, reportMeta, reportRequest } from './cad-report-contract.ts'
import { reportSvg } from './cad-report-svg.ts'
import { isExcelWorkbook } from './cad-workbook.ts'

type Request = z.infer<typeof reportRequest>
const endpoint = '/cad/desktop/reports'
const envelope = z.object({ code: z.int(), data: z.unknown().optional(), reason: z.string().optional() })
const maxBytes = 64 * 1024 * 1024
const frozen = z.strictObject({
  meta: reportMeta, plan: balloonPlan, xlsx: z.string().min(8).max(4 * Math.ceil(maxBytes / 3)),
})
const mismatch = '检验报告与所选图版、工序或修订不符，请刷新历史记录核对。'
const invalidPoints = '检验特性或测点关联无效，请核对漏项、重复项和测点数量。'

function serviceError(code: number, reason?: string) {
  if (code === 400 || code === 422) return new Error('请核对气泡排布、测点、工序、批次和件号。')
  if (code === 401 || code === 403) return new Error('请核对桌面授权和企业检验权限。')
  if (code === 404) return new Error('图版归档或检验报告不可用，请刷新历史记录核对。')
  if (code === 409 && reason === 'INSPECTION_MISMATCH') {
    return new Error('测点或标注与归档图版不符，请核对图纸版本和检验清单。')
  }
  if (code === 409) return new Error('气泡修订、实测或报告请求已变化，请重新载入工序并核对历史记录。')
  if (code === 413) return new Error('检验报告超过服务允许的大小，请核对测点范围。')
  if (code === 429) return new Error('检验报告请求过于频繁，请稍后重试。')
  return new Error('检验报告服务暂不可用，请稍后核对历史记录。')
}

async function post(origin: URL, suffix: '' | '/history' | '/read', body: object): Promise<unknown> {
  const signal = AbortSignal.timeout(30_000)
  const response = await requestCadManagement(origin, endpoint + suffix, { body: JSON.stringify(body), signal })
    .catch((cause: unknown) => {
      if (cause instanceof CadActivationRejected) throw cause
      throw new Error('无法连接检验报告服务，请检查连接并核对历史记录。', { cause })
    })
  if (!response.ok && response.status !== 409) throw serviceError(response.status)
  const result = envelope.safeParse(await response.json().catch(() => null))
  if (!response.ok) throw serviceError(response.status, result.data?.reason)
  if (!result.success) throw new Error('检验报告服务响应无效，请刷新历史记录核对。')
  if (result.data.code !== 200) throw serviceError(result.data.code, result.data.reason)
  return result.data.data
}

function sameTarget(actual: BalloonTarget, target: BalloonTarget) {
  return actual.jobId === target.jobId && actual.operation === target.operation && actual.mode === target.mode
}

function reportPoints({ sheet }: BalloonSource, candidates: BalloonCandidate[], itemIds: string[] | undefined) {
  const selected = itemIds && new Set(itemIds)
  const expected = new Set<string>()
  for (const item of sheet.characteristics) {
    if (item.reference || (selected && !selected.has(item.id))) continue
    if (!item.id.startsWith(sheet.drawingId + '/') || item.id.includes('\0') ||
        !measurementTarget.shape.itemId.safeParse(item.id).success) {
      throw new Error(invalidPoints)
    }
    // 同一要求在不同视图可复用测点，几何一致性由 balloonCandidates 校验。
    const seen = new Set<string>()
    for (const point of item.positions) {
      if (seen.has(point.id) || !point.id.startsWith(item.id + '/') || point.id.length === item.id.length + 1 ||
          point.id.includes('\0') || !measurementTarget.shape.positionId.safeParse(point.id).success) {
        throw new Error(invalidPoints)
      }
      seen.add(point.id)
      expected.add(item.id + '\0' + point.id)
    }
  }
  if (!reportMeta.shape.pointCount.safeParse(expected.size).success) throw new Error(invalidPoints)
  const points = []
  for (const { key, number, signature, item, positions, change } of candidates) {
    for (const position of positions) {
      if (!expected.delete(item.id + '\0' + position.id)) throw new Error(invalidPoints)
      try {
        const design = measurementDesignOf(sheet, item, position)
        points.push({ key, number, signature, itemId: item.id, positionId: position.id, change, design })
      } catch (cause) {
        throw new Error('图版的测点设计信息无效，请核对检验清单。', { cause })
      }
    }
  }
  if (expected.size) throw new Error(invalidPoints)
  return points
}

function checkedLayout(source: BalloonSource, plan: BalloonPlan) {
  const candidates = verifiedBalloonCandidates(source, plan, plan)
  // 自动排布会尝试补齐空位，导出时只接受原先已保存的坐标。
  if (plan.rows.some(row => !row.retired && !row.center)) throw new Error('存在未放置的气泡，请调整后保存排布。')
  const marks = layoutBalloons(source.scene, candidates, plan.rows, false)
  const invalid = marks.find(mark => mark.issue || !mark.center)
  if (invalid) throw new Error('气泡 ' + String(invalid.number) + ' ' + (invalid.issue ?? '未放置') + '，请核对排布。')
  return { candidates, marks }
}

async function createReport(origin: URL, target: BalloonTarget, local: Awaited<ReturnType<typeof archivedBalloonSource>>,
  request: Extract<Request, { action: 'report-create' }>) {
  const { source } = local
  const { revision, batch, piece, requestId } = request
  const { current, parent, parentUnavailable } = await loadBalloonPlans(origin, target, local)
  if (current.revision !== revision) throw new Error('气泡修订已变化，请重新载入工序并保存排布。')
  if (parentUnavailable) throw new Error('父版归档不可用，无法核对继承编号与复验项，请恢复父版归档后再生成报告。')
  // 上版首次标泡或改选特性会改变复验清单。仅移动气泡不影响改版判断。
  if (request.hasParentPlan !== undefined && (request.hasParentPlan !== Boolean(parent) ||
      JSON.stringify(request.parentItemIds) !== JSON.stringify(parent?.itemIds))) {
    throw new Error('上版气泡清单已变化，请重新读取工序，核对改版差异后再生成作业表。')
  }
  const { candidates } = checkedLayout(source, current)
  // 父版可能在本版保存后才标泡。按稳定键比对变化，编号和坐标归本版。
  const delta = balloonCandidates(source, target.mode, parent ?? undefined, current.itemIds)
  if (delta.issues.length) throw new Error('气泡变更关联异常，请核对父版与本版检验特性。')
  const changes = new Map(delta.candidates.map(row => [row.key, row.change]))
  for (const row of candidates) row.change = changes.get(row.key) ?? 'new'
  const points = reportPoints(source, candidates, current.itemIds)
  const result = await post(origin, '', { ...target, revision, batch, piece, requestId, points })
  const meta = reportMeta.safeParse(result)
  if (!meta.success || !sameTarget(meta.data, target) || meta.data.requestId !== requestId ||
      meta.data.revision !== revision || meta.data.batch !== batch || meta.data.piece !== piece ||
      meta.data.pointCount !== points.length) throw new Error('检验报告回执与工件、修订或测点不符，请核对历史记录。')
  return meta.data
}

async function history(origin: URL, target: BalloonTarget, page: number) {
  const result = reportHistory.safeParse(await post(origin, '/history', { ...target, page }))
  if (!result.success) throw new Error(mismatch)
  const { rows, total } = result.data
  const count = Math.min(10, Math.max(0, total - (page - 1) * 10))
  if (rows.length !== count || rows.some(row => !sameTarget(row, target)) ||
      new Set(rows.map(row => row.id)).size !== count || new Set(rows.map(row => row.requestId)).size !== count) {
    throw new Error(mismatch)
  }
  return result.data
}

function workbookBytes(xlsx: string) {
  const bytes = Buffer.from(xlsx, 'base64')
  if (bytes.length > maxBytes || bytes.toString('base64') !== xlsx || !isExcelWorkbook(bytes)) {
    throw new Error('检验表文件无效，请重新下载。')
  }
  return bytes
}

async function download(origin: URL, target: BalloonTarget, source: BalloonSource,
  { id, format }: Extract<Request, { action: 'report-download' }>) {
  const result = frozen.safeParse(await post(origin, '/read', { ...target, id }))
  if (!result.success) throw new Error(mismatch)
  const { meta, plan, xlsx } = result.data
  if (meta.id !== id || !sameTarget(meta, target) || !sameTarget(plan, target) || meta.revision !== plan.revision) {
    throw new Error(mismatch)
  }
  const { candidates, marks } = checkedLayout(source, plan)
  if (meta.pointCount !== reportPoints(source, candidates, plan.itemIds).length) throw new Error(mismatch)
  const workbook = workbookBytes(xlsx)
  const name = (format === 'svg' ? '气泡图草稿-' : '检验表草稿-') + id + '.' + format
  const bytes = format === 'svg' ? Buffer.from(reportSvg(source, candidates, marks, meta), 'utf8') : workbook
  try {
    const { path } = await saveCadDownload(name, bytes)
    return { status: 'saved' as const, path }
  } catch (cause) {
    throw new Error('检验报告保存失败，请检查下载目录并重新下载。', { cause })
  }
}

/**
 * @param input 检验草稿创建、历史或下载请求。
 * @param store 会话内的本机图版与清单。
 * @param archive 当前图版的归档状态。
 * @param origin 已激活的管理服务。
 * @returns 草稿回执、历史页或下载目录内的保存结果。
 */
export async function drawingReport(input: unknown, store: Pick<CadLocalResultStore, 'read'>,
  archive: Pick<CadMeasurementArchive, 'ensureArchive'>, origin?: URL) {
  const parsed = reportRequest.safeParse(input)
  if (!parsed.success) throw new Error('检验报告请求无效，请核对图版、修订、工序、批次和件号。')
  if (!origin) throw new Error('请先连接企业检验报告服务。')
  const request = parsed.data
  const { jobId, operation, mode } = request
  const target = { jobId, operation, mode }
  const local = await archivedBalloonSource(request, store, archive, {
    retry: request.action !== 'report-create',
    checkReport: request.action !== 'report-history',
  })
  if (request.action === 'report-history') return history(origin, target, request.page)
  if (request.action === 'report-download') return download(origin, target, local.source, request)
  return createReport(origin, target, local, request)
}
