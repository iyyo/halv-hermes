/** B106 material continuity and dimensions at the two machining faces. */
import { expect, it } from 'vitest'
import type { FlangeRecipe } from '../src/cad-flange.ts'
import { flangeSection, flangeSectionEntities } from '../src/cad-flange-section.ts'
import { simpleHatchBoundary } from '../src/cad-hatch-boundary.ts'

const bored = {
  units: 'mm', outerDiameter: 200, boreDiameter: 60, pitchDiameter: 150, holeDiameter: 18,
  holeCount: 6, direction: 'clockwise', startAngleDegrees: -37, thickness: 24,
} as const
const blind = { ...bored, kind: 'blind', boreDiameter: 0 } as const
const first = 'hole-0-of-1'
const opposite = 'hole-1-of-2'

function project(recipe: FlangeRecipe) {
  const section = flangeSection(recipe)
  if (!section) throw new Error('Missing A-A section')
  const entities = flangeSectionEntities(recipe, section)
  const dimensions = entities.filter(item => item.type === 'linear_dimension')
  function dimension(id: string) {
    const item = dimensions.find(entry => entry.id === id + '-dimension')
    if (!item) throw new Error('Missing dimension ' + id)
    return item
  }
  for (const region of section.regions) {
    expect(simpleHatchBoundary(region.points)).toBe(true)
    expect(entities.find(item => item.id === region.id)).toMatchObject({
      type: 'polyline', closed: true, layer: 'SECTION', points: region.points,
    })
    expect(entities.find(item => item.id === region.hatchId)).toMatchObject({
      type: 'hatch', layer: 'HATCH', points: region.points,
    })
  }
  return { ...section, entities, dimensions, dimension }
}

// Each material loop contributes either one solid interval or none at these non-vertex heights.
function spans({ regions }: ReturnType<typeof project>, y: number) {
  return regions.flatMap(({ points }) => {
    const crossings: number[] = []
    let prior = points.at(-1)
    for (const point of points) {
      if (prior && (prior[1] < y) !== (point[1] < y)) {
        expect(prior[0]).toBe(point[0])
        crossings.push(point[0])
      }
      prior = point
    }
    if (!crossings.length) return []
    expect(crossings).toHaveLength(2)
    return [[Math.min(...crossings), Math.max(...crossings)] as const]
  }).sort(([a], [b]) => a - b)
}

it('retains implicit bored sections and the thickness gate for blind end views', () => {
  expect(flangeSection({ ...blind, thickness: undefined })).toBeUndefined()
  expect(flangeSection({ ...bored, kind: 'bored' })).toEqual(flangeSection(bored))
  const section = project(bored)
  expect(section.minY).toBe(section.frontY)
  expect(section.maxY).toBe(section.backY)
  expect(section.dimension('bore').expected).toBe(60)
  expect(section.regions.some(region => region.raisedFace)).toBe(false)
})

it.each([1, 5, 6, 8])('keeps one continuous blind web for %i holes', (holeCount) => {
  const section = project({ ...blind, holeCount })
  const even = holeCount % 2 === 0
  expect(section.regions).toHaveLength(even ? 3 : 2)
  const web = section.regions.find(region => region.id === 'section-center')
  expect(web).toMatchObject({ hatchId: 'hatch-center', holeId: first, boundary: even ? 'neither' : 'outer' })
  expect(web?.holeIds).toEqual(even ? [first, opposite] : undefined)
  expect(web?.points.every(([x]) => x !== 0)).toBe(true)
  expect(section.dimensions.map(item => item.id)).toEqual([
    'outer-dimension', 'pitch-dimension', 'hole-dimension', 'thickness-dimension',
  ])
  expect(spans(section, section.frontY + 12)).toEqual(even
    ? [[-100, -84], [-66, 66], [84, 100]] : [[-100, 66], [84, 100]])
})

