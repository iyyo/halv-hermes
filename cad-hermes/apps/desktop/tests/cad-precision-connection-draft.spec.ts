import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Draw } from '../src/cad-local-redraw.ts'
import { precisionReview, type PrecisionReview } from '../src/cad-precision-contract.ts'
import { digest } from '../src/cad-precision-record.ts'
import { PrecisionStore } from '../src/cad-precision-store.ts'

// cad_valve_connection.connection_geometry on an ezdxf mm drawing, PCD 160, first hole at 22.5°.
const holes = [
  { handle: '34', center: [203.910362601, 175.614674589], radius: 9, angleDegrees: 22.5 },
  { handle: '35', center: [160.614674589, 218.910362601], radius: 9, angleDegrees: 67.5 },
  { handle: '36', center: [99.385325411, 218.910362601], radius: 9, angleDegrees: 112.5 },
  { handle: '37', center: [56.089637399, 175.614674589], radius: 9, angleDegrees: 157.5 },
  { handle: '38', center: [56.089637399, 114.385325411], radius: 9, angleDegrees: 202.5 },
  { handle: '39', center: [99.385325411, 71.089637399], radius: 9, angleDegrees: 247.5 },
  { handle: '3A', center: [160.614674589, 71.089637399], radius: 9, angleDegrees: 292.5 },
  { handle: '3B', center: [203.910362601, 114.385325411], radius: 9, angleDegrees: 337.5 },
]
const handles = holes.map(hole => hole.handle)
const end = {
  id: 'connection-end-A', view: 'end', center: [130, 145], bounds: [30, 45, 230, 245],
  outer: { handle: '31', diameter: 200 }, bore: { handle: '32', diameter: 132 },
  pitch: { handle: '33', diameter: 160, source: 'geometry' },
  holeDiameter: 18, holeCount: 8, holes, entityHandles: ['31', '32', '33', ...handles],
}
const dimensions = [
  { name: 'D', value: 200, handles: ['31'] }, { name: 'D2', value: 132, handles: ['32'] },
  { name: 'D1', value: 160, handles: ['33'] }, { name: 'holeDiameter', value: 18, handles },
  { name: 'holeCount', value: 8, handles },
]
const layer = 'CONNECTION_GEOMETRY_MM'
const geometry = {
  version: 1, units: 'mm', sourceLayer: layer, confidence: 0.99, connectionEnd: end,
  sectionView: { id: 'section-view', view: 'section', layer, handles: [], segments: [], regions: [], bounds: null },
  projectionCandidates: [], dimensions, tableChecks: [],
}
const tableChecks = dimensions.map(({ name, value, handles }) => ({
  name, handles, geometryValue: value, tableValue: value, absoluteError: 0, status: '一致',
}))
const tableEvidence = {
  page: 1, title: '连接端 DN80', units: 'mm',
  fields: Object.entries({ DN: 80, L: 280, L2: 140, D: 200, D1: 160, D2: 132, b: 24, f: 2 })
    .map(([name, value]) => ({ name, value, text: String(value) })),
  holePattern: { count: 8, diameter: 18, text: '8-Ø18' },
}
const sessionId = 'connection'
const original = Buffer.from('AC1032 connection end')
const companion = Buffer.from('%PDF-1.7 connection table')
const report = {
  sourceSha256: digest(original), units: 4, dimensions: [], inserts: [], incomplete: false,
  conflictCount: 0, viewMatches: [], connectionViewMatches: [], connectionGeometry: geometry,
  titleEvidence: { dwg: [], pdf: [] },
}
const paired = {
  pdfSha256: digest(companion), pdfPageSizes: [{ page: 1, width: 595, height: 842 }],
  titleEvidence: { ...report.titleEvidence, pdfPageText: [true] },
  connectionGeometry: { ...geometry, tableChecks }, tableEvidence,
}
const bore = { d2Role: 'bore', boreDiameter: 132 }
const other = { d2Role: 'other', boreDiameter: 80 }
let folder: string
let dwg: string
let pdf: string
let owner: string
let store: PrecisionStore
const draw = vi.fn<Draw>()

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'connection-draft-'))
  dwg = join(folder, 'connection.dwg')
  pdf = join(folder, 'connection.pdf')
  await writeFile(dwg, original)
  owner = 'owner'
  store = new PrecisionStore(folder, () => owner, () => undefined)
  draw.mockReset()
})
afterEach(async () => { await rm(folder, { recursive: true, force: true }) })

async function capture(overrides: Record<string, unknown> = {}, uploadTurn?: number) {
  const pdfPath = overrides.pdfSha256 ? pdf : undefined
  if (pdfPath) await writeFile(pdfPath, companion)
  return precisionReview.parse(await store.capture(sessionId, owner, { ...report, ...overrides },
    dwg, pdfPath, undefined, undefined, uploadTurn))
}

