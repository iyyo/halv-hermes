/** D03/D04 工序范围在桌面主进程保存、复读和冻结报告之间的传递。 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { drawingBalloons } from '../src/cad-balloon.ts'
import { balloonCandidates } from '../src/cad-balloon-candidates.ts'
import { balloonPlans, type BalloonPlan, type BalloonSource, type BalloonTarget } from '../src/cad-balloon-contract.ts'
import { layoutBalloons } from '../src/cad-balloon-layout.ts'
import { saveCadDownload } from '../src/cad-file-open.ts'
import { requestCadManagement } from '../src/cad-management.ts'
import type { CadMeasurementArchive } from '../src/cad-measurement-archive.ts'
import { drawingReport } from '../src/cad-report.ts'
import type { ReportMeta } from '../src/cad-report-contract.ts'
import { jobId, parentId, scopeDrawings, sessionId } from './cad-balloon-scope-ipc.fixture.ts'

vi.mock('../src/cad-management.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/cad-management.ts')>(), requestCadManagement: vi.fn(),
}))
vi.mock('../src/cad-file-open.ts', () => ({ saveCadDownload: vi.fn() }))

const post = vi.mocked(requestCadManagement)
const saveFile = vi.mocked(saveCadDownload)
const archive = { ensureArchive: vi.fn<CadMeasurementArchive['ensureArchive']>() }
const origin = new URL('https://example.test')
const balloons = '/cad/desktop/balloons'
const reports = '/cad/desktop/reports'
const requestId = '1953f872-7adc-48be-bbd7-5aea7019a556'
const id = '633bad22-66c1-4c84-8a40-df8bfa1caf4c'
const target: BalloonTarget = { jobId, operation: '20 铣削（第1次装夹）', mode: 'group' }
const first = { ...target, jobId: parentId }
const outer = parentId + '/outerDiameter'
const hole = parentId + '/holeDiameter'
const pitch = parentId + '/pitchDiameter'
const selection = { ...target, revision: 1, batch: 'B1', piece: '01', requestId }
const create = { ...selection, sessionId, action: 'report-create' }
const download = { ...target, sessionId, action: 'report-download', id, format: 'svg' }
const meta: ReportMeta = { ...selection, id, createdAt: '2026-12-27T09:00:00Z', pointCount: 9, measuredCount: 0 }
const workbook = Buffer.from(zipSync({ '[Content_Types].xml': strToU8('<Types/>'), 'xl/workbook.xml': strToU8('<workbook/>') }))
const xlsx = workbook.toString('base64')
let root: string
let drawings: Awaited<ReturnType<typeof scopeDrawings>>

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'halv-scope-'))
  drawings = await scopeDrawings(root, archive)
})
afterAll(async () => { await rm(root, { recursive: true, force: true }) })
beforeEach(() => {
  post.mockReset()
  archive.ensureArchive.mockReset().mockResolvedValue(undefined)
  saveFile.mockReset().mockResolvedValue({ status: 'saved', path: 'downloads/report' })
})

function layout(source: BalloonSource, scope: BalloonTarget, itemIds?: string[], previous?: BalloonPlan,
  initialOrder?: string[]): BalloonPlan {
  const { candidates, retired, issues } = balloonCandidates(source, scope.mode, previous, itemIds, initialOrder)
  const marks = layoutBalloons(source.scene, candidates, [], true)
  expect([...issues, ...marks.filter(mark => mark.issue)]).toEqual([])
  const active = marks.map(({ key, number, signature, center, locked }) =>
    ({ key, number, signature, center, locked, retired: false }))
  return { ...scope, ...itemIds && { itemIds }, revision: 1, rows: [...active, ...retired] }
}

function versions() {
  const parent = layout(drawings.original, first, [outer, hole])
  const current = layout(drawings.revised, target, [hole, pitch], parent)
  return { parent, current }
}

function read(scope: BalloonTarget) {
  return drawingBalloons({ ...scope, sessionId, action: 'balloon-read' }, drawings.store, archive, origin)
}

function save(receipt: BalloonPlan & { initialOrder?: string[] }, token = requestId) {
  return drawingBalloons({ ...receipt, revision: receipt.revision - 1, sessionId, requestId: token, action: 'balloon-save' },
    drawings.store, archive, origin)
}

function report(input: unknown) {
  return drawingReport(input, drawings.store, archive, origin)
}

function respond(...replies: unknown[]) {
  for (const data of replies) post.mockResolvedValueOnce(Response.json({ code: 200, data }))
}

function sent(index: number, path: string): unknown {
  const call = post.mock.calls[index]
  if (!call?.[2]) throw new Error('缺少主进程请求体')
  expect(call[1]).toBe(path)
  return JSON.parse(call[2].body)
}

it.each([
  { scope: first, itemIds: [hole, pitch], count: 2 },
  { scope: { ...first, operation: '20 铣削（第2次装夹）' }, itemIds: [outer], count: 1 },
  { scope: { ...first, mode: 'hole' as const }, itemIds: [hole], count: 8 },
])('saves and reopens $scope.operation / $scope.mode with its own complete selection', async ({ scope, itemIds, count }) => {
  const plan = layout(drawings.original, scope, itemIds)
  expect(plan.rows).toHaveLength(count)
  respond({ ...scope, revision: 0, rows: [] }, plan, plan)
  await expect(save({ ...plan, itemIds: itemIds.map(value => ' ' + value + ' ') })).resolves.toEqual(plan)
  expect(balloonPlans.parse(await read(scope))).toEqual({ current: plan, parent: null })
  expect(sent(0, balloons + '/read')).toEqual(scope)
  expect(sent(1, balloons)).toEqual({ ...plan, revision: 0, requestId })
  expect(sent(2, balloons + '/read')).toEqual(scope)
})

it('distinguishes a missing inspection manifest from a concurrent edit', async () => {
  const plan = layout(drawings.original, first, [hole])
  respond({ ...first, revision: 0, rows: [] })
  post.mockResolvedValueOnce(Response.json({ code: 409, reason: 'INSPECTION_MISMATCH' }, { status: 409 }))
  await expect(save(plan)).rejects.toThrow('旧图缺少清单时，请全选后保存')
  respond({ ...first, revision: 0, rows: [] })
  post.mockResolvedValueOnce(Response.json({ code: 409 }, { status: 409 }))
  await expect(save(plan)).rejects.toThrow('气泡编号或版本已变化')
})

it('replays first numbering in check order and reports the saved numbers with the scope in drawing order', async () => {
  const initialOrder = [pitch, hole]
  const plan = layout(drawings.original, first, [hole, pitch], undefined, initialOrder)
  const request = { ...plan, initialOrder }
  expect(plan.rows.map(row => [row.number, row.key])).toEqual([
    [1, JSON.stringify([pitch, null])], [2, JSON.stringify([hole, null])],
  ])
  respond({ ...first, revision: 0, rows: [] })
  post.mockRejectedValueOnce(new TypeError('offline'))
  await expect(save(request)).rejects.toThrow('无法连接')
  const receipt = { ...meta, ...first }
  respond(plan, plan, plan, plan, receipt)
  await expect(save(request)).resolves.toEqual(plan)
  expect(balloonPlans.parse(await read(first))).toEqual({ current: plan, parent: null })
  await expect(report({ ...create, ...first })).resolves.toEqual(receipt)
  for (const index of [0, 2, 4, 5]) expect(sent(index, balloons + '/read')).toEqual(first)
  for (const index of [1, 3]) expect(sent(index, balloons)).toEqual({ ...plan, revision: 0, requestId })
  const diameter = drawings.original.sheet.characteristics.find(item => item.id === hole)
  if (!diameter) throw new Error('缺少八孔孔径')
  const body = sent(6, reports)
  expect(body).not.toHaveProperty('initialOrder')
  expect(body).toMatchObject({ ...selection, ...first, points: [
    { itemId: pitch, positionId: pitch + '/group', number: 1 },
    ...diameter.positions.map(position => ({ itemId: hole, positionId: position.id, number: 2 })),
  ] })
})

it('rejects incomplete, substituted and misnumbered first selections before writing', async () => {
  const plan = layout(drawings.original, first, [hole, pitch])
  for (const initialOrder of [[hole], [hole, outer], [hole, pitch, outer], [pitch, hole]]) {
    respond({ ...first, revision: 0, rows: [] })
    await expect(save({ ...plan, initialOrder })).rejects.toThrow('编号或版本')
  }
  expect(post.mock.calls.every(call => call[1] === balloons + '/read')).toBe(true)
})

it('blocks initial order on a saved revision, a switched replay scope and an inherited revision', async () => {
  const itemIds = [hole, pitch]
  const reversed = [pitch, hole]
  const plan = layout(drawings.original, first, itemIds)
  for (const forged of [
    { ...plan, itemIds: [hole], initialOrder: itemIds },
    { ...plan, initialOrder: reversed },
    { ...layout(drawings.original, first, itemIds, undefined, reversed), initialOrder: reversed },
    { ...plan, revision: 2, initialOrder: itemIds },
  ]) {
    respond(plan)
    await expect(save(forged)).rejects.toThrow('编号或版本')
  }
  for (const initialOrder of [itemIds, reversed]) {
    const child = layout(drawings.revised, target, itemIds, undefined, initialOrder)
    respond({ ...target, revision: 0, rows: [] }, plan)
    await expect(save({ ...child, initialOrder })).rejects.toThrow('编号或版本')
  }
  expect(post.mock.calls.every(call => call[1] === balloons + '/read')).toBe(true)
})

it('checks inherited numbers against the parent selection and reopens both scopes', async () => {
  const { parent, current } = versions()
  respond({ ...target, revision: 0, rows: [] }, parent, current, current, parent)
  await expect(save(current)).resolves.toEqual(current)
  expect(sent(0, balloons + '/read')).toEqual(target)
  expect(sent(1, balloons + '/read')).toEqual(first)
  expect(sent(2, balloons)).toEqual({ ...current, revision: 0, requestId })
  expect(balloonPlans.parse(await read(target))).toEqual({ current, parent })
  expect(current.rows.map(row => [row.number, row.retired])).toEqual([[2, false], [3, false], [1, true]])
})

it('retires a removed dimension on the first version and restores its number when returning to the whole drawing', async () => {
  const initial = layout(drawings.original, first, [hole, pitch])
  const narrowed = { ...layout(drawings.original, first, [hole], initial), revision: 2 }
  respond(initial, narrowed, narrowed)
  await expect(save(narrowed)).resolves.toEqual(narrowed)
  expect(balloonPlans.parse(await read(first)).current.rows).toEqual([
    initial.rows[0], { ...initial.rows[1], retired: true },
  ])
  const whole = { ...layout(drawings.original, first, undefined, narrowed), revision: 3 }
  const nextId = 'c914350e-f871-4b49-b09a-3589e8eac609'
  respond(narrowed, whole)
  await expect(save({ ...whole, itemIds: undefined }, nextId)).resolves.toEqual(whole)
  expect(sent(4, balloons)).toEqual({ ...whole, revision: 2, requestId: nextId })
  expect(whole.rows).toHaveLength(drawings.original.sheet.characteristics.length)
  expect(whole.rows[1]).toMatchObject({ key: initial.rows[1]?.key, number: 2, retired: false })
})

it('rejects malformed or duplicate IDs before archive access and keeps scope out of read and report targets', async () => {
  const plan = layout(drawings.original, first, [hole])
  for (const itemIds of [[], [' '], ['x'.repeat(513)], [hole, ' ' + hole], Array.from({ length: 2049 }, (_, i) => String(i))]) {
    await expect(save({ ...plan, itemIds })).rejects.toThrow('请求无效')
    await expect(save({ ...plan, initialOrder: itemIds })).rejects.toThrow('请求无效')
  }
  const forgedTarget = { ...first, itemIds: [hole] }
  await expect(read(forgedTarget)).rejects.toThrow('请求无效')
  for (const input of [create, download, { ...target, sessionId, action: 'report-history', page: 1 }]) {
    await expect(report({ ...input, itemIds: [outer] })).rejects.toThrow('请求无效')
  }
  expect(archive.ensureArchive).not.toHaveBeenCalled()
  expect(post).not.toHaveBeenCalled()
})

it('blocks one missing hole, an extra valid dimension, an unknown ID and a partial whole-drawing save', async () => {
  const scope: BalloonTarget = { ...first, mode: 'hole' }
  const plan = layout(drawings.original, scope, [hole])
  const extra = layout(drawings.original, scope, [hole, pitch])
  const empty = { ...scope, revision: 0, rows: [] }
  for (const forged of [
    { ...plan, rows: plan.rows.slice(1) }, { ...plan, rows: extra.rows },
    { ...plan, itemIds: [hole, parentId + '/missing'] }, { ...plan, itemIds: undefined },
  ]) {
    respond(empty)
    await expect(save(forged)).rejects.toThrow('编号或版本')
  }
  expect(post.mock.calls.map(call => call[1])).toEqual(Array(4).fill(balloons + '/read'))
})

it('rejects a reference length even when every requested measurable row is present', async () => {
  const { shaft } = drawings
  const scope = { ...first, jobId: shaft.sheet.versionId }
  const item = shaft.sheet.characteristics.find(row => !row.reference)
  const reference = shaft.sheet.characteristics.find(row => row.reference)
  if (!item || !reference) throw new Error('阀杆清单缺少实测项或参考项')
  const plan = layout(shaft, scope, [item.id])
  respond({ ...scope, revision: 0, rows: [] })
  await expect(save({ ...plan, itemIds: [item.id, reference.id] })).rejects.toThrow('编号或版本')
  expect(post).toHaveBeenCalledTimes(1)
})

it('distinguishes an explicit selection of all items from an omitted scope in receipts and retries', async () => {
  const whole = layout(drawings.original, first)
  const itemIds = drawings.original.sheet.characteristics.filter(item => !item.reference).map(item => item.id)
  const explicit = { ...whole, itemIds }
  respond({ ...first, revision: 0, rows: [] }, whole)
  await expect(save(explicit)).rejects.toThrow('回执')
  respond(whole)
  await expect(save(explicit)).rejects.toThrow('编号或版本')
  expect(post).toHaveBeenCalledTimes(3)
  respond(explicit, explicit)
  await expect(save(explicit)).resolves.toEqual(explicit)
  expect(sent(4, balloons)).toEqual(sent(1, balloons))
})

it.each(['current', 'parent'] as const)('blocks reopen and report creation when the %s plan lost its scope', async (key) => {
  const plans = versions()
  plans[key] = { ...plans[key], itemIds: undefined }
  respond(plans.current, plans.parent, plans.current, plans.parent)
  await expect(read(target)).rejects.toThrow('编号或版本')
  await expect(report(create)).rejects.toThrow('编号或版本')
  expect(post.mock.calls.every(call => call[1] === balloons + '/read')).toBe(true)
})

it('requires review when the selected parent characteristics changed after preview', async () => {
  const { current, parent } = versions()
  respond(current, parent, current, parent, meta)
  await expect(report({ ...create, hasParentPlan: true, parentItemIds: [pitch] })).rejects.toThrow('上版气泡清单已变化')
  expect(post).toHaveBeenCalledTimes(2)
  await expect(report({ ...create, hasParentPlan: true, parentItemIds: parent.itemIds })).resolves.toEqual(meta)
  expect(sent(4, reports)).not.toHaveProperty('parentItemIds')
})

it('creates the report from the stored scope with all eight hole positions and one pitch circle', async () => {
  const { current, parent } = versions()
  respond(current, parent, meta)
  await expect(report(create)).resolves.toEqual(meta)
  expect(sent(0, balloons + '/read')).toEqual(target)
  expect(sent(1, balloons + '/read')).toEqual(first)
  const diameter = drawings.revised.sheet.characteristics.find(item => item.id === hole)
  if (!diameter) throw new Error('缺少八孔孔径')
  expect(diameter.positions).toHaveLength(8)
  const points = diameter.positions.map(position => ({
    itemId: hole, positionId: position.id, number: 2, change: 'recheck', design: { nominal: 8 },
  }))
  points.push({
    itemId: pitch, positionId: pitch + '/group', number: 3, change: 'new', design: { nominal: 86 },
  })
  expect(sent(2, reports)).toMatchObject({ ...selection, points })
})

it('downloads only the frozen balloons and workbook without reopening either live layout', async () => {
  const { current } = versions()
  const frozen = { meta, plan: current, xlsx }
  respond(frozen, frozen)
  for (const format of ['xlsx', 'svg']) {
    await expect(report({ ...download, format })).resolves.toMatchObject({ status: 'saved' })
  }
  expect(post).toHaveBeenCalledTimes(2)
  for (const index of [0, 1]) expect(sent(index, reports + '/read')).toEqual({ ...target, id })
  expect(saveFile).toHaveBeenNthCalledWith(1, '检验表草稿-' + id + '.xlsx', workbook)
  const svg = saveFile.mock.calls[1]?.[1].toString()
  expect(svg).toContain(target.operation)
  expect(svg?.match(/data-number="\d+" data-item-id="[^"]+"/gu)).toEqual([
    'data-number="02" data-item-id="' + hole + '"', 'data-number="03" data-item-id="' + pitch + '"',
  ])
})

it('blocks missing or substituted frozen selections before writing either file', async () => {
  const { current } = versions()
  for (const itemIds of [undefined, [outer, pitch]]) {
    for (const format of ['xlsx', 'svg']) {
      respond({ meta, plan: { ...current, itemIds }, xlsx })
      await expect(report({ ...download, format })).rejects.toThrow('编号或版本')
    }
  }
  expect(saveFile).not.toHaveBeenCalled()
})
