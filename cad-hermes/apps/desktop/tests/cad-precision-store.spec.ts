import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PrecisionStore } from '../src/cad-precision-store.ts'
import { detailId, precisionReview, projectionId, viewMatches } from '../src/cad-precision-contract.ts'
import { precisionImage, viewImage } from '../src/cad-precision-image.ts'
import { confirmedDecisions, reviewRow } from '../src/cad-precision-pair.ts'

vi.mock('../src/cad-precision-image.ts', () => ({
  precisionImage: vi.fn(async () => ({ width: 200 })), viewImage: vi.fn(async () => ({ width: 1536 })),
}))

const sessionId = 'valve'
const raw = {
  sourceSha256: 'a'.repeat(64), units: 4, pdfSha256: createHash('sha256').update('page').digest('hex'),
  inserts: [{ path: ['7E'], name: '端视图' }],
  dimensions: [{
    insertPath: ['7E'], handle: 'A4', unit: 'drawing', status: '显示值差异', nativeMeasurement: 6.499999999999997,
    definitionMeasurement: 6.5, circles: [{ handle: '88', value: 6.5 }], linearEdges: null,
    labels: [{ handle: 'AB', text: 'Ø7', value: 7 }], pdfCandidateIndices: [0],
  }],
  pdfCandidates: [{ page: 1, text: '6.5', value: 6.5, originRatio: [0.46, 0.14] }],
}
const list = { sessionId, action: 'precision-list' }
const choice = { id: '7E/A4', source: 'circle-88', value: 6.5 }
let folder: string
let owner: string
let store: PrecisionStore
const publish = vi.fn()

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'precision-test-'))
  owner = 'a'
  store = new PrecisionStore(folder, () => owner, publish)
  vi.clearAllMocks()
})
afterEach(async () => { await rm(folder, { recursive: true, force: true }) })

async function capture() {
  const pdf = join(folder, 'valve.pdf')
  return precisionReview.parse(await store.capture(sessionId, owner, raw, join(folder, 'valve.dwg'), pdf))
}

it('keeps exact source values and reopens decisions only for the same owner, session and file pair', async () => {
  const { jobId, rows } = await capture()
  expect(rows[0]?.options.find(item => item.id === 'native')).toMatchObject({ text: '6.5', value: 6.499999999999997 })
  expect(rows[0]?.options.find(item => item.id === 'pdf-0')).toMatchObject({ page: 1, originRatio: [0.46, 0.14] })
  const save = { sessionId, jobId, action: 'precision-save', revision: 1, decisions: [choice] }
  const result = await store.handle(save)
  expect(result).toMatchObject({ revision: 2, decisions: [choice] })
  expect(await store.handle(save)).toEqual(result)
  expect(await capture()).toEqual(result)
  const next = new PrecisionStore(folder, () => owner, publish)
  expect(await next.handle(list)).toEqual([result])
  expect(JSON.stringify(result)).not.toContain(folder)
  expect(await next.handle({ ...list, sessionId: 'another' })).toEqual([])
  owner = 'b'
  expect(await next.handle(list)).toEqual([])
  await expect(next.capture(sessionId, 'a', raw, 'valve.dwg')).rejects.toThrow('账号已变化')
  const other = await capture()
  expect(other.jobId).not.toBe(jobId)
  expect(other.decisions).toEqual([])
  owner = 'a'
  const replacement = await store.capture(sessionId, owner, { ...raw, sourceSha256: 'b'.repeat(64) }, 'valve.dwg')
  expect(replacement?.jobId).not.toBe(jobId)
  expect(replacement?.decisions).toEqual([])
})