function request({ jobId, revision }: PrecisionReview) {
  return { action: 'precision-flange-draw', sessionId, jobId, revision, requestId: randomUUID(),
    confirmThrough: true, firstHandle: '36', direction: 'clockwise' }
}

it.each([
  { source: 'DWG', input: {}, connection: bore, direction: 'clockwise' },
  { source: 'DWG + PDF', input: paired, connection: other, direction: 'counterclockwise' },
])('reopens $source without titles and draws only the confirmed CAD end view', async ({ input, connection, direction }) => {
  const review = await capture(input)
  expect(review).toMatchObject({ connectionDraft: true, decisions: [] })
  expect(review.rebuild).toBeUndefined()
  const reopened = new PrecisionStore(folder, () => owner, () => undefined)
  expect(await reopened.handle({ action: 'precision-list', sessionId })).toEqual([review])
  await expect(reopened.createConnectionRestore({
    action: 'precision-restore-draft', sessionId, jobId: review.jobId, revision: review.revision,
  })).rejects.toThrow(/配套 PDF|图号和版次/u)
  const action = { ...request(review), connection, direction }
  expect(await reopened.drawFlange(action, { draw })).toEqual({ jobId: action.requestId })
  expect(draw).toHaveBeenCalledTimes(1)
  const [payload = '', session, requestId, , options] = draw.mock.calls[0] ?? []
  expect([session, requestId]).toEqual([sessionId, action.requestId])
  expect(options).toMatchObject({ retryFromReview: true })
  expect(JSON.parse(payload)).toEqual({ flange: {
    units: 'mm', outerDiameter: 200, boreDiameter: connection.boreDiameter, pitchDiameter: 160,
    holeDiameter: 18, holeCount: 8, startAngleDegrees: 112.5, direction,
  } })
  expect(await readFile(dwg)).toEqual(original)
  if ('pdfSha256' in input) expect(await readFile(pdf)).toEqual(companion)
})

const match = {
  insertPath: ['A1'], viewName: '端视图', circleHandle: '34', diameter: 18,
  projections: [{ insertPath: ['A2'], viewName: '侧视图', axis: 'x', edgeHandles: ['41', '42'] }],
}
const conflictingTable = {
  ...tableEvidence, holePattern: { count: 6, diameter: 18, text: '6-Ø18' },
}
const conflictingChecks = tableChecks.map(check => check.name === 'holeCount'
  ? { ...check, tableValue: 6, absoluteError: 2, status: '差异' } : check)
const displaced = holes.map(hole => hole.handle === '36' ? { ...hole, center: [100.385325411, 218.910362601] } : hole)
const wrongHandles = dimensions.map(item => item.name === 'D2' ? { ...item, handles: ['31'] } : item)

it.each([
  { units: 1 }, { incomplete: true }, { viewMatchesIncomplete: true }, { conflictCount: 1 },
  { viewMatches: [match] },
  { connectionGeometry: { ...geometry, dimensions: wrongHandles } },
  { connectionGeometry: { ...geometry, connectionEnd: { ...end, holes: holes.slice(1) } } },
  { connectionGeometry: { ...geometry, connectionEnd: { ...end, holes: displaced } } },
  { ...paired, tableEvidence: conflictingTable, connectionGeometry: { ...geometry, tableChecks: conflictingChecks } },
  { ...paired, tableEvidence: conflictingTable },
  { ...paired, connectionGeometry: geometry },
  { ...paired, connectionGeometry: { ...geometry, tableChecks: tableChecks.slice(1) } },
  { ...paired, titleEvidence: { pdfPageText: [true], dwg: [{ field: 'revision', value: 'A', handle: '41' }],
    pdf: [{ field: 'revision', value: 'B', page: 1 }] } },
])('keeps unverifiable evidence out of both the draft and draw request %#', async (input) => {
  const review = await capture(input)
  expect(review).not.toMatchObject({ connectionDraft: true })
  await expect(store.drawFlange({ ...request(review), connection: bore }, { draw })).rejects.toThrow('连接端依据已变化')
  expect(draw).not.toHaveBeenCalled()
})

