import { expect, it } from 'vitest'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { stemManifest, stemRecipe } from '../src/cad-stem-manifest.ts'

const circle = { id: 'end', type: 'circle', radius: 5, center: [10, 10] }
const arc = { ...circle, type: 'arc', start_angle: 270, end_angle: 90 }
const item = {
  type: 'radius_dimension', id: 'end-radius', targetId: 'end', center: [10, 10],
  point: [13, 6], base: [16, 2], height: 2.5, expected: 5,
}

function parse(change: object = {}, target: object = arc) {
  return parseLocalDrawing(JSON.stringify({
    version: 1, units: 'mm', sheet: { bounds: [0, 0, 25, 25] }, entities: [{ ...item, ...change }, target],
  }))
}

it('binds both circles and arcs independently of entity order, including the end points', () => {
  expect(parse().entities[0]).toMatchObject({ ...item, layer: 'DIMENSIONS', reference: false })
  expect(parse({ point: [5, 10], base: [0, 10], reference: true }, circle).entities[0]).toMatchObject({ reference: true })
  for (const y of [-1, 1]) {
    expect(parse({ point: [10, 10 + y * 5], base: [10, 10 + y * 8] }).entities).toHaveLength(2)
  }
})

it.each([
  { targetId: 'missing' }, { id: '' }, { targetId: ' ' }, { id: 'end' }, { reference: 'false' }, { layer: 'OUTLINE' },
  { point: [10, 10] }, { point: [10, 4] }, { point: [7, 6], base: [4, 2] },
  { center: [12, 10] }, { expected: 5.000000001 }, { expected: 5.01 }, { height: 0 },
  { base: [13, 6] }, { base: [7, 14] }, { base: [13, 4] }, { base: [19, -2] }, { text: 'R9' },
])('rejects detached or invalid radius dimensions %#', (change) => {
  expect(() => parse(change)).toThrow()
})

it('requires an actual arc or circle of the right radius', () => {
  expect(() => parse({}, { ...arc, end_angle: 270 })).toThrow('圆弧')
  expect(() => parse({}, { ...circle, radius: 5.01 })).toThrow('半径')
  expect(() => parse({}, { id: 'end', type: 'line', start: [10, 10], end: [13, 6] })).toThrow('关联')
})

it('retains the fourth decimal of half-width and distinguishes multiple slots', () => {
  const slot = { width: 9.001, totalLength: 36, depth: 4, offset: 20, face: 'front' }
  const recipe = stemRecipe.parse({ units: 'mm', segments: [
    { length: 90, diameter: 40, slot }, { length: 95, diameter: 36, slot },
  ] })
  const drawing = parseLocalDrawing(JSON.stringify(stemManifest(recipe, 'stem')))
  const radii = drawing.entities.filter(entity => entity.type === 'radius_dimension')
  expect(radii).toMatchObject([1, 2].map(index => ({
    id: `stem-detail-${index}-slot-radius-dimension`, targetId: `stem-detail-${index}-slot-right-arc-plan`,
    expected: 4.5005, reference: true, source: `stem.segments[${index - 1}].slot.width`,
  })))
})
