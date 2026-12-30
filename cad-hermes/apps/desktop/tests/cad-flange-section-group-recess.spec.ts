import { expect, it } from 'vitest'
import type { FlangeHoleGroup, FlangeRecipe } from '../src/cad-flange.ts'
import { flangeSection, flangeSectionEntities } from '../src/cad-flange-section.ts'
import { simpleHatchBoundary } from '../src/cad-hatch-boundary.ts'

const base: FlangeRecipe = {
  units: 'mm', outerDiameter: 200, boreDiameter: 60, thickness: 20,
  holeCount: 4, holeDiameter: 12, pitchDiameter: 160, startAngleDegrees: 0, direction: 'counterclockwise',
}
const pattern = {
  id: 'g2', holeCount: 6, holeDiameter: 8, pitchDiameter: 110, startAngleDegrees: 2, direction: 'clockwise',
} as const
const first = 'g2-hole-0-of-1'
const opposite = 'g2-hole-1-of-2'
const sampleOffset = 55 * Math.sin(Math.PI / 90)
type Face = 'front' | 'back'

function atOffset(offset: number) {
  return { ...pattern, holeCount: 1, startAngleDegrees: Math.asin(offset / 55) * 180 / Math.PI }
}

function sink(offset: number, face: Face, angleDegrees: number): FlangeHoleGroup {
  return { ...atOffset(offset), countersink: { face, diameter: 16, angleDegrees } }
}

function project(group: FlangeHoleGroup, primary = base) {
  const recipe = { ...primary, additionalGroups: [group] }
  const section = flangeSection(recipe)
  if (!section) throw new Error('Missing A-A')
  const entities = flangeSectionEntities(recipe, section)
  for (const region of section.regions) {
    expect(simpleHatchBoundary(region.points)).toBe(true)
    for (const id of [region.id, region.hatchId]) {
      expect(entities.find(item => item.id === id)).toMatchObject({ points: region.points })
    }
  }
  return section
}

function adjacent(section: ReturnType<typeof project>, id = first) {
  return section.regions.filter(region => region.holeId === id || region.holeIds?.includes(id))
}

it.each(['front', 'back'] as const)('cuts both chords and the flat step from the %s face', (face) => {
  const section = project({ ...pattern, counterbore: { face, diameter: 16, depth: 5 } })
  const front = face === 'front'
  const entry = front ? section.frontY : section.backY
  const far = front ? section.backY : section.frontY
  const shoulder = entry + (front ? 5 : -5)
  const inner = Math.sqrt(16 - sampleOffset ** 2)
  const outer = Math.sqrt(64 - sampleOffset ** 2)
  const center = Math.sqrt(55 ** 2 - sampleOffset ** 2)
  expect(section.axes).toHaveLength(2)
  expect(section.regions).toHaveLength(6)
  for (const [holeId, x] of [[first, center], [opposite, -center]] as const) {
    const webs = adjacent(section, holeId)
    expect(webs).toHaveLength(2)
    for (const side of [-1, 1]) {
      const mouth = x + side * outer
      const pilot = x + side * inner
      const targets = [[mouth, entry], [mouth, shoulder], [pilot, shoulder], [pilot, far]] as const
      expect(webs.some(web => targets.every(([u, v]) =>
        web.points.some(([a, b]) => Math.abs(a - u) < 1e-9 && b === v)))).toBe(true)
    }
  }
})

it.each([4, 6, 8 - 1e-7])('keeps the rear counterbore floor continuous at offset %s', (offset) => {
  const section = project({ ...atOffset(offset), counterbore: { face: 'back', diameter: 16, depth: 5 } })
  const x = Math.sqrt(55 ** 2 - offset ** 2)
  const width = Math.sqrt((8 - offset) * (8 + offset))
  expect(section.regions).toHaveLength(4)
  expect(adjacent(section)).toHaveLength(1)
  expect(adjacent(section)[0]?.points).toEqual([
    [30, -220], [74, -220], [74, -200], [expect.closeTo(x + width, 8), -200],
    [expect.closeTo(x + width, 8), -205], [expect.closeTo(x - width, 8), -205],
    [expect.closeTo(x - width, 8), -200], [30, -200],
  ])
})

