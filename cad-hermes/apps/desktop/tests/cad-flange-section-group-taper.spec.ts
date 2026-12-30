import { expect, it } from 'vitest'
import { flangeBatches, flangeGeometryIssue, type FlangeHoleGroup, type FlangeRecipe } from '../src/cad-flange.ts'
import { revisedGroups } from '../src/cad-flange-groups.ts'
import { flangeManifest, flangeRecipe } from '../src/cad-flange-manifest.ts'
import { flangeSection } from '../src/cad-flange-section.ts'
import { simpleHatchBoundary } from '../src/cad-hatch-boundary.ts'

const drawingId = '57070f07-3090-490f-92e9-5b89a462d933'
const base: FlangeRecipe = {
  units: 'mm', outerDiameter: 200, boreDiameter: 60, thickness: 20,
  holeCount: 4, holeDiameter: 12, pitchDiameter: 160, startAngleDegrees: 0, direction: 'counterclockwise',
}
const pin = { datum: 'small', ratio: 20, face: 'front', specification: '按图' } as const
const pattern: FlangeHoleGroup = {
  id: 'g2', holeCount: 6, holeDiameter: 8, pitchDiameter: 110, startAngleDegrees: 2, direction: 'clockwise', taperPin: pin,
}
const first = 'g2-hole-0-of-1'

function drawing(group: FlangeHoleGroup, primary = base) {
  const recipe = flangeRecipe.parse({ ...primary, additionalGroups: [group] })
  return flangeManifest({ drawingId, recipe })
}

it('按附加组大端检查内外边距与孔距，凸台按实际端面判断', () => {
  const group = { ...pattern, startAngleDegrees: 0 }
  const recipe = { ...base, additionalGroups: [group] }
  const raisedFace = { face: 'front', height: 2, diameter: 101 } as const
  expect(flangeGeometryIssue({ ...recipe, raisedFace })).toContain('G2')
  expect(flangeGeometryIssue({ ...recipe, raisedFace: { ...raisedFace, face: 'back' } })).toBeUndefined()
  expect(flangeGeometryIssue({ ...recipe, boreDiameter: 101 })).toContain('G2')
  expect(flangeGeometryIssue({ ...base, additionalGroups: [{ ...group, pitchDiameter: 191 }] })).toContain('G2')
  expect(flangeGeometryIssue({ ...base, additionalGroups: [{ ...group, pitchDiameter: 139 }] })).toContain('G1')
  expect(flangeGeometryIssue({ ...base, additionalGroups: [{ ...group, pitchDiameter: 138.99 }] })).toBeUndefined()
  expect(flangeGeometryIssue({ ...base, additionalGroups: [{ ...group, holeCount: 40 }] })).toContain('相邻孔')
})

it('拒绝同组混用孔型、缺净厚、无效基准和退化小端，改版按组继承原注法', () => {
  const recipe = { ...base, additionalGroups: [pattern] }
  expect(flangeGeometryIssue({ ...recipe, thickness: undefined })).toContain('净厚')
  for (const change of [
    { blindHole: { face: 'front', depth: 5, tipDepth: 0 } },
    { counterbore: { face: 'front', depth: 5, diameter: 14 } },
    { countersink: { face: 'front', angleDegrees: 90, diameter: 12 } },
    { taperPin: { ...pin, datum: 'large', ratio: 2.5 } },
    { taperPin: { ...pin, datum: undefined } },
  ]) {
    expect(flangeRecipe.safeParse({ ...base, additionalGroups: [{ ...pattern, ...change }] }).success).toBe(false)
  }
  const original = '正面大端 小端基准 锥度1:20 规格按图'
  const before = [{ ...pattern, taperPin: { ...pin, original } }]
  const changed = { ...pattern, taperPin: { ...pin, ratio: 10 } }
  expect(revisedGroups(before, [changed])).toEqual([{ ...changed, taperPin: { ...changed.taperPin, original } }])
  expect(() => revisedGroups(before, [{ ...pattern, taperPin: { ...pin, original: '其他图' } }])).toThrow('原注法')
})

