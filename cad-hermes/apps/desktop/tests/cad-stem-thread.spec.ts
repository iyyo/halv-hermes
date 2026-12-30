/** Synthetic B103 / B107 axial sections in millimetres. */
import { expect, it } from 'vitest'
import { simpleHatchBoundary } from '../src/cad-hatch-boundary.ts'
import { stemModel, stemRecipe, type StemRecipe } from '../src/cad-stem-model.ts'
import { stemThreadDetail } from '../src/cad-stem-thread.ts'

type Segment = StemRecipe['segments'][number]
type View = ReturnType<typeof stemThreadDetail>
const square = { diameter: 30, length: 50, square: { side: 14, length: 18, angleDegrees: 0 } }
const middle: Segment = {
  diameter: 40, length: 90, designation: 'k6',
  slot: { width: 8, totalLength: 36, depth: 4, offset: 20, face: 'front' },
}
const internal = {
  kind: 'internal', diameter: 8, pitch: 1.25, grade: '6H', hand: 'right', length: 12,
  drillDiameter: 6.8, drillDepth: 16, tipDepth: 0,
} as const
const external = {
  kind: 'external', diameter: 24, pitch: 2, grade: '6g', hand: 'left', length: 16, rootDiameter: 21.5,
} as const
const tapped = { diameter: 24, length: 40, thread: internal }

function draw(segments: Segment[], left: boolean) {
  const model = stemModel(stemRecipe.parse({ units: 'mm', segments }))
  const segment = model.segments.at(left ? 0 : -1)
  if (!segment) throw new Error('Missing terminal segment')
  const { gap, maxRadius } = model
  return stemThreadDetail({ segment, left, cx: 100, cy: 50, gap, maxRadius })
}

function verifySection(view: View, measurements: Record<string, number>) {
  const entities = [...view.main, ...view.detail]
  expect(new Set(entities.map(item => item.id)).size).toBe(entities.length)
  expect(view.profileTop).toBeUndefined()
  const hatches = view.detail.filter(item => item.type === 'hatch')
  expect(hatches).toHaveLength(1)
  const hatch = hatches[0]
  if (!hatch) throw new Error('Missing thread section material')
  expect(hatch.layer).toBe('HATCH')
  expect(simpleHatchBoundary(hatch.points)).toBe(true)
  expect(view.detail.find(item => item.type === 'polyline')).toMatchObject({
    layer: 'SECTION', closed: true, points: hatch.points,
  })
  expect(view.detail.find(item => item.layer === 'CENTER')).toMatchObject({
    type: 'line', start: [expect.any(Number), 50], end: [expect.any(Number), 50],
  })
  expect(view.dimensions).toHaveLength(Object.keys(measurements).length)
  expect(Object.fromEntries(view.dimensions.map(item => [item.parameter, item.nominal]))).toEqual(measurements)
  for (const { parameter, start, end, base, nominal, angle } of view.dimensions) {
    const diameter = /diameter/iu.test(parameter)
    const axis = diameter ? 1 : 0
    expect(angle).toBe(diameter ? 90 : 0)
    expect(nominal).toBeGreaterThan(0)
    expect(Math.abs(end[axis] - start[axis])).toBeCloseTo(nominal, 8)
    const outside = diameter ? 0 : 1
    const bounds = hatch.points.map(point => point[outside])
    expect(base[outside] < Math.min(...bounds) || base[outside] > Math.max(...bounds)).toBe(true)
  }
  return hatch.points
}

// Intersections in ascending pairs delimit actual material, including on the sloped drill tip.
function cutAt(points: [number, number][], x: number) {
  const crossings: number[] = []
  let previous = points.at(-1)
  for (const point of points) {
    if (previous && (previous[0] < x) !== (point[0] < x)) {
      const fraction = (x - previous[0]) / (point[0] - previous[0])
      crossings.push(previous[1] + fraction * (point[1] - previous[1]))
    }
    previous = point
  }
  return crossings.sort((a, b) => a - b)
}

it('projects the right M8 flat-bottom hole from the actual face and follows a revised middle segment', () => {
  const view = draw([square, middle, tapped], false)
  expect(view.main.every(item => item.layer === 'HIDDEN')).toBe(true)
  expect(view.main.find(item => item.id === 'drill')).toMatchObject({
    type: 'polyline', closed: false, points: [[180, 3.4], [164, 3.4], [164, -3.4], [180, -3.4]],
  })
  expect(view.main.find(item => item.id === 'root-top')).toMatchObject({ start: [180, 4], end: [168, 4] })
  expect(view.main.find(item => item.id === 'limit-bottom')).toMatchObject({ start: [168, -4], end: [168, -3.4] })
  const points = verifySection(view, { diameter: 8, length: 12, drillDiameter: 6.8, drillDepth: 16 })
  expect(cutAt(points, 110)).toEqual([38, 46.6, 53.4, 62])
  expect(cutAt(points, 98)).toEqual([38, 46.6, 53.4, 62])
  expect(cutAt(points, 96)).toEqual([38, 62])
  expect(view.detail.find(item => item.id === 'root-top-cut')).toMatchObject({
    layer: 'THREAD', start: [113, 54], end: [101, 54],
  })
  expect(view.detail.find(item => item.id === 'limit-top-cut')).toMatchObject({
    layer: 'SECTION', start: [101, 54], end: [101, 53.4],
  })
  expect(view.notes).toEqual(['底孔平底，钻尖深 0 mm。'])
  const revised = draw([square, { ...middle, diameter: 42, length: 100 }, tapped], false)
  expect(revised.main.find(item => item.id === 'drill')).toMatchObject({
    points: [[190, 3.4], [174, 3.4], [174, -3.4], [190, -3.4]],
  })
  expect(revised.main.find(item => item.id === 'root-top')).toMatchObject({ start: [190, 4], end: [178, 4] })
  expect(revised.detail).toEqual(view.detail)
  expect(revised.dimensions).toEqual(view.dimensions)
})