it('rejects unknown, duplicate or altered evidence and concurrent stale changes', async () => {
  const { jobId } = await capture()
  const base = { sessionId, jobId, action: 'precision-save', revision: 1 }
  for (const decisions of [[choice, choice], [{ ...choice, id: 'A4' }], [{ ...choice, value: 7 }],
    [{ ...choice, source: 'manual', reason: ' ' }], [{ ...choice, source: 'manual', value: -1, reason: '实测' }]]) {
    await expect(store.handle({ ...base, decisions })).rejects.toThrow()
  }
  const manual = { ...choice, source: 'manual', value: 6.52, reason: '图号 A4 修订版' }
  const results = await Promise.allSettled([choice, manual].map(decision => store.handle({ ...base, decisions: [decision] })))
  expect(results.filter(item => item.status === 'fulfilled')).toHaveLength(1)
  expect(results.filter(item => item.status === 'rejected')).toHaveLength(1)
  const [current] = precisionReview.array().parse(await store.handle(list))
  expect(current?.revision).toBe(2)
  const last = await store.handle({ ...base, revision: 2, decisions: [manual] })
  expect(last).toMatchObject({ decisions: [manual] })
})

it('opens only referenced pages and refuses a changed PDF with the original filename', async () => {
  const { jobId } = await capture()
  const request = { sessionId, jobId, action: 'precision-image', pageId: '1' }
  const pdf = join(folder, 'valve.pdf')
  await writeFile(pdf, 'page')
  await expect(store.handle({ ...request, pageId: '2' })).rejects.toThrow('来源页')
  await expect(store.handle({ ...request, sessionId: 'other' })).rejects.toThrow('当前会话')
  expect(await store.handle(request)).toMatchObject({ width: 200 })
  await writeFile(pdf, 'changed')
  await expect(store.handle(request)).rejects.toThrow('已变化')
  await expect(store.handle({ sessionId, jobId, action: 'precision-save', revision: 1,
    decisions: [{ ...choice, source: 'pdf-0', pdfView: '端视图通孔' }] })).rejects.toThrow('已变化')
  expect(precisionImage).toHaveBeenCalledTimes(1)
})

const pair = {
  dwg: [{ field: 'number', value: 'RX-12', handle: '12' }, { field: 'revision', value: '02', handle: '13' }],
  pdf: [{ field: 'number', value: 'RX-12', page: 1 }, { field: 'revision', value: '02', page: 1 },
    { field: 'number', value: 'RX-91', page: 2 }],
}
const selected = { ...choice, source: 'pdf-0', pdfView: '端视图通孔' }

it('binds PDF locations to the original block instance in a view-only review', async () => {
  const match = {
    insertPath: ['7E'], viewName: '端视图', circleHandle: '88', diameter: 6.5,
    projections: [{ insertPath: ['A1'], viewName: '立面', edgeHandles: ['F1', 'F2'], axis: 'x' }],
  }
  const data = { ...raw, viewMatches: [match], dimensions: raw.dimensions.map(row => ({ ...row, status: '一致' })) }
  const pdf = join(folder, 'valve.pdf')
  await writeFile(pdf, 'page')
  const review = precisionReview.parse(await store.capture(sessionId, owner, data, 'valve.dwg', pdf))
  expect(review.rows).toEqual([])
  expect(review.viewMatches?.[0]?.pdfLocation).toEqual({ dimensionId: '7E/A4', page: 1, originRatio: [0.46, 0.14] })
  const request = { sessionId, jobId: review.jobId, action: 'precision-image', pageId: '1' }
  expect(await store.handle(request)).toMatchObject({ width: 200 })
  await expect(store.handle({ action: 'precision-save', sessionId, jobId: review.jobId, revision: 1,
    decisions: [choice] })).rejects.toThrow('未知')
  const other = { ...data, viewMatches: [{ ...match, insertPath: ['AA'] }] }
  const changed = await store.capture(sessionId, owner, other, 'valve.dwg', pdf)
  expect(changed?.viewMatches?.[0]?.pdfLocation).toBeUndefined()
  await expect(store.handle(request)).rejects.toThrow('来源页')
  const repeated = { ...data, pdfCandidates: [...data.pdfCandidates, ...data.pdfCandidates],
    dimensions: data.dimensions.map(row => ({ ...row, pdfCandidateIndices: [0, 1] })) }
  const ambiguous = await store.capture(sessionId, owner, repeated, 'valve.dwg', pdf)
  expect(ambiguous?.viewMatches?.[0]?.pdfLocation).toBeUndefined()
})

