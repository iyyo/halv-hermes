/** D04 主进程使用真实图纸清单和排布，仅隔离管理服务与下载目录。 */
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { drawingBalloons } from '../src/cad-balloon.ts'
import { balloonCandidates } from '../src/cad-balloon-candidates.ts'
import { balloonSource, type BalloonMode, type BalloonPlan, type BalloonSource } from '../src/cad-balloon-contract.ts'
import { layoutBalloons } from '../src/cad-balloon-layout.ts'
import { saveCadDownload } from '../src/cad-file-open.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, flangeVersion, type FlangeVersion } from '../src/cad-flange-manifest.ts'
import { inspectionDrawing } from '../src/cad-inspection-read.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { CadLocalResultStore } from '../src/cad-local-result-store.ts'
import { CadActivationRejected, requestCadManagement } from '../src/cad-management.ts'
import type { CadMeasurementArchive } from '../src/cad-measurement-archive.ts'
import { measurementDesign } from '../src/cad-measurement-contract.ts'
import { stemVersion, type StemVersion } from '../src/cad-part-version.ts'
import { drawingReport } from '../src/cad-report.ts'
import { reportMeta, type ReportMeta } from '../src/cad-report-contract.ts'
import { stemInspection, stemManifest } from '../src/cad-stem-manifest.ts'

vi.mock('../src/cad-management.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/cad-management.ts')>(), requestCadManagement: vi.fn(),
}))
vi.mock('../src/cad-file-open.ts', () => ({ saveCadDownload: vi.fn() }))
vi.mock('../src/cad-inspection-read.ts', { spy: true })

const post = vi.mocked(requestCadManagement)
const save = vi.mocked(saveCadDownload)
const archive = { ensureArchive: vi.fn<CadMeasurementArchive['ensureArchive']>() }
const origin = new URL('https://example.test')
const endpoint = '/cad/desktop/reports'
const plans = '/cad/desktop/balloons/read'
const sessionId = 'report/session'
const parentId = '9e598f61-8956-4733-803e-9518fe03b5a8'
const jobId = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
const stemId = '1f846653-70b1-47cc-8e35-e155d187f620'
const id = '633bad22-66c1-4c84-8a40-df8bfa1caf4c'
const target = { jobId, operation: '精加工', mode: 'hole' } as const
const selection = { ...target, revision: 3, batch: 'B1', piece: '01', requestId: '1953f872-7adc-48be-bbd7-5aea7019a556' }
const create = { ...selection, sessionId, action: 'report-create' }
const history = { ...target, sessionId, action: 'report-history', page: 1 }
const download = { ...target, sessionId, action: 'report-download', id, format: 'xlsx' }
const meta: ReportMeta = { ...selection, id, createdAt: '2026-12-27T09:00:00Z', pointCount: 6, measuredCount: 1 }
const workbook = Buffer.from(zipSync({ '[Content_Types].xml': strToU8('<Types/>'), 'xl/workbook.xml': strToU8('<workbook/>') }))
const xlsx = workbook.toString('base64')
const payload = z.object({ points: z.array(z.strictObject({
  key: z.string(), number: z.int(), signature: z.string(), itemId: z.string(), positionId: z.string(),
  change: z.string(), design: measurementDesign,
})) })
let root: string
let store: CadLocalResultStore
let original: BalloonSource
let revised: BalloonSource
let parent: BalloonPlan
let current: BalloonPlan

async function deliver(versionId: string, part: { flange?: FlangeVersion; stem?: StemVersion }, manifest: unknown,
  inspect: (drawing: ReturnType<typeof parseLocalDrawing>) => unknown) {
  const drawing = parseLocalDrawing(JSON.stringify(manifest))
  const sheet = JSON.stringify({ versionId, ...part, drawing, inspection: inspect(drawing), cadReadback: null })
  const folder = await mkdtemp(join(root, 'HALV-CAD-'))
  const dwgPath = join(folder, '零件.dwg')
  await writeFile(dwgPath, 'AC1015'.padEnd(1200))
  await writeFile(join(folder, '图纸特性.json'), sheet)
  const featureHash = createHash('sha256').update(sheet).digest('hex')
  await store.save(sessionId, { jobId: versionId, ...part, dwgPath, featureHash, summary: '检验草稿' })
  const input = { sessionId, jobId: versionId, action: 'balloon-source' }
  return balloonSource.parse(await drawingBalloons(input, store, archive))
}

