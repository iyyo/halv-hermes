import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { precisionReview } from '../src/cad-precision-contract.ts'
import { PrecisionStore } from '../src/cad-precision-store.ts'
import { precisionImage } from '../src/cad-precision-image.ts'

vi.mock('../src/cad-precision-image.ts', () => ({
  precisionImage: vi.fn(async () => ({
    data: Buffer.from('png-fixture').toString('base64'), mediaType: 'image/png' as const, width: 1200, height: 1600,
  })),
  viewImage: vi.fn(),
}))

const evidence = {
  version: 1 as const, units: 'mm' as const, sourceLayer: 'CONNECTION_GEOMETRY_MM', confidence: .99,
  connectionEnd: {
    id: 'connection-end-A', view: 'end' as const, center: [130, 145] as [number, number], bounds: [30, 45, 230, 245] as [number, number, number, number],
    outer: { handle: '14A0', diameter: 200 }, bore: { handle: '14A1', diameter: 132 },
    pitch: { handle: '14A2', diameter: 160, source: 'geometry' as const }, holeDiameter: 18, holeCount: 8,
    holes: Array.from({ length: 8 }, (_, index) => ({ handle: (0x14a3 + index).toString(16), center: [130, 145] as [number, number],
      radius: 9, angleDegrees: index * 45 })), entityHandles: ['14A0', '14A1', '14A2'],
  },
  sectionView: { id: 'section-view', view: 'section' as const, layer: 'CONNECTION_GEOMETRY_MM', handles: ['14AD'], bounds: [330, 45, 610, 285] as [number, number, number, number] },
  projectionCandidates: [{ sourceView: 'connection-end-A', targetView: 'section-view', relation: 'orthographic' as const, axis: 'x' as const,
    evidence: { sourceHandles: ['14A0'], targetHandles: ['14AD'] }, needsConfirmation: true, reason: '待核对' }],
  dimensions: [
    { name: 'D' as const, value: 200, handles: ['14A0'] }, { name: 'D1' as const, value: 160, handles: ['14A2'] },
    { name: 'D2' as const, value: 132, handles: ['14A1'] }, { name: 'holeDiameter' as const, value: 18, handles: ['14A3'] },
    { name: 'holeCount' as const, value: 8, handles: ['14A3'] },
  ], tableChecks: [],
}

const sectionGeometry = {
  ...evidence,
  sectionView: { ...evidence.sectionView, handles: ['14ad', '14ae', '14af'], segments: [
    { handle: '14ad', start: [330, 45], end: [340, 45] },
    { handle: '14ae', start: [340, 45], end: [350, 45] },
    { handle: '14af', start: [350, 45], end: [360, 45] },
  ] },
  pdfSectionEvidence: {
    page: 1, method: 'vector-section-binding' as const, segmentCount: 3, contourCount: 0,
    segments: [
      { start: [10, 10], end: [20, 10], length: 10, directionDegrees: 0 },
      { start: [20, 10], end: [30, 10], length: 10, directionDegrees: 0 },
    ], closedContours: [], bindings: [
      { handle: '14ad', candidateIndices: [0], status: 'matched' as const, confidence: .99,
        needsConfirmation: true, evidenceFingerprint: 'a'.repeat(64) },
      { handle: '14ae', candidateIndices: [0, 1], status: 'ambiguous' as const, confidence: .5,
        needsConfirmation: true, evidenceFingerprint: 'b'.repeat(64) },
      { handle: '14af', candidateIndices: [], status: 'unmatched' as const, confidence: 0,
        needsConfirmation: true, evidenceFingerprint: 'c'.repeat(64) },
    ],
  },
}

