import { expect, it } from 'vitest'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { stemInspection, stemManifest, stemRecipe } from '../src/cad-stem-manifest.ts'
import { resolvePart } from '../src/cad-part-version.ts'
import { surfaceGeometry } from '../src/cad-surface-geometry.ts'

const target = { id: 'shaft', type: 'polyline', points: [[10, 10], [50, 10], [50, 30], [10, 30]], closed: true }
const spec = { parameter: 'Ra', unit: 'μm', value: 1.6 }
const symbol = {
  id: 'finish', type: 'surface_finish', targetId: target.id, edgeIndex: 2, point: [32, 30],
  base: [40, 40], height: 2.5, ...spec,
}
const frame = {
  id: 'flat', type: 'feature_control_frame', insert: [70, 57], height: 6,
  cells: [{ symbol: 'flatness', width: 6 }, { value: '0.02', width: 16 }],
}
const leader = { type: 'leader', id: 'arrow', targetId: target.id, edgeIndex: 2, point: [15, 30],
  base: [25, 60], height: 2.5, annotationId: frame.id }

function parse(item: object, contour: object = target, width = 100) {
  return parseLocalDrawing(JSON.stringify({
    version: 1, units: 'mm', sheet: { bounds: [0, 0, width, 80] }, entities: [item, contour, frame],
  }))
}

it('links an editable frame and a surface requirement to an actual contour edge', () => {
  expect(parse(symbol).entities[0]).toMatchObject({ ...symbol, layer: 'DIMENSIONS', removal: 'unspecified' })
  expect(parse(leader).entities[0]).toMatchObject({ ...leader, layer: 'DIMENSIONS' })
  expect(parse({ ...symbol, point: [10, 19], edgeIndex: 3 }).entities).toHaveLength(3)
  const end = { id: target.id, type: 'arc', center: [32, 25], radius: 5, start_angle: 270, end_angle: 90 }
  expect(parse({ ...symbol, edgeIndex: undefined }, end).entities).toHaveLength(3)
  expect(() => parse({ ...symbol, edgeIndex: undefined }, { ...end, end_angle: 45 })).toThrow('圆弧')
})

it.each([
  { edgeIndex: 0 }, { edgeIndex: undefined }, { edgeIndex: 4 }, { point: [55, 30] }, { point: [20, 25] },
  { targetId: 'missing' }, { targetId: 'finish' }, { base: [32, 30] }, { base: [40, 30] },
  { parameter: 'Rp' }, { removal: 'auto' }, { value: 0 }, { value: 0.1234567 }, { unit: 'mm' }, { value: 1, text: 'Ra 8' },
])('rejects ambiguous roughness placement or specification %#', (fields) => {
  expect(() => parse({ ...symbol, ...fields })).toThrow()
})

it('protects the whole symbol and the frame attachment inside the sheet', () => {
  expect(() => parse({ ...symbol, base: [88, 52] })).toThrow('图框')
  expect(() => parse({ ...leader, base: [25, 61] })).toThrow('中点')
  expect(() => parse({ ...leader, annotationId: 'shaft' })).toThrow('公差框')
  expect(() => parse({ ...leader, point: [16, 10] })).toThrow('轮廓')
})

const drawingId = '6de31263-2a85-4d41-affc-2618259e944d'
const revision = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
const segments = [
  { length: 50, diameter: 30, square: { side: 14, length: 18, angleDegrees: 0 }, roughness: spec },
  { length: 90, diameter: 40, id: 'guide', designation: 'k6', roughness: { ...spec, removal: 'required' },
    slot: { width: 8, totalLength: 36, depth: 4, offset: 20, face: 'front' } },
  { length: 40, diameter: 24, roughness: { ...spec, parameter: 'Rz', value: 6.3, removal: 'prohibited' },
    thread: { kind: 'external', diameter: 24, rootDiameter: 21, pitch: 2, hand: 'left', grade: '6g', length: 16 } },
]
const recipe = stemRecipe.parse({ units: 'mm', segments })

it('keeps arrowheads on round stock after the square, slot and thread have been projected', () => {
  const drawing = parseLocalDrawing(JSON.stringify(stemManifest(recipe, drawingId)))
  const finishes = drawing.entities.filter(item => item.type === 'surface_finish')
  expect(finishes.map(item => item.edgeIndex)).toEqual([2, 4, 6])
  expect(finishes[0]!.point[0]).toBeGreaterThan(18)
  expect(finishes[2]!.point[0]).toBeLessThan(164)
  expect(finishes.map(item => surfaceGeometry(item).text)).toEqual(['Ra 1.6', 'Ra 1.6', 'Rz 6.3'])
  const inspection = stemInspection(recipe, drawingId)
  const items = inspection.characteristics.filter(item => item.parameter === 'roughness')
  expect(items).toHaveLength(3)
  expect(items[1]).toMatchObject({
    dimensionId: 'segment-guide-roughness', unit: 'μm', nominal: 1.6, reference: false,
    positions: [{ instanceId: 'segment-guide' }], source: { path: 'stem.segments[1].roughness.value' },
  })
  expect(items[1]?.statement).toContain('要求去除材料')
  expect(items[2]?.statement).toContain('禁止去除材料')
})

it('keeps long labels clear of a taller leader beyond the neighbouring surface', () => {
  const parts = [5, 35, 5, 5].map((length, index) => ({
    length, diameter: 20 + index, roughness: { ...spec, value: index === 0 ? 999999.999999 : 1 },
  }))
  const drawing = parseLocalDrawing(JSON.stringify(stemManifest(stemRecipe.parse({ units: 'mm', segments: parts }), drawingId)))
  const levels = drawing.entities.filter(item => item.type === 'surface_finish').map(item => item.base[1])
  expect(levels[0]).toBeGreaterThan(levels[2]!)
  expect(levels[2]).toBeGreaterThan(levels[1]!)
})

it('retains unspecified surfaces and drops only explicit removals when redrawing the shaft', async () => {
  const edited = recipe.segments.map(({ roughness: _roughness, ...rest }, index) => index === 0
    ? { ...rest, roughness: null } : { ...rest, diameter: index === 1 ? 42 : rest.diameter })
  const parts = await resolvePart({ stem: { units: 'mm', parentId: drawingId, segments: edited } },
    'session', revision, async () => ({ stem: { drawingId, recipe } }))
  const updated = parts.stem!.recipe
  expect(updated.segments[0]?.roughness).toBeUndefined()
  expect(updated.segments[1]?.roughness).toEqual(recipe.segments[1]?.roughness)
  const drawing = parseLocalDrawing(JSON.stringify(stemManifest(updated, drawingId)))
  const labels = drawing.entities.filter(item => item.type === 'surface_finish')
  expect(labels).toHaveLength(2)
  expect(labels[0]!.point[1]).toBe(21)
  expect(recipe.segments[0]?.roughness?.value).toBe(1.6)
})
