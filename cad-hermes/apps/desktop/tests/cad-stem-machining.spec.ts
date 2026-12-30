/** B103 / B107 方头与键槽在主视、端视和剖面之间的尺寸与方向。 */
import { expect, it } from 'vitest'
import { simpleHatchBoundary } from '../src/cad-hatch-boundary.ts'
import type { StemDetail, StemDetailContext } from '../src/cad-stem-detail.ts'
import { stemSlotDetail, stemSquareDetail } from '../src/cad-stem-machining.ts'
import { stemModel, stemRecipe, type StemRecipe } from '../src/cad-stem-model.ts'

type Segment = StemRecipe['segments'][number]
const square = { side: 14, length: 18, angleDegrees: 0 }
const slot = { width: 8, totalLength: 36, depth: 4, offset: 20, face: 'front' } as const
const left = { diameter: 30, length: 50, square }
const middle = { diameter: 40, length: 90, designation: 'k6', slot }
const right: Segment = {
  diameter: 24, length: 40,
  thread: {
    kind: 'internal', diameter: 8, pitch: 1.25, hand: 'right', grade: '6H', length: 12,
    drillDiameter: 6.8, drillDepth: 16, tipDepth: 0,
  },
}

function context(index: number, segments: Segment[] = [left, middle, right]): StemDetailContext {
  const model = stemModel(stemRecipe.parse({ units: 'mm', segments }))
  const segment = model.segments[index]
  if (!segment) throw new Error('缺少测试轴段')
  return { segment, left: index === 0, cx: 123, cy: 84, gap: model.gap, maxRadius: model.maxRadius }
}

function verify(view: StemDetail, expected: Record<string, number>) {
  const entities = [...view.main, ...view.detail]
  expect(new Set(entities.map(item => item.id)).size).toBe(entities.length)
  expect(view.dimensions).toHaveLength(Object.keys(expected).length)
  expect(Object.fromEntries(view.dimensions.map(item => [item.parameter, item.nominal]))).toEqual(expected)
  for (const { start, end, angle, nominal } of view.dimensions) {
    const radians = angle * Math.PI / 180
    const projected = (end[0] - start[0]) * Math.cos(radians) + (end[1] - start[1]) * Math.sin(radians)
    expect(Math.abs(projected)).toBeCloseTo(nominal, 9)
  }
}

it('0° 方头仅在实际端部收窄，肩线补齐主轮廓中间一段', () => {
  const first = stemSquareDetail(context(0))
  const last = stemSquareDetail(context(2, [right, middle, left]))
  expect(first.profileTop).toEqual([[0, 7], [18, 7], [18, 15], [50, 15]])
  expect(last.profileTop).toEqual([[130, 15], [162, 15], [162, 7], [180, 7]])
  expect(first.main).toMatchObject([{ type: 'line', layer: 'OUTLINE', start: [18, -7], end: [18, 7] }])
  expect(last.main).toMatchObject([{ type: 'line', layer: 'OUTLINE', start: [162, -7], end: [162, 7] }])
  for (const view of [first, last]) {
    verify(view, { side: 14, length: 18 })
    expect(view.detail.some(item => item.type === 'arc')).toBe(false)
    const stock = view.detail.find(item => item.type === 'circle')
    if (!stock) throw new Error('缺少端视外圆')
    const [x, y] = stock.center
    expect(y).toBe(84)
    expect(stock.radius).toBe(15)
    const face = view.detail.find(item => item.id === 'face')
    if (face?.type !== 'polyline') throw new Error('缺少方头端面')
    expect(face.closed).toBe(true)
    expect(face.points).toHaveLength(4)
    expect(face.points).toEqual(expect.arrayContaining([[x - 7, y - 7], [x + 7, y - 7], [x + 7, y + 7], [x - 7, y + 7]]))
    expect(view.dimensions.find(item => item.parameter === 'side')).toMatchObject({ angle: 0 })
  }
})