const tableEvidence = {
  page: 2, title: 'Q944F-40C DN80', units: 'mm' as const,
  fields: [
    { name: 'DN' as const, value: 80, text: 'DN80' }, { name: 'L' as const, value: 280, text: 'L280' },
    { name: 'L2' as const, value: 140, text: 'L2 140' }, { name: 'D' as const, value: 200, text: 'Ø200' },
    { name: 'D1' as const, value: 160, text: 'Ø160' }, { name: 'D2' as const, value: 132, text: 'Ø132' },
    { name: 'b' as const, value: 24, text: 'b24' }, { name: 'f' as const, value: 2, text: 'f2' },
  ], holePattern: { count: 8, diameter: 18, text: '8-Ø18' },
}
const titleEvidence = {
  dwg: [{ field: 'number' as const, value: 'Q944F', handle: '14a0' }, { field: 'revision' as const, value: 'A', handle: '14a1' }],
  pdf: [{ field: 'number' as const, value: 'Q944F', page: 2 }, { field: 'revision' as const, value: 'A', page: 2 }],
  pdfPageText: [false, true],
}

it('persists connection geometry as review evidence', () => {
  const review = precisionReview.parse({ jobId: 'job', name: 'Q944F.dwg', revision: 1, units: 'mm', rows: [], decisions: [], connectionGeometry: evidence })
  expect(review.connectionGeometry?.connectionEnd.holeCount).toBe(8)
  expect(review.connectionGeometry?.projectionCandidates[0]?.needsConfirmation).toBe(true)
})

const publish = vi.fn()
let folder: string
let store: PrecisionStore

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'cad-precision-connection-'))
  store = new PrecisionStore(folder, () => 'owner', publish)
  vi.clearAllMocks()
})

afterEach(async () => {
  await rm(folder, { recursive: true, force: true })
})

it('keeps connection geometry through reopen and revision changes', async () => {
  const store = new PrecisionStore(folder, () => 'owner', publish)
  const raw = { sourceSha256: 'a'.repeat(64), units: 4, dimensions: [], inserts: [], connectionGeometry: evidence }
  const dwgPath = join(folder, 'Q944F.dwg')
  const review = await store.capture('session', 'owner', raw, dwgPath)

  expect(review?.connectionGeometry?.connectionEnd.pitch.handle).toBe('14A2')

  const reopened = new PrecisionStore(folder, () => 'owner', publish)
  const listed = precisionReview.array().parse(await reopened.handle({ action: 'precision-list', sessionId: 'session' }))
  expect(listed).toHaveLength(1)
  expect(listed[0]?.connectionGeometry?.dimensions).toEqual(evidence.dimensions)

  const changed = await reopened.capture('session', 'owner', {
    ...raw, connectionGeometry: { ...evidence, confidence: .93 },
  }, dwgPath)
  expect(changed).toMatchObject({ jobId: review?.jobId, revision: 2, connectionGeometry: { confidence: .93 } })
})

async function captureConnection(overrides: Record<string, unknown> = {}, withPdf = true) {
  const pdf = Buffer.from('%PDF-1.7 connection fixture')
  const pdfPath = join(folder, 'Q944F-40C_DN80.pdf')
  if (withPdf) await writeFile(pdfPath, pdf)
  const raw = {
    sourceSha256: 'b'.repeat(64), units: 4, dimensions: [], inserts: [], connectionGeometry: evidence,
    ...(withPdf ? {
      pdfSha256: createHash('sha256').update(pdf).digest('hex'),
      pdfPageSizes: [{ page: 2, width: 595.276, height: 841.89 }],
      tableEvidence, titleEvidence,
    } : {}),
    ...overrides,
  }
  const review = await store.capture('session', 'owner', raw, join(folder, 'Q944F-40C_DN80.dwg'), withPdf ? pdfPath : undefined)
  return { pdf, pdfPath, review: precisionReview.parse(review) }
}

function restoreRequest(review: ReturnType<typeof precisionReview.parse>) {
  return { action: 'precision-restore-draft' as const, sessionId: 'session', jobId: review.jobId, revision: review.revision }
}

