import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { flangeBatches, flangeGeometryIssue, type FlangeHoleGroup } from '../src/cad-flange.ts'
import { flangeManifest, flangeRecipe } from '../src/cad-flange-manifest.ts'
import { resolvePart } from '../src/cad-part-version.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'

const original = '第二组 6×背面盲孔 Ø8 圆柱深8 钻尖深2'
const blindHole = { face: 'back', depth: 8, tipDepth: 2, original } as const
const extra = {
  id: 'g2', holeCount: 6, pitchDiameter: 110, holeDiameter: 8, startAngleDegrees: 30, direction: 'clockwise', blindHole,
} as const
const base = {
  units: 'mm', outerDiameter: 200, boreDiameter: 60, thickness: 20,
  holeCount: 4, pitchDiameter: 160, holeDiameter: 12, startAngleDegrees: 0, direction: 'counterclockwise',
} as const
const recipe = { ...base, additionalGroups: [extra] }
const drawingId = randomUUID()

it('keeps the original instances and verifies the independent clockwise rear drill pattern', () => {
  const version = { drawingId, recipe }
  const drawing = parseLocalDrawing(JSON.stringify(flangeManifest(version)))
  const sheet = flangeInspection(drawingId, version, drawing)
  const holes = sheet.instances.filter(item => item.featureId === 'g2-holes')
  expect(holes).toHaveLength(6)
  expect(holes[0]?.center[1]).toBeCloseTo(27.5)
  expect(holes[1]?.center[1]).toBeCloseTo(-27.5)
  expect(sheet.characteristics.filter(item => item.featureId === 'g2-holes')).toHaveLength(4)
  expect(drawing.entities.filter(item => item.layer === 'HOLES_REAR')).toHaveLength(6)
  expect(drawing.entities.find(item => item.id === 'g2-detail-section')).toMatchObject({ closed: true })
  expect(flangeBatches(recipe, 10).find(batch => batch.id === 'holes')?.operations).toHaveLength(10)
  expect(() => flangeBatches(recipe, 9)).toThrow('invalid_hole_count')
})

it('checks group identity, tangencies, edge clearance and the combined count before drawing', () => {
  const issue = (...additionalGroups: FlangeHoleGroup[]) => flangeGeometryIssue({ ...base, additionalGroups })
  expect(issue(extra, extra)).toMatch(/编号/u)
  expect(issue({ ...extra, id: 'g1' })).toMatch(/编号/u)
  expect(issue({ ...extra, pitchDiameter: 140, startAngleDegrees: 0 })).toMatch(/G2.*G1/u)
  expect(issue({ ...extra, pitchDiameter: 192 })).toMatch(/外缘/u)
  expect(issue({ ...extra, pitchDiameter: 68 })).toMatch(/内孔/u)
  expect(issue({ ...extra, holeCount: 1991 })).toMatch(/1994/u)
  expect(issue({ ...extra, pitchDiameter: 160, holeCount: 4, startAngleDegrees: 45 })).toBeUndefined()
  expect(flangeRecipe.safeParse({ ...recipe, thickness: 10 }).success).toBe(false)
})

it('keeps a positive web between opposite blind patterns', () => {
  const front = { ...extra, id: 'g3', blindHole: { ...blindHole, face: 'front' as const } }
  const both = { ...base, additionalGroups: [extra, front] }
  expect(flangeGeometryIssue(both)).toMatch(/相切/u)
  expect(flangeGeometryIssue({ ...both, thickness: 20.001 })).toBeUndefined()
})

it('compares mouths with the opposite pilot and checks axial clearance before allowing projected overlaps', () => {
  const counterbore = { diameter: 20, depth: 5, face: 'front' } as const
  const countersink = { diameter: 16, angleDegrees: 90, face: 'back' } as const
  const second = { ...extra, blindHole: undefined, countersink, startAngleDegrees: 0, pitchDiameter: 130 }
  const part = { ...base, counterbore, additionalGroups: [second] }
  expect(flangeGeometryIssue(part)).toBeUndefined()
  expect(() => parseLocalDrawing(JSON.stringify(flangeManifest({ drawingId, recipe: part })))).not.toThrow()
  expect(flangeGeometryIssue({ ...part, thickness: 9 })).toMatch(/G2.*G1/u)
  expect(flangeGeometryIssue({ ...part, additionalGroups: [{ ...second, pitchDiameter: 132 }] })).toMatch(/G2.*G1/u)
  expect(flangeGeometryIssue({ ...part, counterbore: { ...counterbore, face: 'back' } })).toMatch(/G2.*G1/u)
  expect(flangeGeometryIssue({ ...base, additionalGroups: [{ ...second, pitchDiameter: 76 }] })).toMatch(/内孔/u)
  expect(flangeRecipe.safeParse({ ...part, additionalGroups: [{ ...second, blindHole }] }).success).toBe(false)
})

it('keeps each countersink callout on its own pattern when revising or reordering groups', async () => {
  const sink = { diameter: 16, angleDegrees: 90, face: 'front' } as const
  const second = { ...extra, blindHole: undefined, countersink: { ...sink, original: '正面 Ø16×90°' } }
  const third = { ...extra, id: 'g3', startAngleDegrees: 0 }
  const parent = { ...base, additionalGroups: [second, third] }
  const read = async () => ({ flange: { drawingId, recipe: parent } })
  const parentId = randomUUID()
  const edit = (countersink: FlangeHoleGroup['countersink']) => resolvePart({
    flange: { parentId, holeCount: 4, additionalGroups: [third, { ...second, countersink }] },
  }, 'test', randomUUID(), read)
  expect((await edit({ ...sink, angleDegrees: 82 })).flange?.recipe.additionalGroups?.[1]?.countersink)
    .toEqual({ ...second.countersink, angleDegrees: 82 })
  await expect(edit({ ...sink, original: '其他注法' })).rejects.toThrow(/原注法/u)
})

it('inherits, revises and removes an additional pattern without mutating the initial version', async () => {
  const parentId = randomUUID()
  const read = async () => ({ flange: { drawingId, recipe } })
  const edit = (fields: object) => resolvePart({ flange: { parentId, holeCount: 4, ...fields } }, 'test', randomUUID(), read)
  expect((await edit({ thickness: 21 })).flange?.recipe.additionalGroups).toEqual([extra])
  const rotated = await edit({ startAngleDegrees: 45, direction: 'clockwise' })
  expect(rotated.flange?.recipe).toEqual({ ...recipe, startAngleDegrees: 45, direction: 'clockwise' })
  const revised = await edit({ additionalGroups: [{ ...extra, blindHole: { face: 'back', depth: 9, tipDepth: 2 } }] })
  expect(revised.flange?.recipe.additionalGroups?.[0]?.blindHole).toEqual({ ...blindHole, depth: 9 })
  expect(revised.flange?.recipe.holeDiameter).toBe(12)
  expect((await edit({ additionalGroups: [] })).flange?.recipe).toEqual(base)
  expect(recipe.additionalGroups[0]?.blindHole.depth).toBe(8)
})