it.each(['front', 'back'] as const)('traces both RF lips and dimensions from the %s base face', (face) => {
  const raisedFace = { diameter: 112, height: 2.5, face }
  const sign = face === 'front' ? -1 : 1
  for (const base of [bored, blind]) {
    const section = project({ ...base, raisedFace })
    const { frontY, backY, minY, maxY, regions, dimension } = section
    const baseY = face === 'front' ? frontY : backY
    const surface = baseY + sign * raisedFace.height
    expect(minY).toBe(face === 'front' ? surface : frontY)
    expect(maxY).toBe(face === 'back' ? surface : backY)
    expect(backY - frontY).toBe(24)
    expect(regions).toHaveLength(base === blind ? 3 : 4)
    expect(regions.filter(region => region.raisedFace).map(region => region.id)).toEqual(base === blind
      ? ['section-center'] : ['section-left-inner', 'section-right-inner'])
    expect(spans(section, baseY + sign)).toEqual(base === blind ? [[-56, 56]] : [[-56, -30], [30, 56]])
    expect(dimension('thickness')).toMatchObject({ start: [-100, frontY], end: [-100, backY], expected: 24 })
    expect(dimension('raised-face-height')).toMatchObject({
      start: [-56, baseY], end: [-56, surface], angle: 90, expected: 2.5,
    })
    expect(dimension('raised-face-diameter')).toMatchObject({
      start: [-56, surface], end: [56, surface], angle: 0, expected: 112,
    })
    expect(dimension('raised-face-height').base[0]).toBeGreaterThan(dimension('thickness').base[0])
    expect((dimension('raised-face-diameter').base[1] - surface) * sign).toBeGreaterThan(0)
    if (base === bored) expect(dimension('bore').start[1]).toBe(face === 'front' ? backY : frontY)
  }
})

it.each([
  { face: 'front', recess: 'front', holeCount: 6 },
  { face: 'front', recess: 'back', holeCount: 5 },
  { face: 'back', recess: 'back', holeCount: 5 },
  { face: 'back', recess: 'front', holeCount: 6 },
] as const)('combines $face RF and $recess steps for $holeCount holes', ({ face, recess, holeCount }) => {
  // The RF may extend over the radial footprint of a recess on the opposite side.
  const radius = face === recess ? 56 : 64
  const raisedFace = { diameter: 2 * radius, height: 12, face }
  const counterbore = { diameter: 28, depth: 6, face: recess }
  const even = holeCount % 2 === 0
  for (const base of [bored, blind]) {
    const section = project({ ...base, holeCount, raisedFace, counterbore })
    const { frontY, backY, minY, maxY, entities, dimension } = section
    const raisedY = face === 'front' ? minY : maxY
    const recessY = recess === 'front' ? frontY : backY
    const inward = recess === 'front' ? 1 : -1
    expect(section.shoulderY).toBe(recessY + inward * 6)
    expect(spans(section, raisedY + (face === 'front' ? 1 : -1))).toEqual(base === blind
      ? [[-radius, radius]] : [[-radius, -30], [30, radius]])
    for (const depth of [3, 10]) {
      const inner = depth < 6 ? 61 : 66
      const outer = depth < 6 ? 89 : 84
      const left = even ? -inner : -100
      expect(spans(section, recessY + inward * depth)).toEqual([
        ...(even ? [[-100, -outer]] : []),
        ...(base === blind ? [[left, inner]] : [[left, -30], [30, inner]]),
        [outer, 100],
      ])
    }
    expect(dimension('counterbore-depth')).toMatchObject({ start: [89, recessY], end: [89, section.shoulderY], expected: 6 })
    const rows = section.dimensions.filter(item => item.angle === 0 && item.base[1] < 0).map(item => item.base[1])
    expect(new Set(rows).size).toBe(rows.length)
    const title = entities.find(entity => entity.id === 'section-title')
    if (title?.type !== 'text') throw new Error('Missing A-A label')
    expect(title.insert[1]).toBeGreaterThan(Math.max(...rows))
    expect(title.insert[1] + title.height).toBeLessThan(-127)
    if (base === blind && even) {
      expect(entities.find(item => item.id === 'hatch-center')?.source).toMatchObject({
        holeId: first, holeIds: [first, opposite], raisedFace: true,
      })
    }
  }
})