it.each([true, false])('separates cylindrical, threaded and pointed depths on either face (left=%s)', (left) => {
  const pointed = { ...tapped, thread: { ...internal, tipDepth: 2 } }
  const view = draw([pointed, middle, pointed], left)
  const face = left ? 0 : 170
  const sign = left ? 1 : -1
  const heel = face + sign * 16
  expect(view.main.find(item => item.id === 'drill')).toMatchObject({
    layer: 'HIDDEN', closed: false,
    points: [[face, 3.4], [heel, 3.4], [face + sign * 18, 0], [heel, -3.4], [face, -3.4]],
  })
  const points = verifySection(view, { diameter: 8, length: 12, drillDiameter: 6.8, drillDepth: 16, tipDepth: 2 })
  const localFace = 100 - sign * 14
  expect(cutAt(points, localFace + sign * 15)).toEqual([38, 46.6, 53.4, 62])
  expect(cutAt(points, localFace + sign * 17)).toEqual([38, 48.3, 51.7, 62])
  expect(cutAt(points, localFace + sign * 19)).toEqual([38, 62])
  expect(view.dimensions.find(item => item.parameter === 'length')).toMatchObject({
    start: [localFace, 54], end: [localFace + sign * 12, 54], base: [localFace + sign * 6, 72],
  })
  expect(view.dimensions.find(item => item.parameter === 'drillDepth')).toMatchObject({
    start: [localFace, 46.6], end: [localFace + sign * 16, 46.6], base: [localFace + sign * 8, 28],
  })
  expect(view.dimensions.find(item => item.parameter === 'tipDepth')).toMatchObject({
    start: [localFace + sign * 16, 46.6], end: [localFace + sign * 18, 50], base: [localFace + sign * 17, 18],
  })
  expect(view.notes).toEqual(['底孔深度按完整圆柱段标注，钻尖深度另计。'])
})

it.each([true, false])('keeps the outside profile solid with two thin external roots (left=%s)', (left) => {
  const terminal = { ...tapped, thread: external }
  const view = draw([terminal, middle, terminal], left)
  const face = left ? 0 : 170
  const sign = left ? 1 : -1
  const limit = face + sign * 16
  expect(view.main).toHaveLength(3)
  expect(view.main.filter(item => item.layer === 'THREAD')).toMatchObject([
    { start: [face, 10.75], end: [limit, 10.75] },
    { start: [face, -10.75], end: [limit, -10.75] },
  ])
  expect(view.main.find(item => item.layer === 'OUTLINE')).toMatchObject({
    start: [limit, -12], end: [limit, 12],
  })
  const points = verifySection(view, { diameter: 24, length: 16, rootDiameter: 21.5 })
  expect(cutAt(points, 100)).toEqual([38, 62])
  const localFace = 100 - sign * 13
  const localLimit = localFace + sign * 16
  expect(view.detail.filter(item => item.layer === 'THREAD')).toMatchObject([
    { start: [localFace, 60.75], end: [localLimit, 60.75] },
    { start: [localFace, 39.25], end: [localLimit, 39.25] },
  ])
  expect(view.dimensions.find(item => item.parameter === 'rootDiameter')).toMatchObject({
    start: [localLimit, 39.25], end: [localLimit, 60.75],
  })
  expect(view.notes).toEqual([])
})

it('keeps a closed material bridge even with just one micrometre left behind the tip', () => {
  const terminal = { ...tapped, length: 18.002, thread: { ...internal, tipDepth: 2.001 } }
  const view = draw([terminal, middle], true)
  const points = verifySection(view, { diameter: 8, length: 12, drillDiameter: 6.8, drillDepth: 16, tipDepth: 2.001 })
  const face = 100 - terminal.length / 2
  expect(cutAt(points, face + 18.0011)).toEqual([38, 62])
  expect(Math.max(...points.map(point => point[0]))).toBeCloseTo(face + terminal.length, 8)
})

it('leaves a plain shaft end without extra geometry, annotations or a replacement profile', () => {
  expect(draw([{ diameter: 30, length: 50 }, middle], true)).toEqual({
    main: [], detail: [], dimensions: [], notes: [],
  })
})