it('binds the PDF view to the selected page and keeps incomplete titles out of confirmed decisions', async () => {
  const { jobId } = await capture()
  await writeFile(join(folder, 'valve.pdf'), 'page')
  const save = { sessionId, jobId, action: 'precision-save', revision: 1 }
  await expect(store.handle({ ...save, decisions: [{ ...choice, source: 'pdf-0' }] })).rejects.toThrow('视图')
  await expect(store.handle({ ...save, decisions: [{ ...choice, pdfView: '无关' }] })).rejects.toThrow('仅 PDF')
  const pending = precisionReview.parse(await store.handle({ ...save, decisions: [selected] }))
  expect(confirmedDecisions(pending)).toEqual([])
  const paired = precisionReview.parse(await store.capture(sessionId, owner, { ...raw, titleEvidence: pair },
    'valve.dwg', join(folder, 'valve.pdf')))
  expect(paired.jobId).toBe(jobId)
  expect(paired.revision).toBe(3)
  expect(confirmedDecisions(paired)).toEqual([selected])
  expect(confirmedDecisions({ ...paired, decisions: [{ ...choice, source: 'pdf-0' }] })).toEqual([])
  expect(await store.handle(list)).toEqual([paired])
})

it.each([
  { ...pair, incomplete: true },
  { ...pair, pdf: [{ field: 'number', value: 'RX-13', page: 1 }] },
  { ...pair, pdf: [{ field: 'revision', value: '2', page: 1 }] },
  { ...pair, pdf: [...pair.pdf, { field: 'number', value: 'RX-13', page: 1 }] },
])('blocks ambiguous, truncated or conflicting titles in both the UI and Main %#', async (titleEvidence) => {
  const review = precisionReview.parse(await store.capture(sessionId, owner, { ...raw, titleEvidence }, 'valve.dwg'))
  const [row] = review.rows
  if (!row) throw new Error('Missing row')
  expect(reviewRow(row, review.titleEvidence).pdfBlocked).toBe(true)
  const save = { sessionId, jobId: review.jobId, action: 'precision-save', revision: 1 }
  await expect(store.handle({ ...save, decisions: [selected] })).rejects.toThrow('图号或版次')
  expect(await store.handle({ ...save, decisions: [choice] })).toMatchObject({ decisions: [choice] })
})

const projection = viewMatches.element.shape.projections.element
const front = projection.parse({ insertPath: ['A1'], viewName: '立面', edgeHandles: ['F1', 'F2'], axis: 'x' })
const side = projection.parse({ insertPath: ['B1'], viewName: '侧面', edgeHandles: ['F3', 'F4'], axis: 'y' })
const face = viewMatches.element.parse({
  insertPath: ['7E'], viewName: '端视图', circleHandle: '88', diameter: 6.5, projections: [front, side],
})
const frontId = projectionId(face, front)
const sideId = projectionId(face, side)

async function openViews(input: unknown = { ...raw, viewMatches: [face] }) {
  const review = precisionReview.parse(await store.capture(sessionId, owner, input, 'valve.dwg'))
  return { action: 'precision-view-save', sessionId, jobId: review.jobId, revision: review.revision,
    id: frontId, status: 'same' }
}

