import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { inspectLocalDwg } from '../src/cad-local-inspect.ts'
import { reviewUploadedDwg } from '../src/cad-local-precision.ts'
import { PrecisionStore } from '../src/cad-precision-store.ts'

const run = vi.hoisted(() => vi.fn<() => Promise<{ stdout: string }>>())
vi.mock('node:child_process', () => ({
  execFile: Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: run }),
}))
vi.mock('../src/cad-local-inspect.ts', () => ({ inspectLocalDwg: vi.fn() }))

const digest = 'ab12'.repeat(16)
const sessionId = 'current'
const publish = vi.fn<(session: string, jobId: string, opened: boolean) => void>()
const row = {
  handle: 'A', insertPath: [], unit: 'drawing', status: '一致', nativeMeasurement: 8,
  definitionMeasurement: 8, circles: [], linearEdges: null, labels: [{ handle: 'B', text: '图纸原文', value: null }],
}
const report = { sourceSha256: digest, units: 4, dimensions: [row], inserts: [], conflictCount: 0 }
const viewMatches = [{
  insertPath: ['A1'], viewName: '端视', circleHandle: 'C', diameter: 8,
  projections: [
    { insertPath: ['A2'], viewName: '侧视', axis: 'x', edgeHandles: ['5', '6'] },
    { insertPath: ['A3'], viewName: '俯视', axis: 'y', edgeHandles: ['7', '8'] },
  ],
}]
let folder: string
let dwg: string
let controller: AbortController
let store: PrecisionStore

function output(data: unknown) {
  return { stdout: JSON.stringify(data) }
}

beforeEach(async () => {
  vi.resetAllMocks()
  folder = await mkdtemp(join(tmpdir(), 'private-upload-'))
  dwg = join(folder, '保密附件.DWG')
  vi.stubEnv('HALV_CAD_PYTHON', join(folder, 'python.exe'))
  controller = new AbortController()
  store = new PrecisionStore(folder, () => 'owner', publish)
  run.mockResolvedValue(output(report))
})

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await rm(folder, { recursive: true, force: true })
})

function review(hash = digest, owner = 'owner') {
  return reviewUploadedDwg(join(folder, 'deliver_drawing.py'), dwg, hash, sessionId, owner, store, controller.signal)
}

const flangeScale = {
  scale: 0.8, unit: 'in', outerHandle: 'A0', holeHandles: ['A1', 'A2', 'A3', 'A4'],
  outer: { raw: 2.8, value: 3.5, insertHandle: 'B1', textHandle: 'C1' },
  hole: { raw: 0.496, value: 0.62, insertHandle: 'B2', textHandle: 'C2' },
  pitch: { raw: 1.904, value: 2.38, insertHandle: 'B3', textHandle: 'C3' },
}
const scaled = { ...report, units: 0, dimensions: [], flangeScale }

it('keeps verified selections with their physical rings on reopen and sends only counts to the host', async () => {
  const holes = (prefix: string) => [0, 90, 180, 270].map((angleDegrees, index) =>
    ({ handle: prefix + String(index), angleDegrees }))
  const flangeGroups = {
    insertPath: [], outerHandle: 'A', boreHandle: 'B', outerDiameter: 200, boreDiameter: 80,
    pitchDiameter: 150, holeDiameter: 18, holes: holes('C'), sourceOrder: [2, 1],
    verifiedSelection: { firstHandle: 'C2', direction: 'clockwise' },
    additionalGroups: [{ pitchDiameter: 110, holeDiameter: 6, holes: holes('D'),
      verifiedSelection: { firstHandle: 'D3', direction: 'counterclockwise' } }],
  }
  const change = { holeCount: 5 }
  run.mockResolvedValueOnce(output({ ...report, dimensions: [], flangeGroups }))
  const receipt = await reviewUploadedDwg(join(folder, 'deliver_drawing.py'), dwg, digest, sessionId,
    'owner', store, controller.signal, change, 1, 'G2')
  expect(receipt).toStrictEqual({ dimensions: 0, conflicts: 0, pending: 0, views: 0, incomplete: false,
    panel: 'flange', canRebuild: true, groupCount: 2 })
  const reopened = new PrecisionStore(folder, () => 'owner', publish)
  expect(await reopened.handle({ action: 'precision-list', sessionId })).toMatchObject([
    { rebuild: { candidate: flangeGroups, change, target: 'G2' } },
  ])
})

