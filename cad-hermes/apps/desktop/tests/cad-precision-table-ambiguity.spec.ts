import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, expect, it, vi } from 'vitest'
import { canDraftConnection } from '../src/cad-connection-flange.ts'
import type { Draw } from '../src/cad-local-redraw.ts'
import { precisionReview, type PrecisionReview } from '../src/cad-precision-contract.ts'
import { precisionEvidence } from '../src/cad-precision-evidence.ts'
import { precisionImage } from '../src/cad-precision-image.ts'
import { connectionPdfMatches } from '../src/cad-precision-pair.ts'
import { digest } from '../src/cad-precision-record.ts'
import { PrecisionStore } from '../src/cad-precision-store.ts'

vi.mock('../src/cad-precision-image.ts', () => ({
  precisionImage: vi.fn(async () => ({
    data: Buffer.from('page').toString('base64'), mediaType: 'image/png', width: 1190, height: 1684,
  })),
  viewImage: vi.fn(),
}))

const sessionId = 'table-ambiguity'
const dwg = Buffer.from('AC1032 connection end')
const pdf = Buffer.from('%PDF-1.7 matching revision')
const layer = 'CONNECTION_GEOMETRY_MM'
const holes = Array.from({ length: 8 }, (_, index) => {
  const angleDegrees = 22.5 + index * 45
  const angle = angleDegrees * Math.PI / 180
  return {
    handle: (0x34 + index).toString(16), radius: 9, angleDegrees,
    center: [130 + 80 * Math.cos(angle), 145 + 80 * Math.sin(angle)],
  }
})
const handles = holes.map(hole => hole.handle)
const report = {
  sourceSha256: digest(dwg), pdfSha256: digest(pdf), pdfPageSizes: [{ page: 1, width: 595, height: 842 }],
  units: 4, conflictCount: 0, incomplete: false, dimensions: [], inserts: [],
  titleEvidence: {
    dwg: [{ field: 'number', value: 'Q944F', handle: '41' }, { field: 'revision', value: 'A', handle: '42' }],
    pdf: [{ field: 'number', value: 'Q944F', page: 1 }, { field: 'revision', value: 'A', page: 1 }],
    pdfPageText: [true],
  },
  connectionGeometry: {
    version: 1, units: 'mm', sourceLayer: layer, confidence: 0.99,
    connectionEnd: {
      id: 'connection-end-A', view: 'end', center: [130, 145], bounds: [30, 45, 230, 245],
      outer: { handle: '31', diameter: 200 }, bore: { handle: '32', diameter: 132 },
      pitch: { handle: '33', diameter: 160, source: 'geometry' },
      holeDiameter: 18, holeCount: 8, holes, entityHandles: ['31', '32', '33', ...handles],
    },
    sectionView: { id: 'section-view', view: 'section', layer, handles: [], segments: [], regions: [], bounds: null },
    projectionCandidates: [], tableChecks: [],
    dimensions: [
      { name: 'D', value: 200, handles: ['31'] }, { name: 'D1', value: 160, handles: ['33'] },
      { name: 'D2', value: 132, handles: ['32'] }, { name: 'holeDiameter', value: 18, handles },
      { name: 'holeCount', value: 8, handles },
    ],
  },
}

it('多表未选定时保留歧义标记，不能按无表格的纯几何路径建稿', () => {
  const evidence = precisionEvidence(report)
  expect(evidence.connectionDraft).toBe(true)
  const ambiguous = precisionEvidence({ ...report, tableAmbiguous: true })
  expect(ambiguous).toMatchObject({ tableAmbiguous: true, connectionDraft: false })
  expect(ambiguous.tableEvidence).toBeUndefined()
  expect(ambiguous.connectionGeometry).toEqual(evidence.connectionGeometry)
  expect(canDraftConnection(ambiguous)).toBe(false)
})

function restoreRequest({ jobId, revision }: PrecisionReview) {
  return { action: 'precision-restore-draft', sessionId, jobId, revision }
}

it('同版原件重读出现多表后，重开仍拦截连接端出图和同版识别稿', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'cad-table-ambiguity-'))
  try {
    const dwgPath = join(folder, 'connection.dwg')
    const pdfPath = join(folder, 'connection.pdf')
    await writeFile(dwgPath, dwg)
    await writeFile(pdfPath, pdf)
    const open = () => new PrecisionStore(folder, () => 'owner', () => undefined)
    const store = open()
    const first = precisionReview.parse(await store.capture(sessionId, 'owner', report, dwgPath, pdfPath))
    expect(first.connectionDraft).toBe(true)
    expect(canDraftConnection(first)).toBe(true)
    expect(connectionPdfMatches(first)).toBe(true)
    const draft = await store.createConnectionRestore(restoreRequest(first))
    expect(draft.recognition.pages[0]?.pageNumber).toBe(1)
    vi.mocked(precisionImage).mockClear()

    const changed = await store.capture(sessionId, 'owner', { ...report, tableAmbiguous: true }, dwgPath, pdfPath)
    expect(changed).toMatchObject({ jobId: first.jobId, revision: first.revision + 1, tableAmbiguous: true })
    const reopened = open()
    const list = precisionReview.array().parse(await reopened.handle({ action: 'precision-list', sessionId }))
    expect(list).toEqual([changed])
    const [review] = list
    assert.isDefined(review)
    expect(review.tableAmbiguous).toBe(true)
    expect(review.connectionDraft).toBeUndefined()
    expect(canDraftConnection(review)).toBe(false)
    expect(connectionPdfMatches(review)).toBe(false)
    await expect(reopened.createConnectionRestore(restoreRequest(review))).rejects.toThrow('图号和版次一致')
    expect(precisionImage).not.toHaveBeenCalled()

    const draw = vi.fn<Draw>()
    await expect(reopened.drawFlange({
      action: 'precision-flange-draw', sessionId, jobId: review.jobId, revision: review.revision,
      requestId: randomUUID(), confirmThrough: true, firstHandle: '34', direction: 'clockwise',
      connection: { d2Role: 'bore', boreDiameter: 132 },
    }, { draw })).rejects.toThrow('连接端依据已变化')
    expect(draw).not.toHaveBeenCalled()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