it('updates one projection at a time, preserves dimensions and clears only the pending item', async () => {
  const save = await openViews()
  const first = { id: frontId, status: 'same' }
  const second = { id: sideId, status: 'different' }
  const saved = precisionReview.parse(await store.handle(save))
  expect(saved).toMatchObject({ revision: 2, viewDecisions: [first], decisions: [] })
  expect(await store.handle({ ...save, revision: 2 })).toEqual(saved)
  await expect(store.handle(save)).rejects.toThrow('更新')
  const both = await store.handle({ ...save, revision: 2, ...second })
  expect(both).toEqual({ ...saved, revision: 3, viewDecisions: [first, second] })
  const dimension = { action: 'precision-save', sessionId, jobId: save.jobId, revision: 3, decisions: [choice] }
  expect(await store.handle(dimension)).toMatchObject({ revision: 4, viewDecisions: [first, second] })
  const changed = precisionReview.parse(await store.handle({ ...save, revision: 4, status: 'different' }))
  expect(changed.viewDecisions).toHaveLength(2)
  expect(changed.viewDecisions).toContainEqual({ id: frontId, status: 'different' })
  const cleared = await store.handle({ ...save, revision: 5, status: 'pending' })
  expect(cleared).toEqual({ ...saved, revision: 6, decisions: [choice], viewDecisions: [second] })
  expect(publish).toHaveBeenLastCalledWith(sessionId, save.jobId, false)
  expect(await new PrecisionStore(folder, () => owner, publish).handle(list)).toEqual([cleared])
})

it('retains only identical projections on recapture and rejects removed evidence', async () => {
  const save = await openViews()
  await store.handle(save)
  await store.handle({ ...save, revision: 2, id: sideId })
  const changed = { ...face, projections: [side, { ...front, edgeHandles: ['F1', 'F8'] }] }
  const refreshed = await openViews({ ...raw, viewMatches: [changed] })
  expect(refreshed).toMatchObject({ jobId: save.jobId, revision: 4 })
  expect(await store.handle(list)).toMatchObject([{ viewDecisions: [{ id: sideId, status: 'same' }] }])
  await expect(store.handle({ ...save, id: sideId })).rejects.toThrow('更新')
  await expect(store.handle(refreshed)).rejects.toThrow('未知')
  expect(await capture()).toMatchObject({ revision: 5, viewDecisions: [] })
})

it('binds the DWG comparison to the original path, file contents, owner and source circle', async () => {
  store = new PrecisionStore(folder, () => owner, publish, 'deliver_drawing.py')
  const { jobId } = await openViews()
  const request = { sessionId, jobId, action: 'precision-view-image', pageId: '7E/88' }
  await expect(store.handle({ ...request, pageId: '7E/89' })).rejects.toThrow('对照图')
  await expect(store.handle({ ...request, dwgPath: 'other.dwg' })).rejects.toThrow()
  await expect(store.handle({ ...request, sessionId: 'other' })).rejects.toThrow('当前会话')
  expect(viewImage).not.toHaveBeenCalled()
  expect(await store.handle(request)).toMatchObject({ width: 1536 })
  expect(viewImage).toHaveBeenCalledWith('deliver_drawing.py', 'valve.dwg', raw.sourceSha256, expect.objectContaining(face))
})

it('rechecks replaced detail leaders without losing the side view selection', async () => {
  const detail = { insertPath: ['AD'], viewName: 'Detail A', circleHandle: 'F1', scale: 3, label: 'A',
    leaderHandle: 'A0', sourceTextHandle: 'A1', detailTextHandle: 'F2' }
  const save = await openViews({ ...raw, viewMatches: [{ ...face, detail }] })
  await store.handle(save)
  const id = detailId(face, detail)
  await store.handle({ ...save, id, revision: 2, status: 'different' })
  const changed = { ...face, detail: { ...detail, leaderHandle: 'C1' } }
  const refreshed = await openViews({ ...raw, viewMatches: [changed] })
  expect(await store.handle(list)).toMatchObject([{ viewDecisions: [{ id: frontId, status: 'same' }] }])
  await expect(store.handle({ ...refreshed, id })).rejects.toThrow('未知')
})