it.each([22.5, 67.5])('转角 %s° 在右端端视中镜像，两端主投影的前后棱方向相同', (angleDegrees) => {
  const head = { ...left, square: { ...square, angleDegrees } }
  const first = stemSquareDetail(context(0, [head, middle]))
  const last = stemSquareDetail(context(1, [middle, head]))
  for (const view of [first, last]) {
    verify(view, { side: 14, length: 18 })
    const stock = view.detail.find(item => item.type === 'circle')
    const face = view.detail.find(item => item.id === 'face')
    const side = view.dimensions.find(item => item.parameter === 'side')
    if (!stock || face?.type !== 'polyline' || !side) throw new Error('缺少方头端视或对边')
    const [x, y] = stock.center
    expect(face.points).toHaveLength(4)
    for (const [index, corner] of face.points.entries()) {
      const next = face.points[(index + 1) % 4]!
      expect(Math.hypot(next[0] - corner[0], next[1] - corner[1])).toBeCloseTo(14, 10)
      expect(Math.hypot(corner[0] - x, corner[1] - y)).toBeCloseTo(7 * Math.SQRT2, 10)
    }
    const height = Math.max(...face.points.map(point => point[1] - y))
    expect(view.profileTop?.[view === first ? 0 : 3]?.[1]).toBeCloseTo(height, 10)
    const front = view.main.find(item => item.id === 'front')
    const back = view.main.find(item => item.layer === 'HIDDEN')
    if (front?.type !== 'line' || back?.type !== 'line') throw new Error('缺少投影棱线')
    const direction = view === first ? 1 : -1
    const nearest = face.points.toSorted((a, b) => direction * (b[0] - a[0]))[0]!
    expect(Math.sign(front.start[1])).toBe(angleDegrees < 45 ? -1 : 1)
    expect(front.start[1]).toBeCloseTo(nearest[1] - y, 10)
    expect(front.end[1]).toBe(front.start[1])
    expect(back.start[1]).toBeCloseTo(-front.start[1], 10)
    expect(front.end[0] - front.start[0]).toBe(direction * 18)
    expect(side.angle).toBe(view === first ? angleDegrees : 180 - angleDegrees)
    expect(view.detail.find(item => item.type === 'arc')).toMatchObject({
      center: stock.center, start_angle: view === first ? 0 : 180 - angleDegrees,
      end_angle: view === first ? angleDegrees : 180,
    })
    const axis = side.angle * Math.PI / 180
    const clearance = (side.base[1] - y) * Math.cos(axis) - (side.base[0] - x) * Math.sin(axis)
    expect(Math.abs(clearance)).toBeCloseTo(stock.radius + 10, 10)
  }
})

it('45° 投影重合的棱只保留可见线，改版后的右端按新轴肩定位', () => {
  const head = { ...left, square: { ...square, angleDegrees: 45 } }
  const before = stemSquareDetail(context(1, [middle, head]))
  const after = stemSquareDetail(context(1, [{ ...middle, diameter: 42, length: 100 }, head]))
  expect(before.main.find(item => item.id === 'front')).toMatchObject({ start: [140, 0], end: [122, 0] })
  expect(after.main.find(item => item.id === 'front')).toMatchObject({ start: [150, 0], end: [132, 0] })
  expect(after.main.some(item => item.layer === 'HIDDEN')).toBe(false)
  expect(after.profileTop?.at(-1)?.[1]).toBeCloseTo(7 * Math.SQRT2, 10)
  expect(after.detail).toEqual(before.detail)
})

