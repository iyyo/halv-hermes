import { expect, it } from 'vitest'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'

const plate = { id: 'plate', type: 'polyline', points: [[20, 20], [90, 20], [90, 80], [20, 80]], closed: true }
const lower = {
  id: 'datum-a', type: 'datum_feature', targetId: 'plate', datum: 'A',
  point: [40, 20], edgeIndex: 0, base: [40, 10], height: 2.5,
}
const left = { ...lower, id: 'datum-b', datum: 'BB', point: [20, 60], edgeIndex: 3, base: [10, 60] }
function frame(...labels: string[]) {
  return {
    type: 'feature_control_frame', height: 6, insert: [40, 90],
    cells: [{ symbol: 'position', width: 6 }, { value: 'Ø0.1', width: 16 }, ...labels.map(datum => ({ datum, width: 8 }))],
  }
}
function parse(...entities: object[]) {
  return parseLocalDrawing(JSON.stringify({ version: 1, units: 'mm', sheet: { bounds: [0, 0, 100, 100] }, entities }))
}

it('preserves the specified datum order and accepts old frames without datum geometry', () => {
  const position = frame('BB', 'A')
  expect(parse(plate, position, lower, left).entities).toMatchObject([
    plate, position, { ...lower, layer: 'DIMENSIONS' }, { ...left, layer: 'DIMENSIONS' },
  ])
  expect(parse(plate, position).entities[1]).toMatchObject(position)
  const edge = { type: 'line', id: 'plate', start: [90, 20], end: [20, 20] }
  expect(parse(edge, { ...lower, edgeIndex: undefined, point: [21.5, 20], base: [21.5, 27.5] }).entities).toHaveLength(2)
})

it('requires a single matching symbol per reference when explicit datums are present', () => {
  expect(() => parse(plate, lower, frame('A', 'BB'))).toThrow('基准标识 BB')
  expect(() => parse(plate, lower, frame('A', 'A'))).toThrow('基准不能重复')
  expect(() => parse(plate, lower, { ...left, datum: 'A' })).toThrow('基准标识不能重复')
})

it.each([
  { datum: 'a' }, { datum: 'ABC' }, { datum: 'A ' }, { layer: 'OUTLINE' }, { targetId: 'missing' },
  { edgeIndex: 2 }, { edgeIndex: undefined }, { point: [40, 21] }, { base: [40, 13] }, { base: [41, 10] },
  { point: [21, 20], base: [21, 10] }, { point: [89, 20], base: [89, 10] },
])('rejects ambiguous datum geometry %#', (changes) => {
  expect(() => parse(plate, { ...lower, ...changes })).toThrow()
})

it('rejects oblique and curved edges and includes the full box in sheet checks', () => {
  const diagonal = { type: 'line', id: 'plate', start: [30, 10], end: [50, 30] }
  const circle = { type: 'circle', id: 'plate', center: [40, 40], radius: 20 }
  expect(() => parse(diagonal, { ...lower, edgeIndex: undefined })).toThrow('垂直')
  expect(() => parse(circle, { ...lower, edgeIndex: undefined })).toThrow('直线')
  expect(() => parse(plate, { ...left, base: [3, 60] })).toThrow('图框')
  expect(() => parse(plate, { ...lower, base: [40, 1] })).toThrow('图框')
})
