import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { detailId, precisionReview, projectionId, viewMatches } from '../src/cad-precision-contract.ts'
import { inspectionChoices, sheetData } from '../src/cad-precision-inspection.ts'
import { precisionEvidence } from '../src/cad-precision-evidence.ts'
import { PrecisionStore } from '../src/cad-precision-store.ts'
import { previewSheet, renderSheet } from '../src/cad-precision-output.ts'
import { sheetPreview } from '../src/cad-precision-preview-contract.ts'

vi.mock('../src/cad-precision-output.ts', async original => ({
  ...await original<typeof import('../src/cad-precision-output.ts')>(),
  renderSheet: vi.fn(async () => Buffer.from('<svg></svg>')),
  previewSheet: vi.fn(),
}))

const sessionId = 'flange'
const source = viewMatches.element.parse({
  insertPath: ['10'], viewName: '端视', circleHandle: 'AB', diameter: 8,
  projections: [{ insertPath: ['20'], viewName: '剖面', axis: 'x', edgeHandles: ['C1', 'C2'] }],
})
const detail = { insertPath: ['30'], viewName: '局部', scale: 3, circleHandle: 'DA', label: 'A',
  leaderHandle: 'E1', sourceTextHandle: 'E2', detailTextHandle: 'E3' }
const side = source.projections[0]
if (!side) throw new Error('missing test projection')
const projection = projectionId(source, side)
const titles = { dwg: [{ field: 'number', value: 'F8', handle: 'A1' }, { field: 'revision', value: '02', handle: 'A2' }], pdf: [] }
const raw = {
  sourceSha256: createHash('sha256').update('original').digest('hex'), units: 4,
  dimensions: [], inserts: [], viewMatches: [source], titleEvidence: titles,
}
const item = { id: '10/AB', name: '安装孔', lower: 0, upper: 0.03, basis: '试样要求' }
const choose = vi.fn<() => Promise<string | undefined>>()
let folder: string
let dwg: string
let store: PrecisionStore

beforeEach(async () => {
  vi.clearAllMocks()
  folder = await mkdtemp(join(tmpdir(), 'precision-transfer-'))
  dwg = join(folder, 'valve.dwg')
  await writeFile(dwg, 'original')
  store = new PrecisionStore(folder, () => 'owner', vi.fn(), 'deliver_drawing.py', choose)
})
afterEach(async () => { await rm(folder, { recursive: true, force: true }) })

async function start(input: unknown = raw) {
  const { jobId } = precisionReview.parse(await store.capture(sessionId, 'owner', input, dwg))
  const view = { action: 'precision-view-save', sessionId, jobId, revision: 1, id: projection, status: 'same' }
  const save = { action: 'precision-item-save', sessionId, jobId, revision: 2, id: item.id, item }
  const print = { action: 'precision-sheet-export', sessionId, jobId, revision: 3 }
  const review = precisionReview.parse(await store.handle(view))
  return { view, save, print, review }
}

it.each([
  { units: 1 }, { incomplete: true }, { titleEvidence: undefined }, { titleEvidence: { ...titles, incomplete: true } },
  { pdfSha256: 'f'.repeat(64), titleEvidence: { ...titles, pdf: [{ field: 'revision', value: '01', page: 1 }] } },
])('blocks unverified drawing identity or units in both UI and Main %#', async (overrides) => {
  const { save, review } = await start({ ...raw, ...overrides })
  expect(inspectionChoices(review)[0]?.blocked).toBeTruthy()
  await expect(store.handle(save)).rejects.toThrow()
})

it.each([
  { viewMatchesIncomplete: true, viewMatches: [] },
  { incomplete: true },
  { titleEvidence: { ...titles, incomplete: true } },
  { titleEvidence: undefined },
])('protects saved items from a partial reread %#', async (overrides) => {
  const { save } = await start()
  await store.handle(save)
  await expect(store.capture(sessionId, 'owner', { ...raw, ...overrides }, dwg)).rejects.toThrow('已保留上次检验表')
  expect(await store.capture(sessionId, 'owner', raw, dwg)).toMatchObject({
    revision: 3, inspectionItems: [item], inspectionNumbers: { [item.id]: 1 },
  })
})

const modelRadius = {
  type: 4, handle: '1A', insertPath: [], unit: 'drawing', status: '显示值差异',
  nativeMeasurement: 4, definitionMeasurement: 4, circles: [], linearEdges: null,
  sourceCircle: { insertPath: ['10'], handle: 'AB', value: 4 },
  labels: [{ handle: 'F1', text: 'R8', value: 8 }],
}

