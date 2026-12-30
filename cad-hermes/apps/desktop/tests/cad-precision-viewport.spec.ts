import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { precisionReview, projectionId, viewMatches, type PrecisionReview } from '../src/cad-precision-contract.ts'
import { sheetData } from '../src/cad-precision-inspection.ts'
import { previewSheet } from '../src/cad-precision-output.ts'
import { sheetPreview } from '../src/cad-precision-preview-contract.ts'
import { PrecisionStore } from '../src/cad-precision-store.ts'

vi.mock('../src/cad-precision-output.ts', async original => ({
  ...await original<typeof import('../src/cad-precision-output.ts')>(),
  previewSheet: vi.fn(),
}))

const sessionId = 'paper'
const ids = ['10/AA', '10/AB', '10/20/AC']
const matches = viewMatches.parse(ids.map((id, index) => ({
  insertPath: id.split('/').slice(0, -1), circleHandle: id.split('/').at(-1), viewName: '端视', diameter: 8,
  projections: [{ insertPath: ['30'], viewName: '剖面', axis: 'x', edgeHandles: ['A' + String(index), 'B' + String(index)] }],
})))
const raw = {
  sourceSha256: createHash('sha256').update('original').digest('hex'), units: 4,
  dimensions: [], inserts: [], viewMatches: matches,
  titleEvidence: { dwg: [{ field: 'number', value: 'F8', handle: 'A1' },
    { field: 'revision', value: '02', handle: 'A2' }], pdf: [] },
}
const option = { handle: '74', layout: '布局一', scale: 0.5, rotation: 90 }
const preview = sheetPreview.parse({
  svg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>', width: 200, height: 200,
  targets: ids.map((id, index) => ({
    id, number: index + 1, x: 40, y: 40, r: 5, cx: 100, cy: 100, radius: 10, top: 0, bottom: 200,
  })),
  viewportChoices: [
    { path: '10', options: [option, { ...option, handle: '75', rotation: 0 }] },
    { path: '10/20', options: [{ ...option, handle: '76' }, { ...option, handle: '77' }] },
  ],
})
const position = { x: 0.3, y: 0.4 }
let folder: string
let dwg: string
let store: PrecisionStore
let review: PrecisionReview

function request(action: string, id: string) {
  return { sessionId, jobId: review.jobId, revision: review.revision, action, id }
}

async function save(action: string, id: string, payload: object) {
  review = precisionReview.parse(await store.handle({ ...request(action, id), ...payload }))
}

function choose(viewport: string | null, id = '10/AA') {
  return save('precision-viewport-save', id, { viewport })
}

function projection(index: number) {
  const match = matches[index]
  const side = match?.projections[0]
  if (!match || !side) throw new Error('missing projection')
  return projectionId(match, side)
}

beforeEach(async () => {
  vi.mocked(previewSheet).mockReset().mockResolvedValue(preview)
  folder = await mkdtemp(join(tmpdir(), 'precision-viewport-'))
  dwg = join(folder, 'source.dwg')
  await writeFile(dwg, 'original')
  store = new PrecisionStore(folder, () => 'owner', vi.fn(), 'deliver_drawing.py')
  review = precisionReview.parse(await store.capture(sessionId, 'owner', raw, dwg))
  for (const [index, id] of ids.entries()) {
    await save('precision-view-save', projection(index), { status: 'same' })
    await save('precision-item-save', id, { item: { id, name: '孔', lower: 0, upper: 0.1, basis: '图纸' } })
  }
})
afterEach(async () => { await rm(folder, { recursive: true, force: true }) })

it('persists the exact block path and releases only that block’s locks on changes', async () => {
  await choose('76', '10/20/AC')
  await choose('74')
  for (const id of ids) await save('precision-position-save', id, { position })
  const previous = review
  await choose('74', '10/AB')
  expect(review).toEqual(previous)
  await choose('75', '10/AB')
  expect(review.inspectionPositions).toEqual({ '10/20/AC': position })
  expect(sheetData(review).viewports).toEqual({ '10': '75', '10/20': '76' })
  expect(await store.capture(sessionId, 'owner', raw, dwg)).toEqual(review)
  await save('precision-position-save', '10/AA', { position })
  vi.mocked(previewSheet).mockRejectedValue(new Error('invalid viewport'))
  await choose(null, '10/AB')
  expect(review.inspectionViewports).toEqual({ '10/20': '76' })
  expect(review.inspectionPositions).toEqual({ '10/20/AC': position })
})

it('removes selections only when the last characteristic disappears or the evidence changes', async () => {
  await choose('74')
  await choose('76', '10/20/AC')
  await save('precision-item-save', '10/AA', { item: null })
  expect(review.inspectionViewports?.['10']).toBe('74')
  await save('precision-view-save', projection(1), { status: 'pending' })
  expect(review.inspectionViewports).toEqual({ '10/20': '76' })
  const changed = await store.capture(sessionId, 'owner', { ...raw, viewMatches: matches.slice(1) }, dwg)
  expect(changed?.revision).toBe(review.revision + 1)
  expect(changed?.inspectionViewports).toBeUndefined()
})

it('requires the current source and an offered handle for this exact saved circle path', async () => {
  await expect(choose('74', '10/FF')).rejects.toThrow(/检验特性/u)
  await expect(choose(null, '10/FF')).rejects.toThrow(/检验特性/u)
  await expect(choose('invalid')).rejects.toThrow()
  expect(previewSheet).not.toHaveBeenCalled()
  await expect(choose('76')).rejects.toThrow(/视口/u)
  await expect(choose('FF')).rejects.toThrow(/视口/u)
  vi.mocked(previewSheet).mockResolvedValueOnce({ ...preview, viewportChoices: undefined })
  await expect(choose('74')).rejects.toThrow(/视口/u)
  await writeFile(dwg, 'replaced')
  await expect(choose('74')).rejects.toThrow(/换版/u)
  expect(await store.handle({ action: 'precision-list', sessionId })).toEqual([review])
})

it('rejects a stale preview when a position changes during rendering', async () => {
  vi.mocked(previewSheet).mockImplementationOnce(async () => {
    await save('precision-position-save', '10/AA', { position })
    return preview
  })
  await expect(choose('74')).rejects.toThrow(/更新/u)
  expect(await store.handle({ action: 'precision-list', sessionId })).toEqual([review])
  expect(review.inspectionPositions).toEqual({ '10/AA': position })
})

it('accepts stale selections with zero or one alternative and rejects ambiguous or malformed choices', () => {
  const choice = { path: '10', options: [option] }
  const parse = (...viewportChoices: unknown[]) => sheetPreview.safeParse({ ...preview, viewportChoices }).success
  expect(parse(choice)).toBe(true)
  expect(parse({ ...choice, options: [] })).toBe(true)
  expect(parse(choice, choice)).toBe(false)
  expect(parse({ ...choice, path: '20' })).toBe(false)
  expect(parse({ ...choice, options: [option, option] })).toBe(false)
  for (const invalid of [{ scale: 0 }, { handle: 'GG' }, { rotation: 45 }, { layout: ' ' }]) {
    expect(parse({ ...choice, options: [{ ...option, ...invalid }] })).toBe(false)
  }
})