it.each(['front', 'back'] as const)('大端基准、%s 大端，端视小圆和孔轴详图分别绑定两端直径', (face) => {
  const group = { ...pattern, taperPin: { ...pin, face, datum: 'large' } } as const
  const recipe = { ...base, additionalGroups: [group] }
  const batches = flangeBatches(recipe, 10)
  const holes = batches.find(batch => batch.id === 'holes')
  expect(holes?.operations.find(op => op.id === first)).toMatchObject({ radius: 3.5 })
  const dimensions = batches.find(batch => batch.id === 'dimensions')
  const nominal = dimensions?.operations.find(op => op.id === 'g2-hole-dimension')
  if (nominal?.type !== 'dimension') throw new Error('缺少基准端直径')
  expect(nominal.end[0] - nominal.start[0]).toBeCloseTo(8, 8)
  const result = drawing(group)
  const entities = new Map(result.entities.map(item => [item.id, item]))
  const [datum, other] = face === 'front' ? [-393, -373] : [-373, -393]
  expect(entities.get(first)).toMatchObject({ layer: 'HOLES_EXTRA', radius: 3.5 })
  expect(entities.get('g2-taper-pin-hole-0-of-1')).toMatchObject({
    layer: face === 'front' ? 'TAPER_EXTRA' : 'TAPER_REAR', radius: 4,
  })
  expect(entities.get('g2-hole-dimension')).toMatchObject({ start: [-4, datum], end: [4, datum], expected: 8 })
  expect(entities.get('g2-taper-other-dimension')).toMatchObject({ start: [-3.5, other], end: [3.5, other], expected: 7 })
  expect(result.requirements.find(row => row.id === 'g2-taper-other')?.entities)
    .toEqual(expect.arrayContaining([first, 'g2-taper-pin-hole-0-of-1', 'g2-detail-left-section', 'g2-taper-other-dimension']))
  expect(result.entities.filter(item => item.id === 'g2-hole-dimension')).toHaveLength(1)
})

it.each([0, 1.92, 3.99, 4, 4.01, 4.25, 4.49, 4.5, 5])('A-A 偏心 %s mm，保留真实孔壁和填充边界', (offset) => {
  const startAngleDegrees = Math.asin(offset / 55) * 180 / Math.PI
  for (const face of ['front', 'back'] as const) {
    const group = { ...pattern, holeCount: 1, startAngleDegrees, taperPin: { ...pin, face } }
    const section = flangeSection({ ...base, additionalGroups: [group] })
    if (!section) throw new Error('缺少 A-A')
    const webs = section.regions.filter(row => row.holeId === first || row.holeIds?.includes(first))
    expect(section.axes.some(axis => axis.holeId === first)).toBe(!offset)
    if (offset >= 4.5) {
      expect(webs).toHaveLength(0)
      continue
    }
    expect(webs).toHaveLength(offset <= 4 ? 2 : 1)
    expect(webs.every(row => simpleHatchBoundary(row.points))).toBe(true)
    const center = Math.sqrt(55 ** 2 - offset ** 2)
    const entry = face === 'front' ? section.frontY : section.backY
    const depth = (u: number) => (4.5 - Math.hypot(u, offset)) * 40
    for (const sign of [-1, 1]) {
      const points = webs.flatMap(row => row.points).map(([x, y]) => ({ u: sign * (x - center), h: Math.abs(y - entry) }))
        .filter(({ u }) => u > -1e-9 && u <= 4.5 + 1e-9).sort((a, b) => a.u - b.u)
      expect(points[0]?.u).toBeCloseTo(Math.sqrt(Math.max(0, 16 - offset ** 2)), 8)
      expect(points.at(-1)?.u).toBeCloseTo(Math.sqrt(4.5 ** 2 - offset ** 2), 8)
      for (const [index, point] of points.entries()) {
        expect(point.h).toBeCloseTo(depth(point.u), 8)
        const next = points[index + 1]
        if (!next || !offset || next.u === point.u) continue
        const slope = (next.h - point.h) / (next.u - point.u)
        const peak = -offset * slope / Math.sqrt(40 ** 2 - slope ** 2)
        expect(peak).toBeGreaterThanOrEqual(point.u)
        expect(peak).toBeLessThanOrEqual(next.u)
        expect(Math.abs(depth(peak) - point.h - slope * (peak - point.u))).toBeLessThanOrEqual(0.005)
      }
    }
  }
})

it('主组沉孔的肩高不进入过轴锥销孔的直壁', () => {
  const primary = { ...base, counterbore: { face: 'back', depth: 4, diameter: 18 } } as const
  const result = drawing({ ...pattern, startAngleDegrees: 0 }, primary)
  const region = result.entities.find(item => item.id === 'section-right-inner')
  expect(region).toMatchObject({ points: [[59.5, -220], [74, -220], [74, -204], [71, -204], [71, -200], [59, -200]] })
})