function flangeSource(versionId: string) {
  const first = versionId === parentId
  const flange = flangeVersion.parse({ drawingId: parentId, parentId: first ? undefined : parentId, recipe: {
    units: 'mm', outerDiameter: 200, boreDiameter: 80, pitchDiameter: 150, startAngleDegrees: 0,
    direction: 'counterclockwise', holeCount: first ? 4 : 2, holeDiameter: first ? 18 : 20, thickness: first ? undefined : 24,
  } })
  return deliver(versionId, { flange }, flangeManifest(flange), drawing => flangeInspection(versionId, flange, drawing))
}

function layout(source: BalloonSource, mode: BalloonMode, previous?: BalloonPlan): BalloonPlan {
  const { candidates, retired, issues } = balloonCandidates(source, mode, previous)
  const marks = layoutBalloons(source.scene, candidates, [], true)
  expect([...issues, ...marks.filter(mark => mark.issue)]).toEqual([])
  const active = marks.map(({ key, number, signature, center, locked }) =>
    ({ key, number, signature, center, locked, retired: false }))
  return { ...target, jobId: source.sheet.versionId, mode, revision: 3, rows: [...active, ...retired] }
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'halv-report-'))
  store = new CadLocalResultStore(join(root, 'records'), root)
  original = await flangeSource(parentId)
  revised = await flangeSource(jobId)
  parent = layout(original, 'hole')
  current = layout(revised, 'hole', parent)
})
afterAll(async () => { await rm(root, { recursive: true, force: true }) })
beforeEach(() => {
  archive.ensureArchive.mockReset().mockResolvedValue(undefined)
  post.mockReset()
  save.mockReset().mockResolvedValue({ status: 'saved', path: 'downloads/report' })
})

function invoke(input: unknown) {
  return drawingReport(input, store, archive, origin)
}

function respond(...data: unknown[]) {
  for (const row of data) post.mockResolvedValueOnce(Response.json({ code: 200, data: row }))
}

function sent(index: number, path: string): unknown {
  const call = post.mock.calls[index]
  if (!call?.[2]) throw new Error('缺少报告请求体')
  expect(call[0]).toEqual(origin)
  expect(call[1]).toBe(path)
  expect(call[2].signal.aborted).toBe(false)
  return JSON.parse(call[2].body)
}

it('keeps saved numbers when a late parent uses conflicting numbers and compares changes by key', async () => {
  const late = { ...parent, rows: parent.rows.map(row => ({ ...row, number: 9 - row.number })) }
  respond(current, late, meta)
  await expect(invoke({ ...create, batch: ' B1 ', piece: ' 01 ' })).resolves.toEqual(meta)
  expect(archive.ensureArchive).toHaveBeenCalledWith(expect.objectContaining({ sessionId, jobId }), false)
  expect(sent(0, plans)).toEqual(target)
  expect(sent(1, plans)).toEqual({ ...target, jobId: parentId })
  const body = sent(2, endpoint)
  const { points } = payload.parse(body)
  expect(body).toEqual({ ...selection, points })
  expect(points.map(point => [point.number, point.change])).toEqual([
    [1, 'same'], [2, 'same'], [3, 'recheck'], [5, 'recheck'], [7, 'same'], [8, 'new'],
  ])
  expect(points[2]).toMatchObject({ itemId: parentId + '/holeDiameter',
    design: { drawingId: parentId, nominal: 20, positionLabel: '通孔 1', cadValue: null, handle: null } })
  const pitch = parentId + '/pitchDiameter'
  expect(points[4]).toMatchObject({ itemId: pitch, positionId: pitch + '/group', key: JSON.stringify([pitch, null]) })
  expect(points.map(point => point.key)).toEqual(current.rows.filter(row => !row.retired).map(row => row.key))
})

