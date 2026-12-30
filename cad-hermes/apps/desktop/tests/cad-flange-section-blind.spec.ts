/** B102 stopped holes in A-A, independently of whether the flange has a centre bore. */
import { expect, it } from 'vitest'
import type { FlangeRecipe } from '../src/cad-flange.ts'
import { flangeSection, flangeSectionEntities } from '../src/cad-flange-section.ts'
import { simpleHatchBoundary } from '../src/cad-hatch-boundary.ts'

const example = {
  units: 'mm', outerDiameter: 100, boreDiameter: 40, pitchDiameter: 75, holeCount: 4,
  holeDiameter: 8, startAngleDegrees: 0, direction: 'counterclockwise', thickness: 16,
  blindHole: { face: 'front', depth: 8, tipDepth: 2 },
  raisedFace: { face: 'front', diameter: 50, height: 1 },
} as const
const first = 'hole-0-of-1'
const opposite = 'hole-1-of-2'

function project(recipe: FlangeRecipe) {
  const section = flangeSection(recipe)
  if (!section) throw new Error('Missing A-A section')
  const entities = flangeSectionEntities(recipe, section)
  const byId = new Map(entities.map(item => [item.id, item]))
  expect(byId.size).toBe(entities.length)
  for (const { id, hatchId, points, holeId } of section.regions) {
    expect(simpleHatchBoundary(points)).toBe(true)
    expect(byId.get(id)).toMatchObject({ type: 'polyline', closed: true, layer: 'SECTION', points, source: { holeId } })
    expect(byId.get(hatchId)).toMatchObject({ type: 'hatch', layer: 'HATCH', points, source: { holeId } })
  }
  for (const axis of section.axes) {
    expect(byId.get('section-axis-' + axis.holeId)).toMatchObject({ type: 'line', layer: 'CENTER',
      start: [axis.x, section.frontY - 2.5], end: [axis.x, section.backY + 2.5] })
  }
  return { ...section, byId }
}

// Cross each closed loop away from its vertices. A concave loop may contribute several solid spans.
function crossings(section: ReturnType<typeof project>, y: number) {
  const xs: number[] = []
  for (const { points } of section.regions) {
    let start = points.at(-1)
    for (const end of points) {
      if (start && (start[1] < y) !== (end[1] < y)) {
        xs.push(start[0] + (y - start[1]) * (end[0] - start[0]) / (end[1] - start[1]))
      }
      start = end
    }
  }
  return xs.sort((a, b) => a - b)
}

it('measures the front opening, cylinder and additional tip from the base with a front RF', () => {
  const section = project(example)
  const { byId } = section
  expect(section).toMatchObject({ frontY: -116, backY: -100, minY: -117, shoulderY: -108, tipY: -106 })
  expect(section.regions).toMatchObject([
    { holeId: opposite, raisedFace: true, boundary: 'both' }, { holeId: first, raisedFace: true, boundary: 'both' },
  ])
  expect(crossings(section, -116.5)).toEqual([-25, -20, 20, 25])
  expect(crossings(section, -112)).toEqual([-50, -41.5, -33.5, -20, 20, 33.5, 41.5, 50])
  expect(crossings(section, -107)).toEqual([-50, -39.5, -35.5, -20, 20, 35.5, 39.5, 50])
  expect(crossings(section, -105)).toEqual([-50, -20, 20, 50])
  expect(byId.get('hole-dimension')).toMatchObject({ type: 'linear_dimension', angle: 0, expected: 8,
    start: [33.5, -116], end: [41.5, -116], base: [37.5, -135] })
  expect(byId.get('blind-depth-dimension')).toMatchObject({ type: 'linear_dimension', angle: 90, expected: 8,
    start: [41.5, -116], end: [41.5, -108], base: [61, -116], source: 'flange.recipe.blindHole.depth' })
  expect(byId.get('blind-tip-depth-dimension')).toMatchObject({ type: 'linear_dimension', angle: 90, expected: 2,
    start: [41.5, -108], end: [37.5, -106], base: [72, -108], source: 'flange.recipe.blindHole.tipDepth' })
  expect(byId.get('blind-hole-note')).toMatchObject({ layer: 'NOTES', type: 'text', height: 2.5,
    text: '4×正面盲孔 Ø8 圆柱深8 另计钻尖深2', insert: [-30, -147] })
})

