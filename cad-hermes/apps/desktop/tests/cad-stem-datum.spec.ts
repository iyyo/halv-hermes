import { expect, it } from 'vitest'
import { matchesStemDrawing } from '../src/cad-drawing-replay.ts'
import { validatedInspectionDrawing } from '../src/cad-inspection-read.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { resolvePart } from '../src/cad-part-version.ts'
import { stemInspection, stemManifest } from '../src/cad-stem-manifest.ts'
import { stemDatumX, stemRecipe } from '../src/cad-stem-model.ts'

const drawingId = '55b08e4f-8305-4ebc-a3af-e08945181154'
const requestId = '4985db6a-23bc-4b5d-8816-d14a27837f15'
const segments = [
  { id: 'left', diameter: 30, length: 50.001 },
  { id: 'fit', diameter: 40, length: 90.002, designation: 'k6' },
  { id: 'right', diameter: 24, length: 40 },
]
const datums = { design: 'left', measurement: 'shoulder-2', assembly: 'right' }
const recipe = stemRecipe.parse({ units: 'mm', segments, datums })

it('轴向基准必须落在指定端面或存在的轴肩上', () => {
  for (const value of [{}, null, { measurement: 'shoulder-0' }, { design: 'shoulder-3' }, { assembly: 'A' }, { side: 'left' }]) {
    expect(stemRecipe.safeParse({ ...recipe, datums: value }).success).toBe(false)
  }
  expect(stemDatumX(recipe, 'shoulder-2')).toBe(140.003)
  expect(() => stemDatumX(recipe, 'shoulder-3')).toThrow('轴肩')
})

it('改尺寸继承基准并重新定位，单改基准替换，取消后恢复无基准图版', async () => {
  const read = async () => ({ stem: { drawingId, recipe } })
  const change = (fields: object) => resolvePart({
    stem: { units: 'mm', parentId: drawingId, segments, ...fields },
  }, 'stem', requestId, read)
  const resized = await change({ segments: [segments[0], { ...segments[1], diameter: 42, length: 95 }, segments[2]] })
  const next = resized.stem!.recipe
  expect(next.datums).toEqual(datums)
  const result = stemInspection(next, drawingId)
  expect(result.features[0]).toMatchObject({ datums: [
    { x: 0, featureId: 'segment-left' }, { x: 145.001, featureId: 'segment-fit.segment-right' },
    { x: 185.001, featureId: 'segment-right' },
  ] })
  expect(result.characteristics).toHaveLength(7)
  expect(result.characteristics.find(row => row.dimensionId === 'segment-fit-diameter'))
    .toMatchObject({ nominal: 42, lowerLimit: 42.002, upperLimit: 42.018 })
  expect((await change({ datums: { design: 'right' } })).stem?.recipe.datums).toEqual({ design: 'right' })
  const cleared = (await change({ datums: null })).stem!.recipe
  expect(cleared).not.toHaveProperty('datums')
  expect(stemManifest(cleared, drawingId)).toEqual(stemManifest({ units: 'mm', segments }, drawingId))
  await expect(change({ datums })).rejects.toThrow('相同')
})

it('基准说明为中心孔短尺寸预留整段注记高度', () => {
  const centerHole = { form: 'B', diameter: 2.5, seatDiameter: 6.3, outerDiameter: 8, depth: 7, tipDepth: 0.75 }
  const sample = stemRecipe.parse({ ...recipe, segments: [{ ...segments[0], centerHole }, ...segments.slice(1)] })
  function tipClearance(input: typeof sample) {
    const manifest = parseLocalDrawing(JSON.stringify(stemManifest(input, drawingId)))
    const tip = manifest.entities.find(row => row.id?.endsWith('tipDepth-dimension'))
    const notes = manifest.entities.filter(row => row.id === 'stem-review' || row.id?.startsWith('stem-datum-'))
    if (tip?.type !== 'linear_dimension') throw new Error('缺少钻尖尺寸')
    return tip.base[1] - Math.max(...notes.map(row => row.type === 'text' ? row.insert[1] : 0))
  }
  expect(tipClearance(sample)).toBeCloseTo(tipClearance({ ...sample, datums: undefined }))
})