it('槽左边距和总长均按外缘量取，正面槽两端为与直边相切的半圆', () => {
  const ctx = context(1)
  const view = stemSlotDetail(ctx)
  verify(view, { width: 8, totalLength: 36, offset: 20, depth: 4 })
  expect(view.profileTop).toBeUndefined()
  expect(view.main).toMatchObject([
    { type: 'line', start: [74, 4], end: [102, 4] },
    { type: 'line', start: [74, -4], end: [102, -4] },
    { type: 'arc', center: [74, 0], radius: 4, start_angle: 90, end_angle: 270 },
    { type: 'arc', center: [102, 0], radius: 4, start_angle: 270, end_angle: 90 },
  ])
  const offset = view.dimensions.find(item => item.parameter === 'offset')!
  const x = offset.start[0]
  expect(view.detail.filter(item => item.type === 'arc' && item.layer === 'OUTLINE')).toMatchObject([
    { center: [x + 24, 84], radius: 4, start_angle: 90, end_angle: 270 },
    { center: [x + 52, 84], radius: 4, start_angle: 270, end_angle: 90 },
  ])
  expect(view.dimensions.find(item => item.parameter === 'totalLength')).toMatchObject({
    start: offset.end, end: [x + 56, 84], base: [x + 20, 114],
  })
  expect(view.dimensions.find(item => item.parameter === 'width')).toMatchObject({
    start: [x + 52, 80], end: [x + 52, 88], angle: 90,
  })
  expect(offset.base[1]).toBe(54)
  const moved = stemSlotDetail({ ...ctx, cx: -23, cy: -15 })
  expect(moved.main).toEqual(view.main)
  expect(moved.dimensions.find(item => item.parameter === 'offset')?.end).toEqual([x + 20 - 146, -15])
})

it.each([{ diameter: 40, length: 90 }, { diameter: 42, length: 100 }])(
  '轴径 $diameter 时横剖保留外圆弧，槽腔留空，槽深基准随外圆更新',
  (revision) => {
    const view = stemSlotDetail(context(1, [left, { ...middle, ...revision }, right]))
    const rim = view.detail.find(item => item.id === 'rim')
    const recess = view.detail.find(item => item.id === 'recess')
    const hatch = view.detail.find(item => item.type === 'hatch')
    if (rim?.type !== 'arc' || recess?.type !== 'polyline' || !hatch) throw new Error('缺少键槽剖面')
    const [x, y] = rim.center
    const radius = revision.diameter / 2
    const mouth = x + Math.sqrt(radius * radius - 16)
    const floor = x + radius - 4
    expect(rim.radius).toBe(radius)
    expect(Math.sin(rim.start_angle * Math.PI / 180) * radius).toBeCloseTo(4, 10)
    expect(rim.end_angle).toBeCloseTo(360 - rim.start_angle, 10)
    expect(recess.closed).toBe(false)
    expect(recess.points).toEqual([[mouth, y + 4], [floor, y + 4], [floor, y - 4], [mouth, y - 4]])
    expect(simpleHatchBoundary(hatch.points)).toBe(true)
    expect(hatch.points).toEqual(expect.arrayContaining(recess.points))
    for (const [px, py] of hatch.points) {
      expect(Math.hypot(px - x, py - y)).toBeLessThanOrEqual(radius + 1e-9)
      if (Math.abs(py - y) < 4) expect(px).toBeLessThanOrEqual(floor)
    }
    expect(view.dimensions.find(item => item.parameter === 'depth')).toMatchObject({
      start: [floor, y + 4], end: [x + radius, y], base: [x + radius, y + radius + 10],
    })
  },
)

it('微米级短直边和两端余量仍留下实际直槽和有效剖面', () => {
  const narrow = { ...slot, offset: 0.001, totalLength: 8.001, depth: 0.405 }
  const view = stemSlotDetail(context(0, [{ diameter: 40, length: 8.003, slot: narrow }, right]))
  verify(view, { width: 8, totalLength: 8.001, offset: 0.001, depth: 0.405 })
  const line = view.main.find(item => item.type === 'line')
  const hatch = view.detail.find(item => item.type === 'hatch')
  if (!line || !hatch) throw new Error('缺少直槽或剖面')
  expect(line.end[0] - line.start[0]).toBeCloseTo(0.001, 10)
  expect(simpleHatchBoundary(hatch.points)).toBe(true)
})

it('无对应加工时不生成附加图元和尺寸', () => {
  const blank = context(0, [{ diameter: 30, length: 50 }, middle])
  const empty = { main: [], detail: [], dimensions: [], notes: [] }
  expect(stemSquareDetail(blank)).toEqual(empty)
  expect(stemSlotDetail(blank)).toEqual(empty)
})