it('merges equivalent projections, retains grouped points and rejects a repeated point within one item', async () => {
  const prior = layout(original, 'group')
  const group = layout(revised, 'group', prior)
  const file = await inspectionDrawing({ sessionId, jobId, action: 'inspection-read' }, store)
  const { characteristics } = file.sheet
  const holes = characteristics.find(item => item.featureId === 'holes' && item.positions.length === 2)
  if (!holes) throw new Error('缺少通孔测点')
  const anchor = revised.scene.anchors[holes.dimensionId]
  if (!anchor) throw new Error('缺少孔径标注')
  const repeat = { ...holes, views: ['端视图'], positions: holes.positions.slice(0, 1),
    readback: { anchor, handle: 'AC', value: 20.0000000002 } }
  const projections = { ...file, sheet: { ...file.sheet, characteristics: [...characteristics, repeat] } }
  vi.mocked(inspectionDrawing).mockResolvedValueOnce(projections)
  respond(group, prior, { ...meta, mode: 'group' })
  await invoke({ ...create, mode: 'group' })
  const { points } = payload.parse(sent(2, endpoint))
  expect(points.map(point => point.number)).toEqual([1, 2, 3, 3, 4, 5])
  expect(new Set(points.map(point => point.positionId)).size).toBe(6)
  for (const index of [2, 3]) expect(points[index]?.design).toMatchObject({ handle: 'AC', cadValue: 20.0000000002 })
  repeat.positions = repeat.positions.map(point => ({ ...point, center: [0, 0] }))
  vi.mocked(inspectionDrawing).mockResolvedValueOnce(projections)
  respond(group, prior)
  await expect(invoke({ ...create, mode: 'group' })).rejects.toThrow('编号或版本')
  repeat.positions = holes.positions.slice(0, 1)
  holes.positions.push(...repeat.positions)
  vi.mocked(inspectionDrawing).mockResolvedValueOnce(file)
  respond(group, prior)
  await expect(invoke({ ...create, mode: 'group' })).rejects.toThrow('重复')
  holes.positions.pop()
  holes.positions = holes.positions.map(point => ({ ...point, id: stemId + '/' + point.id }))
  vi.mocked(inspectionDrawing).mockResolvedValueOnce(file)
  respond(group, prior)
  await expect(invoke({ ...create, mode: 'group' })).rejects.toThrow('测点关联')
  expect(post).toHaveBeenCalledTimes(9)
})

it('keeps two square directions, sample limits and no reference length in a first stem report', async () => {
  const stem = stemVersion.parse({ drawingId: stemId, recipe: { units: 'mm', segments: [
    { diameter: 30, length: 50, square: { side: 14, length: 18, angleDegrees: 0 } },
    { diameter: 40, length: 90, designation: 'k6' }, { diameter: 24, length: 40 },
  ] } })
  const source = await deliver(stemId, { stem }, stemManifest(stem.recipe, stemId), () => stemInspection(stem.recipe, stemId))
  const plan = layout(source, 'group')
  respond(plan, { ...meta, jobId: stemId, mode: 'group', pointCount: plan.rows.length + 1 })
  await invoke({ ...create, jobId: stemId, mode: 'group' })
  const { points } = payload.parse(sent(1, endpoint))
  expect(points.every(row => row.change === 'initial' && row.design.dimensionId !== 'total-length')).toBe(true)
  expect(points.map(row => row.design)).toContainEqual(expect.objectContaining({ nominal: 40, lowerLimit: 40.002, upperLimit: 40.018 }))
  const sides = points.filter(row => row.design.positionLabel.startsWith('对边'))
  expect(sides.map(row => row.design.positionLabel)).toEqual(['对边 0°', '对边 90°'])
  expect(sides[0]?.number).toBe(sides[1]?.number)
})