it('invalidates view-only decisions when all projections disappear, even after reopening', async () => {
  const data = { ...raw, dimensions: [], viewMatches: [face] }
  const empty = () => store.capture(sessionId, owner, { ...data, viewMatches: [] }, 'valve.dwg')
  expect(await empty()).toBeUndefined()
  expect(publish).not.toHaveBeenCalled()
  const save = await openViews(data)
  await store.handle(save)
  const stale = { ...save, revision: 2, status: 'different' }
  publish.mockClear()
  expect(await empty()).toBeUndefined()
  expect(publish).toHaveBeenCalledExactlyOnceWith(sessionId, save.jobId, false)
  expect(await empty()).toBeUndefined()
  expect(publish).toHaveBeenCalledTimes(1)
  expect(await store.handle(list)).toEqual([])
  await expect(store.handle(stale)).rejects.toThrow('当前会话')
  const restored = await openViews(data)
  expect(restored).toEqual({ ...save, revision: 4 })
  expect(publish).toHaveBeenCalledTimes(2)
  expect(publish).toHaveBeenLastCalledWith(sessionId, save.jobId, true)
  expect(await store.handle(list)).toMatchObject([{ rows: [], viewDecisions: [] }])
  await expect(store.handle(stale)).rejects.toThrow('更新')
  expect(await store.handle(restored)).toMatchObject({ revision: 5, viewDecisions: [{ id: frontId, status: 'same' }] })
})

it('rejects foreign scopes, invalid requests, duplicate projections and unknown pending ids', async () => {
  const save = await openViews()
  await expect(openViews({ ...raw, viewMatches: [face, face] })).rejects.toThrow('重复')
  for (const invalid of [{ id: '88', status: 'pending' }, { status: 'ok' }, { revision: 0 }, { decisions: [] }]) {
    await expect(store.handle({ ...save, ...invalid })).rejects.toThrow()
  }
  const other = await openViews({ ...raw, sourceSha256: 'b'.repeat(64), viewMatches: [{ ...face, diameter: 7 }] })
  await expect(store.handle(other)).rejects.toThrow('未知')
  await store.capture('foreign', owner, { ...raw, viewMatches: [face] }, 'valve.dwg')
  await expect(store.handle({ ...save, sessionId: 'foreign' })).rejects.toThrow('当前会话')
  owner = 'b'
  await openViews()
  await expect(store.handle(save)).rejects.toThrow('当前会话')
  owner = 'a'
  const switching = store.handle(save)
  owner = 'b'
  await expect(switching).rejects.toThrow('账号已变化')
  owner = 'a'
  expect(await store.handle(save)).toMatchObject({ revision: 2 })
})

it('serializes competing dimension and projection writes under the same revision', async () => {
  const save = await openViews()
  const other = new PrecisionStore(folder, () => owner, publish)
  const results = await Promise.allSettled([store.handle(save), other.handle({
    action: 'precision-save', sessionId, jobId: save.jobId, revision: 1, decisions: [choice],
  })])
  const successes = results.filter(result => result.status === 'fulfilled')
  expect(successes).toHaveLength(1)
  expect(await store.handle(list)).toEqual([successes[0]?.value])
  expect(await store.handle(list)).toMatchObject([{ revision: 2 }])
})

it('validates legacy records and refuses duplicate or orphaned saved decisions', async () => {
  const save = await openViews()
  const [scope] = await readdir(folder)
  if (!scope) throw new Error('Missing scope')
  const path = join(folder, scope, save.jobId + '.json')
  const record = JSON.parse(await readFile(path, 'utf8')) as { review: { viewDecisions?: unknown[] } }
  expect(record.review.viewDecisions).toBeUndefined()
  expect(await store.handle(save)).toMatchObject({ revision: 2 })
  const decision = { id: frontId, status: 'same' }
  for (const decisions of [[decision, decision], [{ ...decision, id: 'unknown' }]]) {
    record.review.viewDecisions = decisions
    await writeFile(path, JSON.stringify(record))
    await expect(store.handle(list)).rejects.toThrow('重复或未知')
  }
})
