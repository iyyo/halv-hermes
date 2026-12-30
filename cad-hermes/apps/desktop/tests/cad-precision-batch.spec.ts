import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { precisionReview, projectionId, viewMatches, type PrecisionReview } from '../src/cad-precision-contract.ts'
import { batchChoices, inspectionChoices, sheetData } from '../src/cad-precision-inspection.ts'
import { PrecisionStore } from '../src/cad-precision-store.ts'

const sessionId = 'batch'
const item = { id: '10/AA', name: '安装孔', lower: -0.01, upper: 0.03, basis: '图纸要求' }
const list = { action: 'precision-list', sessionId }
const publish = vi.fn()
let folder: string
let store: PrecisionStore
let review: PrecisionReview

function circle(circleHandle: string, insertPath = ['10'], diameter = 8) {
  return viewMatches.element.parse({
    insertPath, circleHandle, viewName: '端视', diameter,
    projections: [{ insertPath: ['30'], viewName: '剖面', axis: 'x', edgeHandles: ['1' + circleHandle, '2' + circleHandle] }],
  })
}

const matches = [
  circle('AA'), circle('AB'), circle('AC'), circle('AD', ['10', '20']),
  circle('AE', ['10'], 8.00000000000001), circle('AF'),
]

function request() {
  return { action: 'precision-item-save', sessionId, jobId: review.jobId, revision: review.revision, id: item.id, item }
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'precision-batch-'))
  const dwg = join(folder, 'source.dwg')
  await writeFile(dwg, 'original')
  store = new PrecisionStore(folder, () => 'owner', publish)
  review = precisionReview.parse(await store.capture(sessionId, 'owner', {
    sourceSha256: createHash('sha256').update('original').digest('hex'), units: 4,
    dimensions: [], inserts: [], viewMatches: matches,
    titleEvidence: { dwg: [{ field: 'number', value: 'F8', handle: 'A1' },
      { field: 'revision', value: '02', handle: 'A2' }], pdf: [] },
  }, dwg))
  for (const match of matches.slice(0, -1)) {
    const [side] = match.projections
    if (!side) throw new Error('Missing projection')
    review = precisionReview.parse(await store.handle({
      action: 'precision-view-save', sessionId, jobId: review.jobId, revision: review.revision,
      id: projectionId(match, side), status: 'same',
    }))
  }
  publish.mockClear()
})

afterEach(async () => { await rm(folder, { recursive: true, force: true }) })

it('offers only unsaved, reviewed circles with the same full path and unrounded diameter', () => {
  const choices = inspectionChoices(review)
  expect(choices.find(choice => choice.id === '10/AE')?.diameter).toBe(8)
  expect(batchChoices(choices, item.id, []).map(choice => choice.id)).toEqual(['10/AB', '10/AC'])
  expect(batchChoices(choices, item.id, [{ ...item, id: '10/AC' }]).map(choice => choice.id)).toEqual(['10/AB'])
  expect(batchChoices(choices, item.id, [item])).toEqual([])
  expect(batchChoices(choices, '10/AF', [])).toEqual([])
  expect(batchChoices(choices, '10/FF', [])).toEqual([])
})

it('saves one revision in request order and reopens separately numbered, editable characteristics', async () => {
  const save = { ...request(), additionalIds: ['10/AC', '10/AB'] }
  const next = precisionReview.parse(await store.handle(save))
  expect(next.revision).toBe(review.revision + 1)
  expect(publish).toHaveBeenCalledExactlyOnceWith(sessionId, review.jobId, false)
  expect(next.inspectionItems).toEqual([item, { ...item, id: '10/AC' }, { ...item, id: '10/AB' }])
  expect(next.inspectionNumbers).toEqual({ '10/AA': 1, '10/AC': 2, '10/AB': 3 })
  await expect(store.handle(save)).rejects.toThrow('更新')
  const reopened = new PrecisionStore(folder, () => 'owner', publish)
  expect(await reopened.handle(list)).toEqual([next])
  const edit = { ...request(), revision: next.revision, id: '10/AC', item: { ...item, id: '10/AC', name: '孔二' } }
  const edited = precisionReview.parse(await reopened.handle(edit))
  expect(sheetData(edited).items.map(row => [row.match.circleHandle, row.number, row.name])).toEqual([
    ['AA', 1, '安装孔'], ['AC', 2, '孔二'], ['AB', 3, '安装孔'],
  ])
})

it('rejects the entire request for invalid IDs, pending projections, different blocks or different raw diameters', async () => {
  for (const additionalIds of [
    [], '10/AB', [42], [item.id], ['10/AB', '10/AB'], ['10/AB', '10/FF'], ['10/AB', '10/AF'],
    ['10/AB', '10/20/AD'], ['10/AB', '10/AE'], Array.from({ length: 200 }, (_, i) => '10/B' + String(i)),
  ]) {
    await expect(store.handle({ ...request(), additionalIds })).rejects.toThrow()
  }
  const save = { ...request(), additionalIds: ['10/AB'] }
  await expect(store.handle({ ...save, id: '10/AF', item: { ...item, id: '10/AF' } })).rejects.toThrow('核对')
  await expect(store.handle({ ...save, item: { ...item, lower: -8 } })).rejects.toThrow('极限尺寸')
  await expect(store.handle({ ...save, item: { ...item, id: '10/AC' } })).rejects.toThrow('来源圆')
  expect(publish).not.toHaveBeenCalled()
  expect(await store.handle(list)).toEqual([review])
})

it('prevents batch edits, deletes and overwriting an existing target', async () => {
  review = precisionReview.parse(await store.handle(request()))
  const save = { ...request(), additionalIds: ['10/AB'] }
  await expect(store.handle({ ...save, item: { ...item, name: '替换' } })).rejects.toThrow('新增')
  await expect(store.handle({ ...save, item: null })).rejects.toThrow('新增')
  const other = { ...request(), id: '10/AC', item: { ...item, id: '10/AC' } }
  await expect(store.handle({ ...other, additionalIds: ['10/AB', item.id] })).rejects.toThrow()
  expect(await store.handle(list)).toEqual([review])
  const next = precisionReview.parse(await store.handle({ ...other, additionalIds: ['10/AB'] }))
  expect(next.inspectionNumbers).toEqual({ '10/AA': 1, '10/AC': 2, '10/AB': 3 })
})