it('checks a model-space radius against the diameter of its exact block instance', async () => {
  const other = { ...source, insertPath: ['11'] }
  const { save, review } = await start({ ...raw, dimensions: [modelRadius], viewMatches: [source, other] })
  expect(review.rows[0]?.options[0]).toMatchObject({ label: '圆实体 10/AB', value: 4 })
  expect(inspectionChoices(review)[0]?.blocked).toContain('关联尺寸')
  const accept = { action: 'precision-save', sessionId, jobId: save.jobId, revision: 2,
    decisions: [{ id: '1A', source: 'text-F1', value: 8 }] }
  await store.handle(accept)
  await expect(store.handle({ ...save, revision: 3 })).rejects.toThrow('关联尺寸')
  await store.handle({ ...accept, revision: 3, decisions: [{ id: '1A', source: 'circle-AB', value: 4 }] })
  expect(await store.handle({ ...save, revision: 4 })).toMatchObject({ inspectionItems: [item] })
})

it('locates the radius on the PDF for only the matching insertion and keeps the model handle', () => {
  const data = precisionEvidence({ ...raw, pdfSha256: 'f'.repeat(64),
    pdfCandidates: [{ page: 1, value: 4, text: 'R4', originRatio: [0.4, 0.2] }],
    dimensions: [{ ...modelRadius, pdfCandidateIndices: [0] }],
    viewMatches: [source, { ...source, insertPath: ['11'] }],
  })
  expect(data.matches?.[0]).toHaveProperty('pdfLocation.dimensionId', '1A')
  expect(data.matches?.[1]).not.toHaveProperty('pdfLocation')
})

const slot = { ...side, edgeHandles: ['C1', 'C1'], edgeSegments: [4, 2] }
const projectedHole = viewMatches.element.parse({ ...source, projections: [slot] })
const slotWidth = {
  type: 0, handle: '1B', insertPath: [], unit: 'drawing', status: '显示值差异',
  nativeMeasurement: 8, definitionMeasurement: 8, circles: [], linearEdges: null,
  sourceEdges: { insertPath: ['20'], handles: ['C1', 'C1'], segments: [2, 4], value: 8 },
  labels: [{ handle: 'F1', text: '9', value: 9 }],
}

it('requires the original reading for a reversed pair of projected polyline segments', async () => {
  const input = { ...raw, dimensions: [slotWidth], viewMatches: [projectedHole] }
  const review = precisionReview.parse(await store.capture(sessionId, 'owner', input, dwg))
  expect(review.rows[0]?.options[0]).toMatchObject({ label: '边线 20 · C1#2 / C1#4', value: 8 })
  const { jobId } = review
  const [projection] = projectedHole.projections
  if (!projection) throw new Error('missing slot projection')
  const id = projectionId(projectedHole, projection)
  await store.handle({ action: 'precision-view-save', sessionId, jobId, revision: 1, id, status: 'same' })
  const save = { action: 'precision-item-save', sessionId, jobId, revision: 2, id: item.id, item }
  await expect(store.handle(save)).rejects.toThrow('关联尺寸')
  const accept = { action: 'precision-save', sessionId, jobId, revision: 2,
    decisions: [{ id: '1B', source: 'edges', value: 8 }] }
  await store.handle(accept)
  expect(await store.handle({ ...save, revision: 3 })).toMatchObject({ inspectionItems: [item] })
  const edited = await store.handle({ ...accept, revision: 4, decisions: [{ id: '1B', source: 'text-F1', value: 9 }] })
  expect(edited).toMatchObject({ inspectionItems: [] })
})

it('keeps PDF locations specific to the side instance and both segment numbers', () => {
  const otherSegment = { ...slot, edgeSegments: [1, 3] }
  const otherInstance = { ...slot, insertPath: ['21'] }
  const data = precisionEvidence({ ...raw, pdfSha256: 'f'.repeat(64),
    pdfCandidates: [{ page: 1, value: 8, text: '8', originRatio: [0.4, 0.2] }],
    dimensions: [{ ...slotWidth, pdfCandidateIndices: [0] }],
    viewMatches: [projectedHole, { ...source, circleHandle: 'AC', projections: [otherSegment] },
      { ...source, insertPath: ['11'], projections: [otherInstance] }],
  })
  expect(data.matches?.[0]).toHaveProperty('pdfLocation.dimensionId', '1B')
  expect(data.matches?.[1]).not.toHaveProperty('pdfLocation')
  expect(data.matches?.[2]).not.toHaveProperty('pdfLocation')
})

