import { expect, it } from 'vitest'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { entityBounds } from '../src/cad-sheet-bounds.ts'

const angle = {
  type: 'angular_dimension', id: 'cone-angle', layer: 'DIMENSIONS',
  center: [0, 0], start: [4, -4], end: [4, 4], base: [10, 0], expected: 90, height: 2,
}

function parse(changes: object, bounds?: number[]) {
  return parseLocalDrawing(JSON.stringify({
    version: 1, units: 'mm', entities: [{ ...angle, ...changes }], ...(bounds && { sheet: { bounds } }),
  }))
}

it('accepts a counterclockwise opening across zero and bounds the arc even with an off-center base', () => {
  const arc = { base: [8, 6] }
  const drawing = parse(arc, [3, -8, 10, 8])
  const box = entityBounds(drawing.entities[0])
  expect(box?.[0]).toBe(4)
  expect(box?.[2]).toBe(10)
  expect(box?.[3]).toBeCloseTo(5 * Math.sqrt(2))
  expect(() => parse(arc, [3, -8, 9, 8])).toThrow('超出图框')
})

it('rejects a ninth decimal before submitting an angle to the native renderer', () => {
  expect(() => parse({ expected: 90.0000000001 })).toThrow('8 位小数')
})

it.each([
  { start: [0, 0] }, { end: [0, 0] }, { base: [0, 0] },
  { base: [-10, 0] }, { base: [5, 5] }, { expected: Math.PI / 2 },
  { start: [4, 4], end: [4, -4] }, { expected: 180 }, { expected: 0 }, { height: 0 },
])('rejects inconsistent definition points, sector or text size %j', (changes) => {
  expect(() => parse(changes)).toThrow()
})