it('checks both hashes, persists quiet pairs and limits previews to recorded pages', async () => {
  const pdf = { path: join(folder, '现场.pdf'), digest: 'bc'.repeat(32) }
  const pair = () => reviewUploadedDwg(join(folder, 'deliver_drawing.py'), dwg, digest, sessionId,
    'owner', store, controller.signal, undefined, 4, undefined, pdf)
  await writeFile(pdf.path, 'replaced')
  const titleEvidence = { dwg: [], pdf: [], pdfPageText: [false, true] }
  for (const pdfSha256 of [undefined, digest]) {
    run.mockResolvedValueOnce(output({ ...report, pdfSha256, titleEvidence }))
    await expect(pair()).rejects.toThrow('PDF 附件摘要不匹配')
  }
  expect(publish).not.toHaveBeenCalled()
  run.mockResolvedValueOnce(output({ ...report, pdfSha256: pdf.digest, titleEvidence }))
  expect(await pair()).toStrictEqual({ dimensions: 1, conflicts: 0, pending: 0, views: 0, panel: 'pair', incomplete: false })
  const reopened = new PrecisionStore(folder, () => 'owner', publish)
  const jobId = publish.mock.calls[0]?.[1]
  expect(await reopened.handle({ sessionId, action: 'precision-list' })).toMatchObject([
    { jobId, name: '保密附件.DWG · 现场.pdf', titleEvidence, rows: [] },
  ])
  const image = (pageId: string) => reopened.handle({ action: 'precision-image', sessionId, jobId, pageId })
  await expect(image('1')).rejects.toThrow('原 PDF 已变化')
  await expect(image('3')).rejects.toThrow('没有此来源页')
  await expect(reopened.handle({ action: 'precision-save', sessionId, jobId, revision: 1, decisions: [] }))
    .rejects.toThrow('仅供原图审阅')
})

it('binds scale previews to the paired PDF, listed pages and original bytes', async () => {
  const pdf = join(folder, '产品图.pdf')
  await writeFile(pdf, 'changed')
  const source = { ...scaled, flangeScale: { ...flangeScale, pdfPageText: [false, true] } }
  await expect(store.capture(sessionId, 'owner', source, dwg)).rejects.toThrow('PDF 来源')
  const review = await store.capture(sessionId, 'owner', { ...source, pdfSha256: digest }, dwg, pdf)
  const image = (pageId: string) => store.handle({ action: 'precision-image', jobId: review?.jobId, sessionId, pageId })
  await expect(image('3')).rejects.toThrow('没有此来源页')
  await expect(image('1')).rejects.toThrow('原 PDF 已变化')
  await expect(image('2')).rejects.toThrow('原 PDF 已变化')
})

it('persists decomposed dimensions for review only, with no raw values in the host receipt', async () => {
  run.mockResolvedValueOnce(output(scaled))
  expect(await review()).toStrictEqual({ dimensions: 0, views: 0, conflicts: 0, pending: 0, incomplete: false, panel: 'scale' })
  const reopened = new PrecisionStore(folder, () => 'owner', publish)
  const list = await reopened.handle({ action: 'precision-list', sessionId })
  expect(list).toMatchObject([{ flangeScale, rows: [], decisions: [] }])
  const jobId = publish.mock.calls[0]?.[1]
  for (const request of [{ action: 'precision-save', decisions: [] }, { action: 'precision-sheet-preview' },
    { action: 'precision-sheet-export', format: 'xlsx' }, { action: 'precision-item-save', id: 'B1/A0', item: null }]) {
    await expect(reopened.handle({ ...request, sessionId, jobId, revision: 1 })).rejects.toThrow('仅供原图审阅')
  }
  expect(await reopened.handle({ action: 'precision-list', sessionId: 'other' })).toEqual([])
})

it.each([{ scale: 1 }, { unit: 'mm' }, { holeHandles: ['a0', 'A1', 'A2'] },
  { pitch: { ...flangeScale.pitch, raw: 2.38 } }, { outer: { ...flangeScale.outer, textHandle: 'B3' } }])(
  'rejects inconsistent scale evidence %#', async (invalid) => {
    run.mockResolvedValueOnce(output({ ...scaled, flangeScale: { ...flangeScale, ...invalid } }))
    await expect(review()).rejects.toThrow()
    expect(publish).not.toHaveBeenCalled()
  },
)

it.each([{ units: 4 }, { incomplete: true }, { conflictCount: 1 }, { dimensions: [row] }])(
  'does not show scale for incompatible reports %#', async (flags) => {
    run.mockResolvedValueOnce(output({ ...scaled, ...flags }))
    expect(await review()).toMatchObject({ panel: 'none' })
  },
)

it('counts raw dimensions and unconfirmed rows separately and reopens fully confirmed rows', async () => {
  run.mockResolvedValue(output({ ...report, conflictCount: 1, viewMatches,
    dimensions: [row, { ...row, handle: 'C', status: '待核' }, { ...row, handle: 'D', status: '显示值差异' }] }))
  const summary = { dimensions: 3, conflicts: 1, pending: 2, views: 1, incomplete: false, panel: 'dimensions' }
  expect(await review()).toStrictEqual(summary)
  expect(run).toHaveBeenCalledExactlyOnceWith(join(folder, 'python.exe'), [join(folder, 'cad_dwg_precision.py'), dwg],
    expect.objectContaining({ signal: controller.signal }))
  expect(inspectLocalDwg).not.toHaveBeenCalled()
  expect(publish).toHaveBeenCalledExactlyOnceWith(sessionId, expect.any(String), true)
  const jobId = publish.mock.calls[0]?.[1]
  await store.handle({ action: 'precision-save', sessionId, jobId, revision: 1,
    decisions: ['C', 'D'].map(id => ({ id, source: 'native', value: 8 })) })
  expect(await review()).toStrictEqual({ ...summary, pending: 0 })
})