it('rejects invalid D2 roles, dimensions, unapproved edits and missing or foreign starting holes', async () => {
  const review = await capture()
  expect(review).toMatchObject({ connectionDraft: true })
  const action = { ...request(review), connection: bore }
  for (const invalid of [
    { connection: { ...bore, boreDiameter: 80 } }, { connection: { ...other, boreDiameter: 132 } },
    { connection: { ...other, boreDiameter: 133 } }, { connection: { ...other, boreDiameter: 0 } },
    { connection: { ...bore, d2Role: 'unknown' } }, { connection: { d2Role: 'other' } },
    { connection: { ...bore, holeCount: 6 } }, { firstHandle: undefined }, { firstHandle: '32' },
    { firstHandle: 'FF' }, { direction: undefined }, { direction: 'left' }, { confirmThrough: false },
    { thickness: 24 }, { holeDiameter: 20 }, { targetIndex: 0 }, { requestId: 'not-a-uuid' },
    { action: 'precision-restore-draft' }, { selections: [{ firstHandle: '36', direction: 'clockwise' }] },
  ]) {
    await expect(store.drawFlange({ ...action, ...invalid }, { draw })).rejects.toThrow()
  }
  expect(draw).not.toHaveBeenCalled()
})

it.each(['DWG', 'PDF'])('rechecks the original %s bytes before drawing', async (source) => {
  const review = await capture(paired)
  expect(review).toMatchObject({ connectionDraft: true })
  await writeFile(source === 'DWG' ? dwg : pdf, 'replaced')
  await expect(store.drawFlange({ ...request(review), connection: other }, { draw })).rejects.toThrow(/换版|已变化/u)
  expect(draw).not.toHaveBeenCalled()
})

it('binds confirmation to the account, conversation and current revision', async () => {
  const review = await capture()
  expect(review).toMatchObject({ connectionDraft: true })
  const action = { ...request(review), connection: bore }
  await expect(store.drawFlange({ ...action, sessionId: 'other' }, { draw })).rejects.toThrow()
  owner = 'other'
  await expect(store.drawFlange(action, { draw })).rejects.toThrow()
  owner = 'owner'
  const next = await capture({ connectionGeometry: { ...geometry, confidence: 0.98 } })
  expect(next).toMatchObject({ jobId: review.jobId, revision: review.revision + 1, connectionDraft: true })
  await expect(store.drawFlange(action, { draw })).rejects.toThrow()
  expect(draw).not.toHaveBeenCalled()
  await store.drawFlange({ ...request(next), connection: bore }, { draw })
  expect(draw).toHaveBeenCalledTimes(1)
})

it('revokes an existing draft when a reread marks the same geometry incomplete', async () => {
  const draft = await capture()
  expect(draft).toMatchObject({ connectionDraft: true })
  const incomplete = await capture({ incomplete: true })
  expect(incomplete).toMatchObject({ jobId: draft.jobId, revision: draft.revision + 1 })
  expect(incomplete.connectionDraft).toBeUndefined()
  await expect(store.drawFlange({ ...request(draft), connection: bore }, { draw })).rejects.toThrow('法兰依据已变化')
  await expect(store.drawFlange({ ...request(incomplete), connection: bore }, { draw })).rejects.toThrow('连接端依据已变化')
  expect(draw).not.toHaveBeenCalled()
})

it.each([false, true])('revokes only the exact source draft when a reread adds a conflict (paired upload %s)', async (withPdf) => {
  const input = withPdf ? paired : {}
  const turn = withPdf ? 3 : undefined
  const draft = await capture(input, turn)
  const unrelated = await capture(withPdf ? {} : paired)
  const secondPdf = join(folder, 'other.pdf')
  await writeFile(secondPdf, 'another PDF')
  const another = precisionReview.parse(await store.capture(sessionId, owner,
    { ...report, ...paired, pdfSha256: digest('another PDF') }, dwg, secondPdf))
  const conflict = { ...input, conflictCount: 1, dimensions: [{
    handle: '41', insertPath: [], unit: 'drawing', status: '显示值差异', nativeMeasurement: 18,
    definitionMeasurement: 18, circles: [], linearEdges: null, labels: [{ handle: '42', text: 'Ø19', value: 19 }],
  }] }
  const current = await capture(conflict, turn)
  expect(current.jobId).not.toBe(draft.jobId)
  expect(current.connectionDraft).toBeUndefined()
  const reopened = new PrecisionStore(folder, () => owner, () => undefined)
  await expect(reopened.drawFlange({ ...request(draft), connection: bore }, { draw })).rejects.toThrow('法兰依据已变化')
  const decisions = [{ id: '41', source: 'native', value: 18 }]
  const saved = await reopened.handle({ action: 'precision-save', sessionId, jobId: current.jobId,
    revision: current.revision, decisions })
  expect(await capture(conflict, turn)).toEqual(saved)
  const reviews = precisionReview.array().parse(await reopened.handle({ action: 'precision-list', sessionId }))
  const prior = reviews.find(item => item.jobId === draft.jobId)
  if (!prior) throw new Error('Missing prior review')
  expect(prior.revision).toBe(draft.revision + 1)
  expect(prior.connectionDraft).toBeUndefined()
  await expect(reopened.drawFlange({ ...request(prior), connection: bore }, { draw })).rejects.toThrow('连接端依据已变化')
  expect(draw).not.toHaveBeenCalled()
  expect(reviews).toEqual(expect.arrayContaining([unrelated, another]))
  await reopened.drawFlange({ ...request(unrelated), connection: bore }, { draw })
  await reopened.drawFlange({ ...request(another), connection: bore }, { draw })
  expect(draw).toHaveBeenCalledTimes(2)
})