it('同版清单核验基准注记和轴肩关联，拒绝坐标或角色被换掉', () => {
  const drawing = parseLocalDrawing(JSON.stringify(stemManifest(recipe, drawingId)))
  const inspection: unknown = JSON.parse(JSON.stringify({ ...stemInspection(recipe, drawingId), parentId: null }))
  const sheet = { drawing: { ...drawing, drawing_id: drawingId }, versionId: drawingId, stem: { recipe, drawingId }, inspection }
  const read = () => validatedInspectionDrawing({ sheet, drawing, bytes: Buffer.alloc(0), readback: undefined })
  expect(read().sheet.characteristics).toHaveLength(7)
  const shoulders = drawing.entities.filter(row => row.id?.startsWith('stem-shoulder-'))
  expect(shoulders).toHaveLength(2)
  const saved = drawing.entities
  drawing.entities = saved.filter(row => !shoulders.includes(row))
  expect(read().sheet.characteristics).toHaveLength(7)
  drawing.entities = saved.filter(row => row !== shoulders[0])
  expect(read).toThrow('轮廓')
  drawing.entities = saved
  const other = stemInspection({ ...recipe, datums: { measurement: 'right' } }, drawingId)
  sheet.inspection = JSON.parse(JSON.stringify({ ...other, parentId: null })) as unknown
  expect(read).toThrow('基准')
  sheet.inspection = inspection
  const note = drawing.entities.find(row => row.id === 'stem-datum-measurement')
  if (note?.type !== 'text') throw new Error('缺少测量基准')
  expect(note.text).toContain('140.003 mm')
  note.text = '右端面'
  expect(read).toThrow('基准')
})

it('含基准的旧图兼容键槽剖面填充采样尾差，仍须保留全部原生尺寸和槽端半径', () => {
  const slot = { width: 8, totalLength: 36, depth: 4, offset: 20, face: 'front' }
  const sample = stemRecipe.parse({ ...recipe, segments: [segments[0], { ...segments[1], diameter: 42, slot }, segments[2]] })
  const current = parseLocalDrawing(JSON.stringify(stemManifest(sample, drawingId)))
  const drawing = structuredClone(current)
  drawing.entities = drawing.entities.filter(row => !row.id?.startsWith('stem-shoulder-'))
  const hatch = drawing.entities.find(row => row.id === 'stem-detail-2-slot-material')
  if (hatch?.type !== 'hatch') throw new Error('缺少键槽剖面填充')
  const point = hatch.points[82]
  if (!point) throw new Error('缺少圆弧采样点')
  const original = point[1]
  point[1] += 2 ** -45
  expect(point[1]).not.toBe(original)
  const inspection: unknown = JSON.parse(JSON.stringify({ ...stemInspection(sample, drawingId), parentId: null }))
  const sheet = { drawing: { ...drawing, drawing_id: drawingId }, versionId: drawingId, stem: { recipe: sample, drawingId }, inspection }
  const read = () => validatedInspectionDrawing({ sheet, drawing, bytes: Buffer.alloc(0), readback: undefined })
  expect(read().sheet.characteristics.find(row => row.name === '槽端半径')).toMatchObject({ nominal: 4, reference: true })
  for (const parameter of ['radius', 'width', 'totalLength', 'offset', 'depth']) {
    const dimension = drawing.entities.find(row => row.id === `stem-detail-2-slot-${parameter}-dimension`)
    if (dimension?.type !== 'radius_dimension' && dimension?.type !== 'linear_dimension') throw new Error('缺少键槽尺寸')
    const missing = drawing.entities.filter(row => row !== dimension)
    const requirements = drawing.requirements?.filter(row => row.id !== `req-stem-detail-2-slot-${parameter}`)
    expect(matchesStemDrawing({ ...drawing, entities: missing, requirements }, current)).toBe(false)
    expect(matchesStemDrawing({ ...drawing, entities: [...drawing.entities, dimension] }, current)).toBe(false)
    const changed = drawing.entities.map(row => row === dimension ? { ...dimension, expected: 0.001 } : row)
    expect(matchesStemDrawing({ ...drawing, entities: changed }, current)).toBe(false)
  }
  point[1] += 1e-6
  expect(read).toThrow('轮廓')
})