it('counts one source circle with two projections and reflects retirement', async () => {
  run.mockResolvedValueOnce(output({ ...report, viewMatches, viewMatchesIncomplete: true }))
  expect(await review()).toStrictEqual({
    dimensions: 1, conflicts: 0, pending: 0, views: 1, incomplete: true, panel: 'views',
  })
  expect(await review()).toStrictEqual({
    dimensions: 1, conflicts: 0, pending: 0, views: 0, incomplete: false, panel: 'none',
  })
  expect(publish).toHaveBeenLastCalledWith(sessionId, expect.any(String), false)
})

it.each([{ incomplete: true }, { titleEvidence: { incomplete: true, dwg: [], pdf: [] } }])(
  'reports truncated evidence even without a panel %#', async (flags) => {
    run.mockResolvedValueOnce(output({ ...report, ...flags }))
    expect(await review()).toMatchObject({ incomplete: true, panel: 'none' })
    expect(publish).not.toHaveBeenCalled()
  },
)

it.each([digest.toUpperCase(), digest.slice(1), digest + '0', 'g'.repeat(64)])('rejects invalid digest %# before reading', async (hash) => {
  await expect(review(hash)).rejects.toThrow('摘要')
  expect(run).not.toHaveBeenCalled()
})

it.each([digest.toUpperCase(), 'b'.repeat(64)])('requires an exact reader hash %# before capture', async (sourceSha256) => {
  const capture = vi.spyOn(store, 'capture')
  run.mockResolvedValueOnce(output({ ...report, sourceSha256 }))
  await expect(review()).rejects.toThrow('摘要不匹配')
  expect(capture).not.toHaveBeenCalled()
})

it('rejects a changed DXF before recording its evidence', async () => {
  dwg = join(folder, '原版.dxf')
  const capture = vi.spyOn(store, 'capture')
  await expect(review('b'.repeat(64))).rejects.toThrow('DXF 附件摘要不匹配')
  expect(capture).not.toHaveBeenCalled()
})

it('lets capture enforce the original account even with no review rows', async () => {
  await expect(review(digest, 'other')).rejects.toThrow('账号已变化')
  expect(publish).not.toHaveBeenCalled()
})

it('stops before spawning on cancellation', async () => {
  controller.abort(dwg)
  await expect(review()).rejects.toMatchObject({ name: 'AbortError', message: '已取消 DWG 读图。' })
  expect(run).not.toHaveBeenCalled()
})

it('stops a cancelled capture before the pending file write or publication', async () => {
  const capture = store.capture(sessionId, 'owner', { ...report, viewMatches }, dwg, undefined, controller.signal)
  controller.abort()
  await expect(capture).rejects.toMatchObject({ name: 'AbortError' })
  expect(await store.handle({ action: 'precision-list', sessionId })).toEqual([])
  expect(publish).not.toHaveBeenCalled()
})

it.each([true, false])('skips capture after cancellation, reader rejected=%s', async (rejected) => {
  const capture = vi.spyOn(store, 'capture')
  run.mockImplementationOnce(async () => {
    controller.abort(new Error(dwg))
    if (rejected) throw new Error(dwg)
    return output(report)
  })
  await expect(review()).rejects.toMatchObject({ name: 'AbortError', message: '已取消 DWG 读图。' })
  expect(capture).not.toHaveBeenCalled()
})

it('suppresses the result when cancelled during capture', async () => {
  vi.spyOn(store, 'capture').mockImplementationOnce(async () => {
    controller.abort()
    return undefined
  })
  await expect(review()).rejects.toMatchObject({ name: 'AbortError' })
})

it('redacts child process, parsing and storage failures', async () => {
  run.mockRejectedValueOnce(new Error(dwg)).mockResolvedValueOnce({ stdout: dwg })
  await expect(review()).rejects.toThrow(/^DWG 精度读图失败，请检查图纸和 HALV_CAD_DWGREAD 配置。$/u)
  await expect(review()).rejects.toThrow(/^DWG 精度读图结果格式无效。$/u)
  vi.spyOn(store, 'capture').mockRejectedValueOnce(new Error(dwg + '图纸原文'))
  await expect(review()).rejects.toThrow(/^无法保存 DWG 审阅依据，请在当前会话重新读图。$/u)
})