it('blocks a second-page title conflict without a connection anchor or dimension table', async () => {
  const review = await capture({
    pdfSha256: paired.pdfSha256, titleEvidence: { pdfPageText: [false, true],
      dwg: [{ field: 'number', value: 'A01', handle: '41' }], pdf: [{ field: 'number', value: 'B02', page: 2 }] },
  })
  expect(review.connectionDraft).toBeUndefined()
  await expect(store.drawFlange({ ...request(review), connection: bore }, { draw })).rejects.toThrow('连接端依据已变化')
  expect(draw).not.toHaveBeenCalled()
})

it('invalidates stale upload approvals and binds the drawing to the current attachment turn', async () => {
  const first = await capture({}, 4)
  const current = await capture({}, 5)
  expect(current).toMatchObject({ jobId: first.jobId, revision: first.revision + 1, connectionDraft: true })
  await expect(store.drawFlange({ ...request(first), connection: bore }, { draw })).rejects.toThrow('法兰依据已变化')
  await store.drawFlange({ ...request(current), connection: bore }, { draw })
  expect(draw).toHaveBeenCalledTimes(1)
  expect(draw.mock.calls[0]?.[4]).toMatchObject({ reviewOrigin: store.uploadOrigin(sessionId, report.sourceSha256, 5) })
})

it('binds the upload origin to both attachments when a PDF accompanies the DWG', async () => {
  const turn = 5
  const review = await capture(paired, turn)
  await store.drawFlange({ ...request(review), connection: other }, { draw })
  expect(draw).toHaveBeenCalledTimes(1)
  const reviewOrigin = draw.mock.calls[0]?.[4]?.reviewOrigin
  expect(reviewOrigin).toBe(store.uploadOrigin(sessionId, report.sourceSha256, turn, paired.pdfSha256))
  expect(reviewOrigin).not.toBe(store.uploadOrigin(sessionId, report.sourceSha256, turn))
})

it('keeps single-ring change approvals separate from connection drawings for the same attachment', async () => {
  // Without the notes-layer circle, Python derives D1 from the hole centres and also returns a flange candidate.
  const connectionGeometry = {
    ...geometry, confidence: 0.93,
    connectionEnd: { ...end, pitch: { handle: null, diameter: 160, source: 'hole-centres' },
      entityHandles: ['31', '32', ...handles] },
    dimensions: dimensions.map(item => item.name === 'D1' ? { ...item, handles } : item),
  }
  const flangeCandidate = {
    insertPath: [], outerHandle: '31', boreHandle: '32', outerDiameter: 200, boreDiameter: 132,
    pitchDiameter: 160.00000000000003, holeDiameter: 18,
    holes: holes.map(({ handle, angleDegrees }) => ({ handle, angleDegrees })),
  }
  const evidence = { ...report, connectionGeometry, flangeCandidate }
  const draft = await capture(evidence)
  expect(draft).toMatchObject({ connectionDraft: true })
  await expect(store.drawFlange(request(draft), { draw })).rejects.toThrow('法兰依据已变化')
  const rebuild = precisionReview.parse(await store.capture(sessionId, owner, evidence,
    dwg, undefined, undefined, { holeCount: 6 }, 1))
  expect(rebuild.jobId).not.toBe(draft.jobId)
  expect(rebuild.rebuild?.change).toEqual({ holeCount: 6 })
  expect(rebuild).not.toMatchObject({ connectionDraft: true })
  const change = request(rebuild)
  await expect(store.drawFlange({ ...change, connection: other }, { draw })).rejects.toThrow('连接端依据已变化')
  expect(draw).not.toHaveBeenCalled()
  await store.drawFlange(change, { draw })
  expect(draw).toHaveBeenCalledTimes(1)
  const [payload = '', , , , options] = draw.mock.calls[0] ?? []
  expect(JSON.parse(payload)).toMatchObject({ flange: { holeCount: 6, boreDiameter: 132 } })
  expect(options).toMatchObject({ reviewOrigin: store.uploadOrigin(sessionId, report.sourceSha256, 1) })
})