it('creates a stable connection restore for a matching PDF page size and revision', async () => {
  const { pdf, review } = await captureConnection()
  const expectedDigest = createHash('sha256').update(pdf).digest('hex')

  const first = await store.createConnectionRestore(restoreRequest(review))
  const repeated = await store.createConnectionRestore(restoreRequest(review))

  expect(repeated).toEqual(first)
  expect(first.recognition.sourceFiles).toEqual([{
    attachmentId: `sha256:${expectedDigest}`,
    sha256: expectedDigest,
    name: 'Q944F-40C_DN80.pdf', bytes: pdf.length, format: 'pdf',
  }])
  expect(first.recognition.pages).toEqual([{
    id: `connection-${review.jobId.slice(0, 16)}-${review.revision}`,
    sourceAttachmentId: first.recognition.sourceFiles[0]?.attachmentId,
    pageNumber: 2, kind: 'raster-pdf', coordinateSpace: 'image-pixels', width: 1200, height: 1600,
  }])
  expect(first.pageImage).toMatchObject({
    pageId: first.recognition.pages[0]?.id,
    width: 1200, height: 1600, mediaType: 'image/png', bytes: Buffer.from('png-fixture').length,
  })
  expect(first.recognition.entities.every(entity => entity.pageId === first.pageImage.pageId)).toBe(true)
  expect(first.recognition.dimensions.every(dimension => dimension.pageId === first.pageImage.pageId)).toBe(true)
  expect(precisionImage).toHaveBeenCalledTimes(2)
  expect(precisionImage).toHaveBeenLastCalledWith(pdf, 2)
})

const pageAnchor = { page: 1, modelCenter: [130, 145], pdfCenter: [333.84, 653.49],
  pointsPerUnit: .5028, confidence: .99, method: 'vector-concentric-circles' }
const anchored = {
  connectionGeometry: { ...evidence, pageAnchor },
  pdfPageSizes: [{ page: 1, width: 800, height: 600 }, { page: 2, width: 595.276, height: 841.89 }],
  titleEvidence: { ...titleEvidence, pdfPageText: [true, true], pdf: titleEvidence.pdf.map(item => ({ ...item, page: 1 })) },
}

it('uses the connection anchor page before the table page', async () => {
  const { review, pdf } = await captureConnection(anchored)
  const frame = { left: 20, bottom: 150, width: 800, height: 600, rotation: 90 } as const
  vi.mocked(precisionImage).mockResolvedValueOnce({ data: 'AAAA', mediaType: 'image/png', width: 1200, height: 1600, frame })
  const { recognition } = await store.createConnectionRestore(restoreRequest(review))
  expect(precisionImage).toHaveBeenLastCalledWith(pdf, 1, true)
  expect(recognition.pages[0]?.modelAnchor).toMatchObject({ sourceCenter: [1006.98, 627.68], rotation: 90 })
  const outer = recognition.entities.find(entity => entity.id === 'connection-end-A-outer')
  expect(outer?.geometry).toMatchObject({ type: 'circle', center: [1006.98, 627.68], radius: 100.56 })
})

it('rejects an anchored restore when the rendered page has no frame', async () => {
  const { review } = await captureConnection(anchored)
  await expect(store.createConnectionRestore(restoreRequest(review))).rejects.toThrow('裁切范围和旋转角')
})

it.each([{ pdf: [] }, { pdf: titleEvidence.pdf.slice(0, 1) }])('requires both title fields before creating a connection draft %#', async ({ pdf }) => {
  const { review } = await captureConnection({ titleEvidence: { ...titleEvidence, pdf } })
  await expect(store.createConnectionRestore(restoreRequest(review))).rejects.toThrow('图号和版次一致')
  expect(precisionImage).not.toHaveBeenCalled()
})

it('rejects a connection restore when the selected PDF title does not match', async () => {
  const { review } = await captureConnection({
    titleEvidence: { ...titleEvidence, pdf: [{ field: 'number' as const, value: 'OTHER', page: 2 }, titleEvidence.pdf[1]] },
  })
  await expect(store.createConnectionRestore(restoreRequest(review))).rejects.toThrow('图号和版次一致')
})

it.each([
  ['配套 PDF', {}, false],
  ['页面尺寸', { pdfPageSizes: undefined }, true],
] as const)('rejects a connection restore without matching %s', async (_missing, overrides, withPdf) => {
  const { review } = await captureConnection(overrides, withPdf)

  await expect(store.createConnectionRestore(restoreRequest(review))).rejects.toThrow(
    withPdf ? '页面尺寸不可用' : '需要配套 PDF',
  )
})