it('rejects forged IPC fields, invalid scopes, foreign sessions and failed archives before requesting reports', async () => {
  for (const invalid of [{ ...create, points: [] }, { ...create, revision: 0 }, { ...create, batch: ' ' },
    { ...history, page: 0 }, { ...download, format: 'pdf' }, { ...download, path: '../report' }]) {
    await expect(invoke(invalid)).rejects.toThrow('请求无效')
  }
  for (const input of [create, history, download]) await expect(invoke({ ...input, sessionId: 'other' })).rejects.toThrow('图版')
  expect(archive.ensureArchive).not.toHaveBeenCalled()
  archive.ensureArchive.mockRejectedValueOnce(new Error('仍在归档'))
  await expect(invoke(create)).rejects.toThrow('仍在归档')
  expect(post).not.toHaveBeenCalled()
})

it('blocks stale revisions, missing parents, stale signatures, empty centers, collisions and orphan rows', async () => {
  respond(current)
  post.mockResolvedValueOnce(Response.json({ code: 404 }))
  await expect(invoke(create)).rejects.toThrow('父版归档')
  const read = vi.fn<CadLocalResultStore['read']>().mockResolvedValueOnce(await store.read(sessionId, jobId))
  respond(current, parent)
  await expect(drawingReport(create, { read }, archive, origin)).rejects.toThrow('父版归档')
  respond(current, parent)
  await expect(invoke({ ...create, revision: 2 })).rejects.toThrow('修订')
  for (const rows of [current.rows.slice(1), current.rows.map(row => ({ ...row, center: null })),
    current.rows.map(row => ({ ...row, signature: 'old' })), current.rows.map(row => ({ ...row, center: [10, 20] })),
    current.rows.map(row => ({ ...row, retired: false })), current.rows.map(row => ({ ...row, number: 1 }))]) {
    respond({ ...current, rows }, parent)
    await expect(invoke(create)).rejects.toThrow()
  }
  expect(post.mock.calls.every(call => call[1] === plans)).toBe(true)
})

it('checks the actual parent before inheriting locks or deciding which holes need reinspection', async () => {
  const signatures = new Map(current.rows.map(row => [row.key, row.signature]))
  const rows = parent.rows.map(row => ({ ...row, signature: signatures.get(row.key) ?? row.signature }))
  respond({ ...current, revision: 0, rows: [] }, { ...parent, rows: parent.rows.slice(1) })
  await expect(drawingBalloons({ ...target, sessionId, action: 'balloon-read' }, store, archive, origin))
    .rejects.toThrow('编号或版本')
  respond(current, { ...parent, rows })
  await expect(invoke(create)).rejects.toThrow('编号或版本')
  expect(post.mock.calls.every(call => call[1] === plans)).toBe(true)
})

it('retries with the original request and checks the complete receipt', async () => {
  respond(current, parent)
  post.mockRejectedValueOnce(new TypeError('offline'))
  await expect(invoke(create)).rejects.toThrow('历史记录')
  respond(current, parent, meta)
  await expect(invoke(create)).resolves.toEqual(meta)
  expect(sent(2, endpoint)).toEqual(sent(5, endpoint))
  for (const patch of [{ jobId: parentId }, { operation: '其他' }, { mode: 'group' }, { requestId: id },
    { batch: '其他' }, { piece: '02' }, { revision: 2 }, { pointCount: 7 }, { measuredCount: 7 }]) {
    respond(current, parent, { ...meta, ...patch })
    await expect(invoke(create)).rejects.toThrow('回执')
  }
})