it('keeps the opposite side solid for an odd flat-bottom pattern under the far RF', () => {
  const section = project({ ...example, holeCount: 5, startAngleDegrees: -37, direction: 'clockwise',
    blindHole: { face: 'back', depth: 15.999, tipDepth: 0 }, raisedFace: { ...example.raisedFace, diameter: 90 } })
  const { byId, frontY, backY } = section
  expect(section.axes).toEqual([{ holeId: first, x: 37.5 }])
  expect(section.regions).toMatchObject([{ holeId: null }, { holeId: first }])
  expect(section.shoulderY).toBe(backY - 15.999)
  expect(section.tipY).toBe(section.shoulderY)
  expect(crossings(section, backY - 15.998)).toEqual([-50, -20, 20, 33.5, 41.5, 50])
  expect(crossings(section, frontY + 0.0005)).toEqual([-50, -20, 20, 50])
  expect(crossings(section, frontY - 0.5)).toEqual([-45, -20, 20, 45])
  expect(byId.get('hole-dimension')).toMatchObject({ start: [33.5, backY], end: [41.5, backY], base: [37.5, backY + 8.5] })
  expect(byId.get('blind-depth-dimension')).toMatchObject({
    start: [41.5, backY], end: [41.5, backY - 15.999], angle: 90, expected: 15.999,
  })
  expect(byId.has('blind-tip-depth-dimension')).toBe(false)
  expect(byId.get('blind-hole-note')).toMatchObject({ text: '5×背面盲孔 Ø8 圆柱深15.999 平底' })
})

it.each(['front', 'back'] as const)('keeps one web across a blind flange drilled from the %s', (face) => {
  for (const holeCount of [1, 4]) {
    const section = project({ ...example, holeCount, kind: 'blind', boreDiameter: 0,
      blindHole: { ...example.blindHole, face }, raisedFace: { ...example.raisedFace, face, height: 8 } })
    const { byId, frontY, backY } = section
    const start = face === 'front' ? frontY : backY
    const sign = face === 'front' ? 1 : -1
    const even = holeCount === 4
    expect(section.regions).toMatchObject([{ id: 'section-center', boundary: 'outer', raisedFace: true, holeId: first }])
    expect(section.regions[0]?.holeIds).toEqual(even ? [first, opposite] : undefined)
    if (even) expect(byId.get('hatch-center')?.source).toMatchObject({ holeIds: [first, opposite] })
    expect(byId.has('bore-dimension')).toBe(false)
    expect(crossings(section, start - sign * 4)).toEqual([-25, 25])
    expect(crossings(section, start + sign * 9)).toEqual(even
      ? [-50, -39.5, -35.5, 35.5, 39.5, 50] : [-50, 35.5, 39.5, 50])
    expect(crossings(section, start + sign * 11)).toEqual([-50, 50])
    expect(byId.get('blind-tip-depth-dimension')).toMatchObject({
      start: [41.5, start + sign * 8], end: [37.5, start + sign * 10], expected: 2, angle: 90,
    })
  }
})

it('removes the stopped-hole dimensions and restores a through cut after cancellation', () => {
  const section = project({ ...example, blindHole: undefined, raisedFace: undefined })
  expect(section.regions).toHaveLength(4)
  expect(crossings(section, section.backY - 1)).toEqual([-50, -41.5, -33.5, -20, 20, 33.5, 41.5, 50])
  expect([...section.byId.keys()].filter(id => id.startsWith('blind-'))).toEqual([])
})