it('binds the PDF digest and page source, then rejects a changed PDF', async () => {
  const { pdfPath, pdf, review } = await captureConnection()
  const expectedDigest = createHash('sha256').update(pdf).digest('hex')
  const result = await store.createConnectionRestore(restoreRequest(review))
  const [sourceFile] = result.recognition.sourceFiles
  const [page] = result.recognition.pages

  expect(sourceFile).toMatchObject({ attachmentId: `sha256:${expectedDigest}`, sha256: expectedDigest })
  expect(page).toMatchObject({ sourceAttachmentId: sourceFile?.attachmentId, pageNumber: 2 })
  expect(result.pageImage.pageId).toBe(page?.id)
  expect(result.pageImage.attachmentId).toMatch(/^sha256:[a-f0-9]{64}$/u)

  await writeFile(pdfPath, Buffer.from('%PDF-1.7 changed fixture'))
  await expect(store.createConnectionRestore(restoreRequest(review))).rejects.toThrow('原 PDF 已变化')
})

it('validates section fingerprints, keeps identical saves idempotent and promotes confirmed lines', async () => {
  const { review } = await captureConnection({ connectionGeometry: sectionGeometry })
  const accept = {
    action: 'precision-section-binding-save' as const, sessionId: 'session', jobId: review.jobId,
    revision: review.revision, handle: '14ad', evidenceFingerprint: 'a'.repeat(64), status: 'accepted' as const,
  }
  await expect(store.handle({ ...accept, evidenceFingerprint: 'f'.repeat(64) })).rejects.toThrow('依据已变化')
  await expect(store.handle({ ...accept, handle: '14ae', evidenceFingerprint: 'b'.repeat(64) })).rejects.toThrow('不能直接确认')

  const saved = precisionReview.parse(await store.handle(accept))
  expect(saved.revision).toBe(review.revision + 1)
  expect(saved.sectionBindingDecisions).toEqual([{ handle: '14ad', evidenceFingerprint: 'a'.repeat(64), status: 'accepted' }])

  const repeated = precisionReview.parse(await store.handle({ ...accept, revision: saved.revision }))
  expect(repeated.revision).toBe(saved.revision)
  expect(repeated.sectionBindingDecisions).toEqual(saved.sectionBindingDecisions)

  const rejected = precisionReview.parse(await store.handle({
    ...accept, revision: saved.revision, handle: '14ae', evidenceFingerprint: 'b'.repeat(64), status: 'rejected',
  }))
  const pending = precisionReview.parse(await store.handle({
    ...accept, revision: rejected.revision, handle: '14ae', evidenceFingerprint: 'b'.repeat(64), status: 'pending',
  }))
  expect(pending.sectionBindingDecisions).toEqual(saved.sectionBindingDecisions)

  const restored = await store.createConnectionRestore(restoreRequest(pending))
  const confirmed = restored.recognition.entities.find(item => item.id === 'section-view-14ad')
  expect(confirmed?.featureAssociation).toMatchObject({ evidenceType: 'user-confirmed', projectionSource: 'connection-end-A' })
  expect(confirmed?.featureAssociation).not.toHaveProperty('needsConfirmation')
})

it('accepts an explicitly selected ambiguous section candidate and rejects an out-of-range index', async () => {
  const { review } = await captureConnection({ connectionGeometry: sectionGeometry })
  const request = {
    action: 'precision-section-binding-save' as const, sessionId: 'session', jobId: review.jobId,
    revision: review.revision, handle: '14ae', evidenceFingerprint: 'b'.repeat(64), status: 'accepted' as const,
  }
  await expect(store.handle({ ...request, candidateIndex: 9 })).rejects.toThrow('候选编号已变化')
  const saved = precisionReview.parse(await store.handle({ ...request, candidateIndex: 1 }))
  expect(saved.sectionBindingDecisions).toEqual([{ handle: '14ae', evidenceFingerprint: 'b'.repeat(64),
    status: 'accepted', candidateIndex: 1 }])
  const restored = await store.createConnectionRestore(restoreRequest(saved))
  const entity = restored.recognition.entities.find(item => item.id === 'section-view-14ae')
  expect(entity?.featureAssociation).toMatchObject({ evidenceType: 'user-confirmed', candidateIndex: 1 })
})