it('does not assign one numeric PDF label to two equal-width holes in different instances', () => {
  const second = { ...slotWidth, handle: '1C', sourceEdges: { ...slotWidth.sourceEdges, insertPath: ['21'] } }
  const data = precisionEvidence({ ...raw, pdfSha256: 'f'.repeat(64),
    pdfCandidates: [{ page: 1, value: 8, text: '8', originRatio: [0.4, 0.2] }],
    dimensions: [slotWidth, second].map(item => ({ ...item, pdfCandidateIndices: [0] })),
    viewMatches: [projectedHole, { ...source, insertPath: ['11'], projections: [{ ...slot, insertPath: ['21'] }] }],
  })
  expect(data.matches?.[0]).not.toHaveProperty('pdfLocation')
  expect(data.matches?.[1]).not.toHaveProperty('pdfLocation')
})

it('requires matching original readings, removes a changed decision and refuses stale exports', async () => {
  const { save, print } = await start({ ...raw, dimensions: [{
    handle: '1A', insertPath: ['10'], unit: 'drawing', status: '显示值差异', nativeMeasurement: 8,
    definitionMeasurement: 8, circles: [{ handle: 'AB', value: 8 }], linearEdges: null,
    labels: [{ handle: 'F1', text: '9', value: 9 }],
  }] })
  await expect(store.handle(save)).rejects.toThrow('关联尺寸')
  const accept = { action: 'precision-save', sessionId, jobId: save.jobId, revision: 2,
    decisions: [{ id: '10/1A', source: 'circle-AB', value: 8 }] }
  await store.handle(accept)
  expect(await store.handle({ ...save, revision: 3 })).toMatchObject({ inspectionItems: [item] })
  const changed = await store.handle({ ...accept, revision: 4, decisions: [{ id: '10/1A', source: 'text-F1', value: 9 }] })
  expect(changed).toMatchObject({ inspectionItems: [] })
  await expect(store.handle({ ...print, revision: 4 })).rejects.toThrow()
  await expect(store.handle({ ...save, revision: 5 })).rejects.toThrow('关联尺寸')
  expect(choose).not.toHaveBeenCalled()
})

it('keeps rejected detail views out of the sheet and never takes a renderer nominal', async () => {
  const { view, save } = await start({ ...raw, viewMatches: [{ ...source, detail }] })
  await expect(store.handle(save)).rejects.toThrow('详图')
  await store.handle({ ...view, revision: 2, id: detailId(source, detail), status: 'different' })
  for (const changes of [{ upper: 0 }, { lower: -8 }, { basis: ' ' }, { nominal: 9 }, { id: '20/AB' }]) {
    await expect(store.handle({ ...save, revision: 3, item: { ...item, ...changes } })).rejects.toThrow()
  }
  const next = precisionReview.parse(await store.handle({ ...save, revision: 3 }))
  expect(sheetData(next).items[0]).toMatchObject({ nominal: 8, views: ['端视', '剖面'] })
  expect(await store.handle({ ...save, item: null, revision: 4 })).toMatchObject({ inspectionItems: [] })
})

it('preserves the original number when another source circle is removed and restored', async () => {
  const other = { ...source, circleHandle: 'CD', diameter: 10 }
  const { view, save } = await start({ ...raw, viewMatches: [source, other] })
  await store.handle(save)
  const [otherSide] = other.projections
  if (!otherSide) throw new Error('missing test projection')
  await store.handle({ ...view, id: projectionId(other, otherSide), revision: 3 })
  const second = { ...item, id: '10/CD' }
  await store.handle({ ...save, id: second.id, item: second, revision: 4 })
  const removed = precisionReview.parse(await store.handle({ ...save, revision: 5, item: null }))
  expect(sheetData(removed).items.map(row => row.number)).toEqual([2])
  const restored = precisionReview.parse(await store.handle({ ...save, revision: 6 }))
  expect(sheetData(restored).items.map(row => row.number)).toEqual([2, 1])
})

it('detects replacement before admission and export and preserves the destination', async () => {
  const { save, print } = await start()
  const path = join(folder, 'sheet.svg')
  await writeFile(path, 'old')
  await writeFile(dwg, 'replacement')
  await expect(store.handle(save)).rejects.toThrow('换版')
  await writeFile(dwg, 'original')
  await store.handle(save)
  choose.mockResolvedValueOnce(undefined).mockResolvedValueOnce(path)
  expect(await store.handle(print)).toEqual({ saved: false })
  expect(renderSheet).not.toHaveBeenCalled()
  await writeFile(dwg, 'replacement')
  await expect(store.handle(print)).rejects.toThrow('换版')
  expect(await readFile(path, 'utf8')).toBe('old')
})

