/** MY06 · 阀杆端部倒角和轴向尺寸链的跨版联动。 */
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { reviseStem } from '../src/cad-flange-revision.ts'
import * as delivery from '../src/cad-local-delivery.ts'
import { createLocalCadChannel, parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { resolvePart } from '../src/cad-part-version.ts'
import { stemInspection, stemManifest, stemRecipe } from '../src/cad-stem-manifest.ts'

const session = 'my06-stem'
const drawingId = randomUUID()
const parentId = randomUUID()
const requestId = randomUUID()
const chamfer = { size: 1, angleDegrees: 45, original: 'C1' } as const
const roughness = { parameter: 'Ra', value: 0.8, unit: 'μm', removal: 'required' } as const
const left = { id: 'left', length: 50, diameter: 30, chamfer, roughness }
const slot = { width: 8, totalLength: 36, depth: 4, offset: 20, face: 'front' } as const
const middle = { id: 'guide', length: 90, diameter: 40, designation: 'k6', slot }
const centerHole = { form: 'B', diameter: 2.5, seatDiameter: 6.3, outerDiameter: 8, depth: 7, tipDepth: 0.75 } as const
const right = { id: 'right', length: 40, diameter: 24, centerHole }
const parent = stemRecipe.parse({
  units: 'mm', segments: [left, middle, right], datums: { measurement: 'shoulder-2', assembly: 'right' },
})
const changed = { ...left, length: 55.001, chamfer: { ...chamfer, size: 2 } }
const read = async () => ({ jobId: parentId, stem: { drawingId, recipe: parent } })

function revise(segments: object[]) {
  return resolvePart({ stem: { parentId, units: 'mm', segments } }, session, requestId, read)
}

afterEach(() => { vi.restoreAllMocks() })

it('左端改长 5.001 mm 并改 C2，后续轴肩、槽、中心孔及整轴基准联动，保留测点编号', async () => {
  const before = stemInspection(parent, drawingId)
  const { stem } = await revise([changed, middle, right])
  if (!stem) throw new Error('缺少新版阀杆')
  expect(stem).toMatchObject({ drawingId, parentId, recipe: { segments: [changed, middle, right] } })
  const after = stemInspection(stem.recipe, stem.drawingId)
  const drawing = parseLocalDrawing(JSON.stringify(stemManifest(stem.recipe, stem.drawingId)))
  const entity = (id: string) => drawing.entities.find(item => item.id === id)
  expect(entity('stem-profile')).toMatchObject({ closed: true, points: [
    [0, 13], [2, 15], [55.001, 15], [55.001, 20], [145.001, 20], [145.001, 12], [185.001, 12],
    [185.001, -12], [145.001, -12], [145.001, -20], [55.001, -20], [55.001, -15], [2, -15], [0, -13],
  ] })
  expect(entity('stem-axis')).toMatchObject({ layer: 'CENTER', start: [-5, 0], end: [190.001, 0] })
  expect(entity('segment-left-length')).toMatchObject({ start: [0, -13], end: [55.001, -15], expected: 55.001 })
  expect(entity('segment-left-diameter')).toMatchObject({ start: [28.5005, -15], end: [28.5005, 15] })
  expect(entity('segment-left-roughness')).toMatchObject({ edgeIndex: 1, point: [expect.any(Number), 15] })
  expect(entity('segment-guide-length')).toMatchObject({ start: [55.001, -20], end: [145.001, -20], expected: 90 })
  expect(entity('segment-right-length')).toMatchObject({ start: [145.001, -12], end: [185.001, -12], expected: 40 })
  expect(entity('total-length')).toMatchObject({ start: [0, -13], end: [185.001, -12], expected: 185.001 })
  expect(entity('stem-detail-2-slot-main-left-arc')).toMatchObject({ center: [79.001, 0], radius: 4 })
  const drill = entity('stem-detail-3-centerHole-main-drill')
  if (drill?.type !== 'polyline') throw new Error('缺少右端中心孔轮廓')
  expect(drill.points[0]).toEqual([185.001, 4])
  expect(drill.points[4]).toEqual([177.251, 0])
  expect(after.features.filter(row => row.type === 'shoulder')).toMatchObject([
    { x: 55.001, edgeIndices: [2, 10] }, { x: 145.001, edgeIndices: [4, 8] },
  ])
  expect(after.features[0]).toMatchObject({ totalLength: 185.001, datums: [{ x: 145.001 }, { x: 185.001 }] })
  const ids = (sheet: typeof before) => sheet.characteristics.map(({ id, featureId, dimensionId, positions }) =>
    ({ id, featureId, dimensionId, positions }))
  expect(ids(after)).toEqual(ids(before))
  expect(after.characteristics.find(row => row.parameter === 'totalLength')).toMatchObject({ reference: true, positions: [] })
  expect(after.characteristics.find(row => row.parameter === 'size')).toMatchObject({
    id: drawingId + '/stem-detail-1-chamfer/size', dimensionId: 'stem-detail-1-chamfer-size-dimension',
    nominal: 2, source: { path: 'stem.segments[0].chamfer.size', original: 'C1' },
  })
  const angle = after.characteristics.find(row => row.parameter === 'angleDegrees')
  expect(angle).toMatchObject({ nominal: 45, unit: '°' })
  expect(angle).toEqual(before.characteristics.find(row => row.parameter === 'angleDegrees'))
  expect(parent.segments).toEqual([left, middle, right])
  expect(stemInspection(parent, drawingId)).toEqual(before)
})

it.each([0, 2])('轴段索引 %i 的镜像倒角与剖面填充、原生轴向标注共用切点', index => {
  const end = { length: 2.001, diameter: 24, chamfer: { ...chamfer, size: 2 }, roughness }
  const plain = { length: 50, diameter: 30 }
  const segments = index === 0 ? [end, middle, plain] : [plain, middle, end]
  const recipe = stemRecipe.parse({ units: 'mm', segments })
  const drawing = parseLocalDrawing(JSON.stringify(stemManifest(recipe, drawingId)))
  const prefix = 'stem-detail-' + (index + 1) + '-chamfer-'
  const find = (suffix: string) => drawing.entities.find(item => item.id === prefix + suffix)
  const section = find('section')
  const dimension = find('size-dimension')
  if (section?.type !== 'polyline' || dimension?.type !== 'linear_dimension') throw new Error('缺少倒角剖面或标注')
  expect(find('material')).toMatchObject({ type: 'hatch', points: section.points })
  expect(find('note-1')).toMatchObject({ text: '2×45°' })
  expect(dimension.expected).toBe(2)
  expect(section.points).toContainEqual(dimension.start)
  expect(section.points).toContainEqual(dimension.end)
  expect(dimension.end[0] - dimension.start[0]).toBeCloseTo(index === 0 ? 2 : -2, 9)
  expect(dimension.end[1] - dimension.start[1]).toBeCloseTo(2, 9)
  const x = index === 0 ? 2 : 140.001
  expect(find('main-rim')).toMatchObject({ start: [x, -12], end: [x, 12] })
  const rough = drawing.entities.find(item => item.type === 'surface_finish')
  if (!rough) throw new Error('缺少外圆粗糙度标注')
  const landStart = index === 0 ? 2 : 140
  expect(rough.point[0]).toBeGreaterThan(landStart)
  expect(rough.point[0]).toBeLessThan(landStart + 0.001)
  const total = drawing.entities.find(item => item.id === 'total-length')
  expect(total).toMatchObject(index === 0 ? { start: [0, -10] } : { end: [142.001, -10] })
})

it('新增倒角时保留原有尺寸 ID，改长后中心线越过原图框则拒绝', async () => {
  const first = { id: 'left', length: 50, diameter: 30 }
  const guide = { length: 90, diameter: 40 }
  const last = { length: 40, diameter: 24 }
  const recipe = stemRecipe.parse({ units: 'mm', segments: [first, guide, last] })
  const input = { stem: { parentId, units: 'mm', segments: [changed, guide, last] } }
  const { stem } = await resolvePart(input, session, requestId, async () => ({ stem: { drawingId, recipe } }))
  if (!stem) throw new Error('缺少新版阀杆')
  const ids = stemInspection(stem.recipe, drawingId).characteristics.map(row => row.id)
  expect(ids).toEqual(expect.arrayContaining(stemInspection(recipe, drawingId).characteristics.map(row => row.id)))
  expect(new Set(ids).size).toBe(ids.length)
  const framed = (source: typeof recipe) => parseLocalDrawing(JSON.stringify({
    ...stemManifest(source, drawingId), sheet: { bounds: [-10, -50, 186, 150] },
  }))
  expect(framed(recipe).sheet?.bounds).toEqual([-10, -50, 186, 150])
  expect(() => framed(stem.recipe)).toThrow('图元 2 超出图框')
})

it('改短时按继承的键槽外缘和含钻尖总深拒绝压线，剩余 1 μm 可生成', async () => {
  const guide = { id: middle.id, diameter: middle.diameter, length: 56 }
  const tip = { id: right.id, diameter: right.diameter, length: 7.75 }
  await expect(revise([left, guide, right])).rejects.toThrow('槽左边距')
  await expect(revise([left, middle, tip])).rejects.toThrow('钻尖深度')
  const result = await revise([left, { ...guide, length: 56.001 }, { ...tip, length: 7.751 }])
  expect(result.stem?.recipe.segments).toEqual([left, { ...middle, length: 56.001 }, { ...right, length: 7.751 }])
  expect(parent.segments).toEqual([left, middle, right])
})

it('完整轴段改版省略倒角时继承，更新时保留原注法，仅显式 null 清除', async () => {
  const head = { id: left.id, diameter: left.diameter, length: 51 }
  const change = (patch: object) => revise([{ ...head, ...patch }, middle, right])
  const inherited = await change({})
  expect(inherited.stem?.recipe.segments[0]).toEqual({ ...left, length: 51 })
  const resized = await change({ chamfer: { size: 2, angleDegrees: 45 } })
  expect(resized.stem?.recipe.segments[0]?.chamfer).toEqual(changed.chamfer)
  await expect(change({ chamfer: { ...changed.chamfer, original: 'C2' } })).rejects.toThrow('倒角原注法')
  await expect(change({ length: 1 })).rejects.toThrow('段长')
  const removed = await change({ chamfer: null })
  expect(removed.stem?.recipe.segments[0]).toEqual({ ...head, roughness })
  expect(parent.segments[0]).toEqual(left)
})

it('拒绝倒角吃尽半径或段长、中段错位、叠加加工、精度超限及轮廓顶点溢出', async () => {
  await expect(revise([{ ...left, length: 1 }, middle, right])).rejects.toThrow('倒角尺寸须小于所在段长')
  await expect(revise([{ ...left, diameter: 2 }, middle, right])).rejects.toThrow('倒角尺寸须小于轴段半径')
  await expect(revise([left, { ...middle, slot: null, chamfer }, right])).rejects.toThrow('首段或末段')
  await expect(revise([left, middle, { ...right, chamfer }])).rejects.toThrow('复合加工')
  for (const invalid of [{ size: 0 }, { size: 1.0001 }, { angleDegrees: 30 }]) {
    await expect(revise([{ ...left, chamfer: { ...chamfer, ...invalid } }, middle, right])).rejects.toThrow()
  }
  const chain = Array.from({ length: 499 }, (_, i) => ({ diameter: 40 + i % 2, length: 10 }))
  expect(() => stemRecipe.parse({ units: 'mm', segments: [left, ...chain] })).toThrow('2000')
})

function desktop(recipe = parent) {
  const publish = vi.spyOn(delivery, 'deliverLocalDrawing').mockResolvedValue({ dwgPath: 'revision.dwg' })
  const records = new Map<string, delivery.LocalDrawingFiles>([
    [parentId, { dwgPath: 'original.dwg', stem: { drawingId, recipe } }],
  ])
  const lookup = async (sessionId: string, id?: string) => {
    if (!id || sessionId !== session) return
    const files = records.get(id)
    if (files) return { ...files, jobId: id, summary: '阀杆' }
  }
  const channel = createLocalCadChannel('test', 'test.py', vi.fn(), (_, id, result) => { records.set(id, result) },
    undefined, undefined, undefined, undefined, undefined, undefined, lookup)
  const skills = [{ skillId: 'omnicad-drafting', name: '制图', description: '', enabled: true }]
  const edit = async (jobId: string, changes: object, next = randomUUID()) => {
    await reviseStem({ action: 'stem-revise', sessionId: session, jobId, requestId: next, ...changes },
      channel, skills, { read: lookup })
    return next
  }
  return { records, publish, edit }
}

it('单段改长继承原倒角，超界和交付失败后可取原版，重试仅发布一版', async () => {
  const { records, publish, edit } = desktop()
  publish.mockRejectedValueOnce(new Error('改版交付失败'))
  const submit = (length: number) => edit(parentId, { index: 0, length, diameter: 30 }, requestId)
  const original = structuredClone(records.get(parentId))
  await expect(submit(1)).rejects.toThrow('倒角尺寸')
  expect(publish).not.toHaveBeenCalled()
  await expect(submit(55.001)).rejects.toThrow('改版交付失败')
  expect(records.has(requestId)).toBe(false)
  expect(records.get(parentId)).toEqual(original)
  await submit(55.001)
  await submit(55.001)
  expect(publish).toHaveBeenCalledTimes(2)
  expect(records.get(requestId)?.stem).toMatchObject({
    drawingId, parentId, recipe: { segments: [{ ...left, length: 55.001 }, middle, right] },
  })
  expect(records.get(parentId)).toEqual(original)
})

it('从桌面提交左端倒角，再合并改长和右端替换，清除时仅影响所选端', async () => {
  const first = { id: left.id, diameter: left.diameter, length: left.length }
  const recipe = stemRecipe.parse({ ...parent, segments: [first, middle, right] })
  const { records, publish, edit: submit } = desktop(recipe)
  const head = { index: 0, diameter: 30, length: 50 }
  const added = await submit(parentId, { ...head, chamfer })
  expect(records.get(added)?.stem?.recipe.segments[0]).toEqual({ ...first, chamfer })
  const updated = await submit(added, { edits: [
    { ...head, length: 55.001, chamfer: { size: 2, angleDegrees: 45 } },
    { index: 2, diameter: 24, length: 40, centerHole: null, chamfer },
  ] })
  expect(records.get(updated)?.stem).toMatchObject({ drawingId, parentId: added, recipe: { segments: [
    { ...first, length: 55.001, chamfer: changed.chamfer }, middle, { id: 'right', diameter: 24, length: 40, chamfer },
  ] } })
  const removed = await submit(updated, { ...head, length: 55.001, chamfer: null })
  const result = records.get(removed)?.stem?.recipe
  expect(result?.segments[0]).toEqual({ ...first, length: 55.001 })
  expect(result?.segments[2]?.chamfer).toEqual(chamfer)
  expect(records.get(updated)?.stem?.recipe.segments[0]?.chamfer).toEqual(changed.chamfer)
  expect(publish).toHaveBeenCalledTimes(3)
})