it('persists an explicitly selected ambiguous section-region candidate', async () => {
  const region = {
    id: 'section-region-14ad', handles: ['14ad', '14ae', '14af'],
    points: [[330, 45], [360, 45], [360, 75], [330, 75], [330, 45]] as [number, number][],
    bounds: [330, 45, 360, 75] as [number, number, number, number], area: 900,
    kind: 'unknown' as const, needsConfirmation: true,
  }
  const { review } = await captureConnection({ connectionGeometry: {
    ...sectionGeometry,
    sectionView: { ...sectionGeometry.sectionView, regions: [region] },
    pdfSectionEvidence: { ...sectionGeometry.pdfSectionEvidence, regionBindings: [{ regionId: region.id,
      candidateIndices: [0, 1], status: 'ambiguous' as const, confidence: .5, needsConfirmation: true,
      evidenceFingerprint: 'd'.repeat(64), candidates: [
        { index: 0, score: .2, bounds: [330, 45, 360, 75] as [number, number, number, number], area: 900, areaError: .1 },
        { index: 1, score: .3, bounds: [331, 46, 359, 74] as [number, number, number, number], area: 850, areaError: .05 },
      ] }] },
  } })
  const request = {
    action: 'precision-section-region-save' as const, sessionId: 'session', jobId: review.jobId,
    revision: review.revision, regionId: region.id, evidenceFingerprint: 'd'.repeat(64), status: 'accepted' as const,
    category: 'shaft' as const,
  }
  const saved = precisionReview.parse(await store.handle({ ...request, candidateIndex: 1 }))
  expect(saved.sectionRegionDecisions).toEqual([{ regionId: region.id, evidenceFingerprint: 'd'.repeat(64),
    status: 'accepted', category: 'shaft', candidateIndex: 1 }])
})

it('rejects accepting a categorized section region without an explicit category decision', async () => {
  const region = {
    id: 'section-region-14ad', handles: ['14ad', '14ae', '14af'],
    points: [[330, 45], [360, 45], [360, 75], [330, 75], [330, 45]] as [number, number][],
    bounds: [330, 45, 360, 75] as [number, number, number, number], area: 900,
    kind: 'material' as const, category: 'shaft' as const, needsConfirmation: true,
  }
  const { review } = await captureConnection({
    connectionGeometry: {
      ...sectionGeometry,
      sectionView: { ...sectionGeometry.sectionView, regions: [region] },
      pdfSectionEvidence: {
        ...sectionGeometry.pdfSectionEvidence,
        regionBindings: [{ regionId: region.id, candidateIndices: [0], status: 'matched' as const,
          confidence: .99, needsConfirmation: true, evidenceFingerprint: 'd'.repeat(64), category: 'shaft' as const }],
      },
    },
  })

  await expect(store.handle({
    action: 'precision-section-region-save', sessionId: 'session', jobId: review.jobId,
    revision: review.revision, regionId: region.id, evidenceFingerprint: 'd'.repeat(64), status: 'accepted',
  })).rejects.toThrow('类别未确认')
})

it('saves projection decisions by candidate fingerprint and clears them idempotently', async () => {
  const candidate = { ...evidence.projectionCandidates[0], id: 'connection-end-A->section-view:x',
    evidenceFingerprint: 'a'.repeat(64) }
  const { review } = await captureConnection({ connectionGeometry: { ...evidence, projectionCandidates: [candidate] } })
  const accept = { action: 'precision-projection-save' as const, sessionId: 'session', jobId: review.jobId,
    revision: review.revision, id: candidate.id, evidenceFingerprint: candidate.evidenceFingerprint, status: 'accepted' as const }
  await expect(store.handle({ ...accept, evidenceFingerprint: 'f'.repeat(64) })).rejects.toThrow('依据已变化')
  const saved = precisionReview.parse(await store.handle(accept))
  expect(saved.projectionDecisions).toEqual([{ id: accept.id, evidenceFingerprint: accept.evidenceFingerprint, status: accept.status }])
  const repeated = precisionReview.parse(await store.handle({ ...accept, revision: saved.revision }))
  expect(repeated.revision).toBe(saved.revision)
  const pending = precisionReview.parse(await store.handle({ ...accept, revision: saved.revision, status: 'pending' }))
  expect(pending.projectionDecisions).toBeUndefined()
})