it('pages across batches and revisions and rejects duplicate, incomplete or foreign history', async () => {
  const older = { ...meta, id: stemId, requestId: parentId, revision: 1, batch: 'B2', piece: '02' }
  const page = { rows: [meta, older], total: 12 }
  respond(page)
  await expect(invoke({ ...history, page: 2 })).resolves.toEqual(page)
  expect(sent(0, endpoint + '/history')).toEqual({ ...target, page: 2 })
  expect(archive.ensureArchive).toHaveBeenCalledWith(expect.objectContaining({ sessionId, jobId }), true)
  for (const rows of [[meta], [meta, meta], [meta, { ...older, mode: 'group' }], [meta, { ...older, jobId: parentId }]]) {
    respond({ rows, total: 2 })
    await expect(invoke(history)).rejects.toThrow('历史记录')
  }
  expect(reportMeta.safeParse({ ...meta, createdAt: '2026-12-27T09:00:00' }).success).toBe(false)
})

it('downloads the frozen workbook and renders the historical numbers and coordinates without live plan reads', async () => {
  const rows = current.rows.map(row => ({ ...row, number: row.number + 100, locked: row.number === 1 }))
  const plan = { ...current, revision: 1, rows }
  const frozen = { meta: { ...meta, revision: 1 }, plan, xlsx }
  respond(frozen, frozen)
  for (const format of ['xlsx', 'svg']) {
    await expect(invoke({ ...download, format })).resolves.toEqual({ status: 'saved', path: 'downloads/report' })
  }
  expect(post).toHaveBeenCalledTimes(2)
  for (const index of [0, 1]) expect(sent(index, endpoint + '/read')).toEqual({ ...target, id })
  expect(save).toHaveBeenNthCalledWith(1, '检验表草稿-' + id + '.xlsx', workbook)
  const svg = save.mock.calls[1]?.[1].toString()
  expect(svg).toContain('待复核')
  expect(svg).toContain('data-number="101"')
  expect(svg).not.toContain('data-number="104"')
  const center = plan.rows[0]?.center
  if (!center) throw new Error('缺少历史圆心')
  expect(svg).toContain('x1="' + String(center[0]) + '" y1="' + String(-center[1]) + '"')
})

it('rejects swapped reports and invalid workbook bytes before either download', async () => {
  const foreign = current.rows.map(row => row.retired ? { ...row, key: row.key.replace(parentId, stemId) } : row)
  for (const patch of [{ meta: { ...meta, id: parentId } }, { meta: { ...meta, pointCount: 8 } },
    { plan: { ...current, rows: foreign } },
    { plan: parent }, { plan: { ...current, revision: 2 } }, { plan: { ...current, rows: current.rows.slice(1) } },
    { xlsx: xlsx + '!' }, { xlsx: workbook.subarray(0, -22).toString('base64') },
    { xlsx: Buffer.from('not an Excel file').toString('base64') }]) {
    for (const format of ['xlsx', 'svg']) {
      respond({ meta, plan: current, xlsx, ...patch })
      await expect(invoke({ ...download, format })).rejects.toThrow()
    }
  }
  expect(save).not.toHaveBeenCalled()
  save.mockRejectedValueOnce(new Error('disk full'))
  respond({ meta, plan: current, xlsx })
  await expect(invoke(download)).rejects.toThrow('下载目录')
})

it('preserves activation failures and maps HTTP, Ajax and malformed replies to actionable messages', async () => {
  post.mockRejectedValueOnce(new CadActivationRejected('请激活'))
  await expect(invoke(history)).rejects.toThrow('激活')
  post.mockResolvedValueOnce(new Response(null, { status: 403 }))
  await expect(invoke(history)).rejects.toThrow('权限')
  respond(current, parent)
  post.mockResolvedValueOnce(Response.json({ code: 409 }))
  await expect(invoke(create)).rejects.toThrow('重新载入')
  respond(current, parent)
  post.mockResolvedValueOnce(Response.json({ code: 409, reason: 'INSPECTION_MISMATCH' }, { status: 409 }))
  await expect(invoke(create)).rejects.toThrow('请核对图纸版本和检验清单')
  post.mockResolvedValueOnce(new Response('not JSON'))
  await expect(invoke(download)).rejects.toThrow('响应无效')
  expect(save).not.toHaveBeenCalled()
})
