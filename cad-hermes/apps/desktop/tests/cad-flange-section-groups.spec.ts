import { expect, it } from 'vitest'
import type { FlangeHoleGroup, FlangeRecipe } from '../src/cad-flange.ts'
import { blindHoleCut } from '../src/cad-flange-blind-section.ts'
import { flangeSection, flangeSectionEntities } from '../src/cad-flange-section.ts'
import { simpleHatchBoundary } from '../src/cad-hatch-boundary.ts'

const base: FlangeRecipe = {
  units: 'mm', outerDiameter: 200, boreDiameter: 60, thickness: 20,
  holeCount: 4, holeDiameter: 12, pitchDiameter: 160, startAngleDegrees: 0, direction: 'counterclockwise',
}
const group: FlangeHoleGroup = {
  id: 'g2', holeCount: 6, holeDiameter: 8, pitchDiameter: 110, startAngleDegrees: 30, direction: 'clockwise',
}
const back = { face: 'back', depth: 8, tipDepth: 2 } as const

function project(additionalGroups: FlangeHoleGroup[], primary = base) {
  const recipe = { ...primary, additionalGroups }
  const section = flangeSection(recipe)
  if (!section) throw new Error('Expected section')
  const entities = flangeSectionEntities(recipe, section)
  expect(new Set(entities.map(item => item.id)).size).toBe(entities.length)
  for (const region of section.regions) {
    expect(simpleHatchBoundary(region.points)).toBe(true)
    for (const id of [region.id, region.hatchId]) {
      expect(entities.find(item => item.id === id)).toMatchObject({
        points: region.points, source: { holeId: region.holeId, ...(region.holeIds && { holeIds: region.holeIds }) },
      })
    }
  }
  return { ...section, entities }
}

it('leaves the primary section intact when the second pattern misses A-A or is tangent', () => {
  expect(project([{ ...group, blindHole: back }])).toEqual(project([]))
  const tangent = Math.asin(4 / 55) * 180 / Math.PI
  expect(project([{ ...group, startAngleDegrees: tangent }])).toEqual(project([]))
})

it('projects the actual clockwise instances and back drill without changing primary dimensions', () => {
  const primary = { ...base, startAngleDegrees: -30 }
  const section = project([{ ...group, blindHole: back }], primary)
  expect(section.axes.map(axis => axis.holeId)).toEqual([
    'hole-1-of-2', 'g2-hole-2-of-3', 'g2-hole-1-of-6', 'hole-0-of-1',
  ])
  expect(section.entities.find(item => item.id === 'g2-section-axis-hole-1-of-6')).toMatchObject({ start: [55, -225] })
  const right = section.regions.find(item => item.id === 'section-right-inner')
  expect(right?.holeIds).toEqual(['hole-0-of-1', 'g2-hole-1-of-6'])
  expect(right?.points).toEqual([[30, -220], [74, -220], [74, -200], [59, -200],
    [59, -208], [55, -210], [51, -208], [51, -200], [30, -200]])
  expect(section.shoulderY).toBeUndefined()
  expect(section.tipY).toBeUndefined()
  expect(section.entities.filter(item => item.type === 'linear_dimension').map(item => item.expected))
    .toEqual([200, 60, 160, 12, 20])
})

it('splits through holes and records only adjacent projections across a primary flat blind web', () => {
  const primary: FlangeRecipe = { ...base, blindHole: { face: 'front', depth: 6, tipDepth: 0 } }
  const inner = { ...group, startAngleDegrees: 0 }
  const outer = { ...inner, id: 'g7', pitchDiameter: 184 }
  const section = project([outer, inner], primary)
  expect(section.regions).toHaveLength(6)
  expect(section.regions.find(item => item.id === 'section-right-solid')).toMatchObject({
    boundary: 'neither', holeIds: ['hole-0-of-1', 'g2-hole-0-of-1', 'g7-hole-0-of-1'],
    points: [[59, -220], [74, -220], [74, -214], [86, -214], [86, -220], [88, -220], [88, -200], [59, -200]],
  })
  expect(section.regions.find(item => item.id === 'g2-section-hole-0-of-1')).toMatchObject({
    boundary: 'bore', holeId: 'g2-hole-0-of-1', points: [[30, -220], [51, -220], [51, -200], [30, -200]],
  })
  expect(project([inner, outer], primary)).toEqual(section)
})

