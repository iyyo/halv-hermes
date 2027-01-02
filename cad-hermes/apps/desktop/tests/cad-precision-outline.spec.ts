import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { precisionReview } from '../src/cad-precision-contract.ts'
import { precisionEvidence } from '../src/cad-precision-evidence.ts'
import { precisionImage } from '../src/cad-precision-image.ts'
import { confirmedDecisions, reviewRow } from '../src/cad-precision-pair.ts'
import { digest } from '../src/cad-precision-record.ts'
import { PrecisionStore } from '../src/cad-precision-store.ts'

vi.mock('../src/cad-precision-image.ts', () => ({
  precisionImage: vi.fn(async () => ({ width: 200 })), viewImage: vi.fn(),
}))

const pdf = Buffer.from('paired PDF')
const outline = { page: 2, text: 'Ø8.00', value: 8, originRatio: [0.3, 0.6], outline: true }
const text = { page: 1, text: '8.00', value: 8, originRatio: [0.4, 0.2] }
const dimension = {
  insertPath: ['A1'], handle: 'D1', type: 3, unit: 'drawing', status: '显示值差异',
  nativeMeasurement: 9, definitionMeasurement: 9, circles: [{ handle: 'C', value: 8 }],
  linearEdges: null, labels: [{ handle: 'B', text: 'Ø8.00', value: 8 }], pdfCandidateIndices: [0],
}
const report = {
  sourceSha256: digest('drawing'), pdfSha256: digest(pdf), units: 4,
  inserts: [{ path: ['A1'], name: '端视图' }, { path: ['A2'], name: '侧视图' }],
  dimensions: [dimension], pdfCandidates: [outline],
  titleEvidence: { dwg: [], pdf: [], pdfPageText: [false, false] },
}
const mixedPdf = {
  titleEvidence: { ...report.titleEvidence, pdfPageText: [true, false] },
  pdfCandidates: [text, outline],
}
const sessionId = 'outline'
const choice = { id: 'A1/D1', source: 'pdf-0', value: 8, pdfView: '端视图通孔' }

async function capture(input: unknown = report) {
  const folder = await mkdtemp(join(tmpdir(), 'precision-outline-'))
  onTestFinished(() => rm(folder, { recursive: true, force: true }))
  const pdfPath = join(folder, 'valve.pdf')
  await writeFile(pdfPath, pdf)
  const open = () => new PrecisionStore(folder, () => 'owner', vi.fn())
  const readReport = async (data: unknown) =>
    precisionReview.parse(await open().capture(sessionId, 'owner', data, 'valve.dwg', pdfPath))
  return { store: open(), review: await readReport(input), readReport }
}

it('retains the exact outline reading and its second-page anchor after reopening a textless PDF', async () => {
  const { store, review } = await capture()
  const reopened = precisionReview.array().parse(await store.handle({ action: 'precision-list', sessionId }))
  expect(reopened).toEqual([review])
  expect(review.titleEvidence?.pdfPageText).toEqual([false, false])
  expect(review.decisions).toEqual([])
  expect(review.rows[0]?.options.find(option => option.id === 'pdf-0')).toMatchObject({
    ...outline, label: 'PDF 第 2 页轮廓读数',
  })
})

it('revises the same job once for new outlines but starts a new job for changed selectable evidence', async () => {
  const previous = { ...report, titleEvidence: mixedPdf.titleEvidence, pdfCandidates: [text] }
  const { store, review, readReport } = await capture(previous)
  const native = { id: choice.id, source: 'native', value: dimension.nativeMeasurement }
  const saved = precisionReview.parse(await store.handle({
    action: 'precision-save', sessionId, jobId: review.jobId, revision: review.revision, decisions: [native],
  }))
  expect(saved.decisions).toEqual([native])
  expect(saved.rows[0]?.options.filter(option => option.page)).toMatchObject([{ ...text, id: 'pdf-0' }])

  const updated = { ...report, ...mixedPdf, dimensions: [{ ...dimension, pdfCandidateIndices: [0, 1] }] }
  const refreshed = await readReport(updated)
  expect(refreshed.jobId).toBe(review.jobId)
  expect(refreshed.revision).toBe(saved.revision + 1)
  expect(refreshed.decisions).toEqual([native])
  expect(refreshed.rows[0]?.options.filter(option => option.page)).toMatchObject([
    { ...text, id: 'pdf-0' }, { ...outline, id: 'pdf-1' },
  ])
  const list = { action: 'precision-list', sessionId }
  expect(await store.handle(list)).toEqual([refreshed])
  expect(await readReport(updated)).toEqual(refreshed)
  expect(await store.handle(list)).toEqual([refreshed])

  const changed = await readReport({ ...updated, pdfCandidates: [{ ...text, text: '8.0' }, outline] })
  expect(changed.jobId).not.toBe(refreshed.jobId)
})