it('keeps source-relative positions across capture and edits and clears retired placements', async () => {
  const { save, view, print } = await start()
  const position = { x: 0.78, y: 0.61 }
  const move = { ...print, action: 'precision-position-save', position, id: item.id }
  await expect(store.handle({ ...move, revision: 2 })).rejects.toThrow('找不到')
  await store.handle(save)
  for (const bad of [{ x: -0.1, y: 0 }, { x: 1, y: 1.1 }, { x: NaN, y: 1 }, { x: 0.3, y: 0.4, number: 5 }]) {
    await expect(store.handle({ ...move, position: bad })).rejects.toThrow()
  }
  await expect(store.handle({ ...move, id: 'FF/AB' })).rejects.toThrow('找不到')
  await writeFile(dwg, 'new')
  await expect(store.handle(move)).rejects.toThrow('换版')
  await writeFile(dwg, 'original')
  const moved = { revision: 4, inspectionPositions: { [item.id]: position }, inspectionItems: [item] }
  expect(await store.handle(move)).toMatchObject(moved)
  await expect(store.handle({ ...move, position: null })).rejects.toThrow('更新')
  expect(await store.handle({ ...move, revision: 4 })).toMatchObject(moved)
  expect(await store.capture(sessionId, 'owner', raw, dwg)).toMatchObject(moved)
  const edited = precisionReview.parse(await store.handle({ ...save, revision: 4, item: { ...item, name: '孔一' } }))
  expect(sheetData(edited).items[0]).toMatchObject({ number: 1, position, name: '孔一' })
  const reset = precisionReview.parse(await store.handle({ ...move, revision: 5, position: null }))
  expect(sheetData(reset).items[0]?.position).toBeUndefined()
  await store.handle({ ...move, revision: 6 })
  expect(await store.handle({ ...view, revision: 7, status: 'pending' })).toMatchObject({
    inspectionPositions: {}, inspectionItems: [], inspectionNumbers: { [item.id]: 1 },
  })
})

it('previews only the current revision and rejects changed sources without opening a save dialog', async () => {
  const { save, print, view } = await start()
  await store.handle(save)
  const request = { ...print, action: 'precision-sheet-preview' }
  const target = { id: item.id, number: 1, x: 20, y: 40, r: 12, cx: 50, cy: 40, radius: 8, top: 0, bottom: 80 }
  const result = { svg: '<svg viewBox="0 0 100 80"></svg>', width: 100, height: 80, targets: [target] }
  expect(sheetPreview.safeParse({ ...result, targets: [target, target] }).success).toBe(false)
  expect(sheetPreview.safeParse({ ...result, targets: [{ ...target, cx: 101 }] }).success).toBe(false)
  await expect(store.handle({ ...request, revision: 2 })).rejects.toThrow('重新载入')
  await expect(store.handle({ ...request, sessionId: 'another' })).rejects.toThrow('当前会话')
  expect(previewSheet).not.toHaveBeenCalled()
  vi.mocked(previewSheet).mockResolvedValue(sheetPreview.parse(result))
  expect(await store.handle(request)).toEqual(result)
  await writeFile(dwg, 'replacement')
  await expect(store.handle(request)).rejects.toThrow('换版')
  await writeFile(dwg, 'original')
  vi.mocked(previewSheet).mockImplementationOnce(async () => {
    await store.handle({ ...view, revision: 3, status: 'pending' })
    return result
  })
  await expect(store.handle(request)).rejects.toThrow('审阅记录已变化')
  expect(choose).not.toHaveBeenCalled()
})

it('limits Excel export to the selected format and keeps an existing workbook on failure', async () => {
  const { save, print } = await start()
  await store.handle(save)
  const request = { ...print, format: 'xlsx' }
  const path = join(folder, 'inspection.XLSX')
  await writeFile(path, 'previous')
  await expect(store.handle({ ...request, format: 'xlsm' })).rejects.toThrow()
  expect(choose).not.toHaveBeenCalled()
  choose.mockResolvedValueOnce(undefined).mockResolvedValueOnce(join(folder, 'sheet.svg')).mockResolvedValueOnce(path)
  expect(await store.handle(request)).toEqual({ saved: false })
  expect(choose).toHaveBeenCalledWith('xlsx')
  await expect(store.handle(request)).rejects.toThrow('.xlsx')
  expect(renderSheet).not.toHaveBeenCalled()
  vi.mocked(renderSheet).mockRejectedValueOnce(new Error('生成失败'))
  await expect(store.handle(request)).rejects.toThrow('生成失败')
  expect(renderSheet).toHaveBeenCalledWith(expect.anything(), 'deliver_drawing.py', 'xlsx')
  expect(await readFile(path, 'utf8')).toBe('previous')
})

it.each(['svg', 'xlsx'])('rechecks the revision after the user withdraws a view during %s export', async (format) => {
  const { view, save, print } = await start()
  await store.handle(save)
  const path = join(folder, 'sheet.' + format)
  choose.mockImplementationOnce(async () => {
    await store.handle({ ...view, revision: 3, status: 'pending' })
    return path
  })
  await expect(store.handle({ ...print, format })).rejects.toThrow('审阅记录已变化')
  await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
})