it('uses chord width for eccentric through and flat holes', () => {
  const offset = { ...group, holeCount: 1, startAngleDegrees: Math.asin(3 / 55) * 180 / Math.PI }
  const x = Math.sqrt(55 ** 2 - 9)
  const half = Math.sqrt(7)
  const through = project([offset])
  expect(through.axes).toHaveLength(2)
  expect(through.regions.find(item => item.id === 'g2-section-hole-0-of-1')?.points[1]?.[0]).toBeCloseTo(x - half)
  const flat = project([{ ...offset, blindHole: { ...back, tipDepth: 0 } }])
  const bottom = flat.regions.flatMap(item => item.points).filter(point => point[1] === -208)
  expect(bottom.map(point => point[0])).toEqual([expect.closeTo(x + half), expect.closeTo(x - half)])
  expect(flat.regions.find(item => item.id === 'section-right-inner')?.points).toHaveLength(8)
})

function eccentricDrill(offset: number, face: 'front' | 'back', tipDepth = 2): FlangeHoleGroup {
  return {
    ...group, holeCount: 1, startAngleDegrees: Math.asin(offset / 55) * 180 / Math.PI,
    blindHole: { face, depth: 8, tipDepth },
  }
}

function rightWeb(section: ReturnType<typeof project>) {
  const region = section.regions.find(item => item.id === 'section-right-inner')
  if (!region) throw new Error('Missing right inner web')
  expect(region.holeIds).toContain('g2-hole-0-of-1')
  return region.points
}

it.each(['front', 'back'] as const)('retains every adaptive drill vertex on the %s face', (face) => {
  const section = project([eccentricDrill(1, face)])
  const sign = face === 'front' ? 1 : -1
  const entry = face === 'front' ? section.frontY : section.backY
  const shoulder = entry + sign * 8
  const center = Math.sqrt(55 ** 2 - 1)
  const width = Math.sqrt(15)
  // Independent dyadic breakpoints for r=4, offset=1, tipDepth=2 at 0.0025 mm midpoint tolerance.
  const ticks = [1, 2, 3, 4, 6, 8, 10, 12, 16, 20, 24, 32]
  const offsets = [...ticks.map(tick => -tick).reverse(), 0, ...ticks].map(tick => sign * width * tick / 32)
  const opening = rightWeb(section).filter(([x]) => Math.abs(x - center) < 4)
  expect(opening).toHaveLength(offsets.length + 2)
  expect(opening[0]).toEqual([expect.closeTo(center - sign * width, 10), entry])
  expect(opening.at(-1)).toEqual([expect.closeTo(center + sign * width, 10), entry])
  const curve = opening.slice(1, -1)
  for (const [index, u] of offsets.entries()) {
    const y = shoulder + sign * 2 * (1 - Math.hypot(u, 1) / 4)
    expect(curve[index]).toEqual([expect.closeTo(center + u, 10), expect.closeTo(y, 10)])
  }
  expect(curve.filter(([, y]) => y === shoulder)).toHaveLength(2)
  expect(section.axes.map(axis => axis.holeId)).toEqual(['hole-1-of-2', 'hole-0-of-1'])
})

it.each([0.001, 0.1, 1, 3])('bounds the actual peak interpolation error at offset %s mm', (offset) => {
  const section = project([eccentricDrill(offset, 'front')])
  const center = Math.sqrt(55 ** 2 - offset ** 2)
  const shoulder = section.frontY + 8
  const curve = rightWeb(section).filter(([x, y]) => Math.abs(x - center) < 4 && y >= shoulder)
  expect(curve.length).toBeGreaterThanOrEqual(3)
  const depth = (u: number) => 2 * (1 - Math.hypot(u, offset) / 4)
  for (const [index, [x, y]] of curve.entries()) {
    const next = curve[index + 1]
    if (!next) break
    const a = x - center
    const b = next[0] - center
    expect(b).toBeGreaterThan(a)
    const chord = (u: number) => y - shoulder + (next[1] - y) * (u - a) / (b - a)
    const mid = (a + b) / 2
    expect(depth(mid) - chord(mid)).toBeLessThanOrEqual(0.0025 + 1e-12)
    // Peak error occurs where the exact derivative equals the chord slope.
    const ratio = -2 * (next[1] - y) / (b - a)
    const peak = offset * ratio / Math.sqrt(1 - ratio ** 2)
    expect(peak).toBeGreaterThanOrEqual(a)
    expect(peak).toBeLessThanOrEqual(b)
    expect(Math.abs(depth(peak) - chord(peak))).toBeLessThanOrEqual(0.005)
  }
})