it('blocks PDF selection in reviewRow when the only PDF option is an outline', () => {
  const { rows, titles } = precisionEvidence(report)
  const [row] = rows
  if (!row) throw new Error('Missing outline row')
  const displayed = reviewRow(row, titles)
  expect(displayed.pdfBlocked).toBe(true)
  expect(displayed.options.find(option => option.id === 'pdf-0')).toMatchObject({ ...outline, pdfBlocked: true })
  expect(displayed.options.filter(option => option.pdfBlocked).map(option => option.id)).toEqual(['pdf-0'])
  expect(row.options.some(option => option.pdfBlocked)).toBe(false)
})

it('blocks only the outline in reviewRow when another page has a text candidate', () => {
  const { rows, titles } = precisionEvidence({
    ...report, ...mixedPdf, dimensions: [{ ...dimension, pdfCandidateIndices: [0, 1] }],
  })
  const [row] = rows
  if (!row) throw new Error('Missing mixed row')
  const displayed = reviewRow(row, titles)
  expect(displayed.pdfBlocked).toBe(false)
  expect(displayed.options.find(option => option.id === 'pdf-0')).toMatchObject(text)
  expect(displayed.options.filter(option => option.pdfBlocked)).toMatchObject([{ ...outline, id: 'pdf-1' }])
})

it('opens the referenced textless page and rejects a page outside the paired PDF', async () => {
  const { store, review } = await capture()
  const image = { action: 'precision-image', sessionId, jobId: review.jobId }
  await store.handle({ ...image, pageId: '2' })
  expect(precisionImage).toHaveBeenCalledWith(pdf, 2)
  await expect(store.handle({ ...image, pageId: '3' })).rejects.toThrow('来源页')
  expect(precisionImage).toHaveBeenCalledTimes(1)
})

it('rejects an outline decision even with a view and leaves the revision available for native measurement', async () => {
  const { store, review } = await capture()
  const save = { action: 'precision-save', sessionId, jobId: review.jobId, revision: review.revision }
  await expect(store.handle({ ...save, decisions: [choice] })).rejects.toThrow('PDF 轮廓读数仅供定位')
  expect(await store.handle({ action: 'precision-list', sessionId })).toEqual([review])
  const native = { id: choice.id, source: 'native', value: dimension.nativeMeasurement }
  expect(await store.handle({ ...save, decisions: [native] })).toMatchObject({
    revision: review.revision + 1, decisions: [native],
  })
})

it('excludes outline decisions from confirmed evidence even with matching title fields', async () => {
  const { review } = await capture()
  const dwg = [{ field: 'number', value: 'FV-8', handle: '1' }, { field: 'revision', value: '01', handle: '2' }]
  const titles = { dwg, pdf: dwg.map(({ field, value }) => ({ field, value, page: 2 })) }
  const selected = precisionReview.parse({ ...review, titleEvidence: titles, decisions: [choice] })
  expect(confirmedDecisions(selected)).toEqual([])
})

it.each([0, 3])('rejects outline page %i outside the one-based PDF page range', (page) => {
  expect(() => precisionEvidence({ ...report, pdfCandidates: [{ ...outline, page }] })).toThrow()
})

it('requires a paired PDF digest for outline evidence', () => {
  expect(() => precisionEvidence({ ...report, pdfSha256: undefined })).toThrow('PDF 来源或页码无效')
})

const match = {
  insertPath: ['A1'], viewName: '端视图', circleHandle: 'C', diameter: 8,
  projections: [{ insertPath: ['A2'], viewName: '侧视图', axis: 'x', edgeHandles: ['5', '6'] }],
}
const projected = {
  ...dimension, insertPath: ['A2'], type: 0, circles: [], linearEdges: { handles: ['5', '6'], value: 8 },
}

it.each([dimension, projected])('skips an exact outline match for $insertPath but locates a unique text candidate', (row) => {
  const input = { ...report, viewMatches: [match], dimensions: [row] }
  expect(precisionEvidence(input).matches).toEqual([match])

  const mixed = precisionEvidence({
    ...input, ...mixedPdf, dimensions: [{ ...row, pdfCandidateIndices: [0, 1] }],
  })
  expect(mixed.matches?.[0]?.pdfLocation).toEqual({
    dimensionId: [...row.insertPath, row.handle].join('/'), page: 1, originRatio: text.originRatio,
  })
  expect(mixed.rows[0]?.options.filter(option => option.page)).toEqual([
    { ...text, id: 'pdf-0', label: 'PDF 第 1 页候选' },
    { ...outline, id: 'pdf-1', label: 'PDF 第 2 页轮廓读数' },
  ])
})