it('omits tangent lips but preserves a narrow through opening just inside the pilot', () => {
  for (const offset of [8, 8 + 1e-7]) {
    expect(project(sink(offset, 'front', 90))).toEqual(flangeSection(base))
    expect(project({ ...atOffset(offset), counterbore: { face: 'back', diameter: 16, depth: 5 } }))
      .toEqual(flangeSection(base))
  }
  expect(adjacent(project(sink(4 - 1e-7, 'front', 90)))).toHaveLength(2)
})

it.each([
  { offset: sampleOffset, face: 'front', angle: 90 },
  { offset: 3.9, face: 'back', angle: 60 },
  { offset: 4, face: 'front', angle: 90 },
  { offset: 5, face: 'back', angle: 120 },
  { offset: 8 - 1e-7, face: 'front', angle: 90 },
] as const)('bounds the axial error of a $face cone at offset $offset and angle $angle', ({ offset, face, angle }) => {
  const group = sink(offset, face, angle)
  const section = project(offset === sampleOffset ? { ...group, ...pattern } : group)
  const webs = adjacent(section)
  const inner = Math.sqrt(Math.max(0, 16 - offset ** 2))
  const outer = Math.sqrt((8 - offset) * (8 + offset))
  const center = Math.sqrt(55 ** 2 - offset ** 2)
  const sign = face === 'front' ? 1 : -1
  const entry = face === 'front' ? section.frontY : section.backY
  const far = face === 'front' ? section.backY : section.frontY
  const tangent = Math.tan(angle * Math.PI / 360)
  const depth = (u: number) => (8 - Math.hypot(u, offset)) / tangent
  expect(webs).toHaveLength(inner ? 2 : 1)
  expect(section.axes).toHaveLength(2)
  const cone = webs.flatMap(web => web.points).filter(([x, y]) => Math.abs(x - center) <= 8 && y !== far)
  expect(cone.filter(([x]) => Math.abs(x - center) < 1e-9)).toHaveLength(inner ? 0 : 1)
  for (const side of [-1, 1]) {
    const curve = cone.map(([x, y]) => ({ u: side * (x - center), h: sign * (y - entry) }))
      .filter(point => point.u >= -1e-9).sort((a, b) => a.u - b.u)
    expect(curve[0]?.u).toBeCloseTo(inner, 8)
    expect(curve.at(-1)?.u).toBeCloseTo(outer, 8)
    expect(curve.at(-1)?.h).toBeCloseTo(0, 12)
    for (const [index, point] of curve.entries()) {
      expect(point.h).toBeCloseTo(depth(point.u), 9)
      const next = curve[index + 1]
      if (!next) break
      expect(next.u).toBeGreaterThan(point.u)
      const slope = (next.h - point.h) / (next.u - point.u)
      // At maximum axial error the derivative of the cone section equals the chord slope.
      const ratio = -slope * tangent
      const peak = offset * ratio / Math.sqrt(1 - ratio ** 2)
      expect(peak).toBeGreaterThanOrEqual(point.u)
      expect(peak).toBeLessThanOrEqual(next.u)
      expect(Math.abs(depth(peak) - point.h - slope * (peak - point.u))).toBeLessThanOrEqual(0.005)
    }
  }
})

it('keeps straight centred sides and separates the primary and additional shoulder heights', () => {
  const primary: FlangeRecipe = { ...base, counterbore: { face: 'back', diameter: 18, depth: 5 } }
  const section = project(sink(0, 'front', 90), primary)
  expect(section.axes).toContainEqual({ x: 55, holeId: first })
  expect(section.shoulderY).toBe(-205)
  expect(section.regions.find(region => region.id === 'section-right-inner')?.points).toEqual([
    [63, -220], [74, -220], [74, -205], [71, -205], [71, -200], [59, -200], [59, -216],
  ])
})

it('enforces 128 vertices per web even when an eccentric cone spans two webs', () => {
  const primary = { ...base, thickness: 200 }
  // 124 segments on each independent wall, plus four corners per loop.
  const through = project(sink(3.9, 'front', 2.7), primary)
  expect(adjacent(through).map(web => web.points.length)).toEqual([128, 128])
  // A single pocket shares one centre. 61 segments per side fit, 62 exceed the limit.
  expect(adjacent(project(sink(5, 'back', 12.5), primary))[0]?.points).toHaveLength(127)
  for (const group of [sink(3.9, 'front', 2.6), sink(5, 'back', 12)]) {
    expect(() => flangeSection({ ...primary, additionalGroups: [group] })).toThrow(/128/)
  }
})