it('keeps a shallow near-tangent tip but omits tangent and exterior drills', () => {
  const offset = 4 - 1e-8
  const section = project([eccentricDrill(offset, 'back')])
  const center = Math.sqrt(55 ** 2 - offset ** 2)
  const width = Math.sqrt((4 - offset) * (4 + offset))
  const shoulder = section.backY - 8
  const opening = rightWeb(section).filter(([x]) => Math.abs(x - center) < 1)
  expect(opening).toEqual([
    [expect.closeTo(center + width, 9), section.backY],
    [expect.closeTo(center + width, 9), shoulder],
    [expect.closeTo(center, 10), expect.closeTo(shoulder - 2 * (1 - offset / 4), 10)],
    [expect.closeTo(center - width, 9), shoulder],
    [expect.closeTo(center - width, 9), section.backY],
  ])
  for (const distance of [4, 4 + 1e-8]) expect(project([eccentricDrill(distance, 'back')])).toEqual(project([]))
})

it('accepts 60 segments per side and refuses the 61st instead of coarsening the curve', () => {
  const primary = { ...base, thickness: 80 }
  // Four web corners, two mouth vertices, two sets of 60 segments sharing one centre.
  expect(rightWeb(project([eccentricDrill(1, 'front', 53)], primary))).toHaveLength(127)
  // Isolate the 61st segment from the independent 128-vertex check on the finished region.
  const drill = { ...back, face: 'front', tipDepth: 55 } as const
  expect(() => blindHoleCut(drill, 4, [{ x: 55 }], -280, -200, 1)).toThrow(/偏切|60/)
  expect(() => flangeSection({ ...primary, additionalGroups: [eccentricDrill(1, 'front', 55)] })).toThrow(/偏切|60/)
})

it('applies the 128-vertex limit to the whole web across independent drills', () => {
  const primary = { ...base, thickness: 80 }
  const centered = { ...group, id: 'g3', holeCount: 1, pitchDiameter: 80, startAngleDegrees: 0, blindHole: back }
  // 58 segments per side plus five vertices from the centred drill exactly fill the web.
  const web = rightWeb(project([eccentricDrill(1, 'front', 49), centered], primary))
  expect(web).toHaveLength(128)
  expect(web).toContainEqual([40, -210])
  const additionalGroups = [eccentricDrill(1, 'front', 52), centered]
  expect(() => flangeSection({ ...primary, additionalGroups })).toThrow(/128/)
})

it('keeps one continuous central web on a blind flange and preserves the primary steps', () => {
  const primary: FlangeRecipe = {
    ...base, kind: 'blind', boreDiameter: 0, counterbore: { face: 'front', diameter: 18, depth: 5 },
    raisedFace: { face: 'back', diameter: 70, height: 2 },
  }
  const section = project([{ ...group, startAngleDegrees: 0 }], primary)
  expect(section.regions).toHaveLength(5)
  const web = section.regions.find(item => item.raisedFace)
  expect(web).toMatchObject({ boundary: 'neither', holeIds: ['g2-hole-1-of-2', 'g2-hole-0-of-1'],
    points: [[-51, -220], [51, -220], [51, -200], [35, -200], [35, -198], [-35, -198], [-35, -200], [-51, -200]],
  })
  const right = section.regions.find(item => item.id === 'section-center')
  expect(right?.points).toEqual([[59, -220], [71, -220], [71, -215], [74, -215], [74, -200], [59, -200]])
  expect(right?.holeIds).toEqual(['hole-0-of-1', 'g2-hole-0-of-1'])
})

it('traces opposed blind drills separately even when their axes coincide', () => {
  const primary: FlangeRecipe = { ...base, blindHole: { face: 'front', depth: 5, tipDepth: 1 } }
  const section = project([{ ...group, startAngleDegrees: 0, pitchDiameter: 160, blindHole: back }], primary)
  const right = section.regions.find(item => item.id === 'section-right-solid')
  expect(right?.points).toContainEqual([80, -214])
  expect(right?.points).toContainEqual([80, -210])
  expect(section.tipY).toBe(-214)
  expect(section.shoulderY).toBe(-215)
})
