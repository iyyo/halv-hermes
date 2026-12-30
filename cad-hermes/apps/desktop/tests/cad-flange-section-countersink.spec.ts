import { expect, it } from 'vitest'
import type { FlangeRecipe } from '../src/cad-flange.ts'
import { flangeSection, flangeSectionEntities } from '../src/cad-flange-section.ts'
import { simpleHatchBoundary } from '../src/cad-hatch-boundary.ts'

const base: FlangeRecipe = {
  units: 'mm', outerDiameter: 200, boreDiameter: 60, thickness: 24, pitchDiameter: 150,
  holeCount: 4, holeDiameter: 8, startAngleDegrees: -37, direction: 'counterclockwise',
}

function project(recipe: FlangeRecipe) {
  const section = flangeSection(recipe)
  if (!section) throw new Error('Missing A-A section')
  const entities = flangeSectionEntities(recipe, section)
  const dimensions = entities.filter(item => item.type === 'linear_dimension')
  return { ...section, entities, dimensions }
}

// Interpolate the two boundaries of each material island, including its implicit closing edge.
function spans(section: ReturnType<typeof project>, y: number) {
  const result = []
  for (const item of section.entities) {
    if (item.type !== 'hatch') continue
    const xs = []
    let start = item.points.at(-1)
    for (const end of item.points) {
      if (start && (start[1] < y) !== (end[1] < y)) {
        const fraction = (y - start[1]) / (end[1] - start[1])
        xs.push(start[0] + fraction * (end[0] - start[0]))
      }
      start = end
    }
    if (!xs.length) continue
    expect(xs).toHaveLength(2)
    result.push([Math.min(...xs), Math.max(...xs)] as const)
  }
  return result.sort(([a], [b]) => a - b)
}

it.each([
  { face: 'front', rf: 'front', holeCount: 4 },
  { face: 'back', rf: 'front', holeCount: 4 },
  { face: 'front', rf: 'back', holeCount: 5 },
  { face: 'back', rf: 'back', holeCount: 5 },
] as const)('cuts a $face cone with $rf RF and $holeCount holes', ({ face, rf, holeCount }) => {
  const countersink = { diameter: 20, angleDegrees: 60, face }
  const radius = face === rf ? 60 : 70
  const raisedFace = { face: rf, diameter: radius * 2, height: 12 }
  const depth = 6 * Math.sqrt(3)
  const even = holeCount % 2 === 0
  for (const kind of ['blind', 'bored'] as const) {
    const blind = kind === 'blind'
    const section = project({ ...base, kind, boreDiameter: blind ? 0 : 60, holeCount, countersink, raisedFace })
    const faceY = face === 'front' ? section.frontY : section.backY
    const inward = face === 'front' ? 1 : -1
    expect(section.shoulderY).toBeCloseTo(faceY + inward * depth, 10)
    for (const { id, hatchId, points } of section.regions) {
      expect(simpleHatchBoundary(points)).toBe(true)
      expect(section.entities.find(item => item.id === id)).toMatchObject({ type: 'polyline', closed: true, points })
      expect(section.entities.find(item => item.id === hatchId)).toMatchObject({ type: 'hatch', points })
    }
    const raisedY = rf === 'front' ? section.frontY - 6 : section.backY + 6
    expect(spans(section, raisedY)).toEqual(blind ? [[-radius, radius]] : [[-radius, -30], [30, radius]])
    for (const [offset, inner, outer] of [[depth / 2, 68, 82], [16, 71, 79]] as const) {
      const left = even ? -inner : -100
      const expected = [
        ...(even ? [[-100, -outer]] : []),
        ...(blind ? [[left, inner]] : [[left, -30], [30, inner]]),
        [outer, 100],
      ]
      const actual = spans(section, faceY + inward * offset)
      expect(actual).toHaveLength(expected.length)
      for (const [i, pair] of expected.entries()) {
        expect(actual[i]?.[0]).toBeCloseTo(pair[0]!, 10)
        expect(actual[i]?.[1]).toBeCloseTo(pair[1]!, 10)
      }
    }
    const rows = section.dimensions.filter(item => item.angle === 0 && item.base[1] < 0).map(item => item.base[1])
    expect(new Set(rows).size).toBe(rows.length)
    const note = section.entities.find(item => item.id === 'countersink-note')
    if (note?.type !== 'text') throw new Error('Missing countersink angle')
    expect(note.insert[1] + note.height * 3).toBeLessThan(Math.min(...rows))
    const angular = section.entities.find(item => item.type === 'angular_dimension')
    const axis = even ? -75 : 75
    expect(angular).toMatchObject({
      expected: 60, start: [axis - inward * 10, faceY], end: [axis + inward * 10, faceY],
    })
    expect(angular?.center[1]).toBeCloseTo(faceY + inward * 10 * Math.sqrt(3), 10)
    expect(angular?.base[0]).toBe(axis)
  }
})

it.each(['front', 'back'] as const)('clears the $face hole axis and diameter text on an odd pattern', (face) => {
  for (const angleDegrees of [30, 82.5, 165]) {
    const countersink = { diameter: 25.6, angleDegrees, face }
    const section = project({ ...base, holeDiameter: 16, holeCount: 5, countersink })
    const angle = section.entities.find(item => item.type === 'angular_dimension')
    const diameter = section.dimensions.find(item => item.id === 'countersink-diameter-dimension')
    if (!angle || !diameter) throw new Error('Missing angle or diameter')
    const sign = face === 'front' ? -1 : 1
    expect(sign * (angle.base[1] - angle.start[1])).toBeGreaterThanOrEqual(3.5 * angle.height - 1e-9)
    expect(sign * (diameter.base[1] - angle.base[1])).toBeGreaterThanOrEqual(3.5 * angle.height - 1e-9)
  }
})

it.each(['front', 'back'] as const)('dimensions the $face mouth and calls out the full angle without derived depth', (face) => {
  const countersink = { diameter: 12.8, angleDegrees: 90, face, original: '原始注法' }
  const { frontY, backY, entities, dimensions } = project({ ...base, countersink })
  const faceY = face === 'front' ? frontY : backY
  const throughY = face === 'front' ? backY : frontY
  const side = face === 'front' ? '正面' : '背面'
  expect(dimensions.find(item => item.id === 'hole-dimension')).toMatchObject({
    start: [71, throughY], end: [79, throughY], expected: 8,
  })
  expect(dimensions.find(item => item.id === 'countersink-diameter-dimension')).toMatchObject({
    layer: 'DIMENSIONS', start: [68.6, faceY], end: [81.4, faceY], angle: 0, expected: 12.8,
  })
  expect(dimensions.map(item => item.expected)).toEqual([200, 60, 150, 8, 24, 12.8])
  expect(entities.filter(item => item.id === 'countersink-note')).toMatchObject([
    { type: 'text', layer: 'NOTES', text: `4×${side}锥形沉孔 Ø12.8×90°` },
  ])
  expect(entities.filter(item => item.id === 'countersink-angle-dimension')).toMatchObject([
    { type: 'angular_dimension', layer: 'DIMENSIONS', expected: 90 },
  ])
})
