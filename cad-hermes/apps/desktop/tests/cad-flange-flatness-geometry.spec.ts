/** A-A flatness geometry against the original flange's dimension and note footprints. */
import { expect, expectTypeOf, it } from 'vitest'
import { overlaps } from '../src/cad-balloon-collision.ts'
import { frameLeaderGeometry } from '../src/cad-balloon-geometry.ts'
import { balloonScene } from '../src/cad-balloon-scene.ts'
import type { FlangeHoleGroup, FlangeRecipe } from '../src/cad-flange.ts'
import { flangeFlatness } from '../src/cad-flange-flatness.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, flangeVersion } from '../src/cad-flange-manifest.ts'
import { flangeSection } from '../src/cad-flange-section.ts'
import { inspectionSheet } from '../src/cad-inspection-contract.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'

const drawingId = 'ca436383-1545-455e-b8f2-e86ceae06733'
const body = {
  units: 'mm', outerDiameter: 200, boreDiameter: 60, thickness: 20, holeCount: 4,
  holeDiameter: 12, pitchDiameter: 160, startAngleDegrees: 0, direction: 'counterclockwise',
} as const
const group: FlangeHoleGroup = {
  id: 'g2', holeCount: 6, holeDiameter: 8, pitchDiameter: 110, startAngleDegrees: 0, direction: 'clockwise',
}
const source = 'flange.recipe.flatness.tolerance'

function existingAnnotations(recipe: FlangeRecipe) {
  const version = flangeVersion.parse({ drawingId, recipe })
  const drawing = parseLocalDrawing(JSON.stringify(flangeManifest(version)))
  const data = flangeInspection(drawingId, version, drawing)
  const sheet = inspectionSheet.parse({
    ...data, part: 'flange', characteristics: data.characteristics.map(item => ({
      ...item, reference: false, designation: null, views: [item.viewId], toleranceSource: null, readback: null,
      positions: item.positions.map(point => ({ ...point, label: item.name })),
    })),
  })
  return balloonScene(drawing, sheet).obstacles
}

function project(recipe: FlangeRecipe, face: 'front' | 'back', tolerance = 0.02) {
  const version = flangeVersion.parse({ drawingId, recipe: { ...recipe, flatness: { face, tolerance } } })
  const section = flangeSection(version.recipe)
  if (!section) throw new Error('Missing A-A section')
  const flatness = flangeFlatness(version.recipe, section)
  if (!flatness) throw new Error('Missing flatness')
  const { frame, leader } = flatness
  const drawing = parseLocalDrawing(JSON.stringify(flangeManifest(version)))
  expect(drawing.entities.filter(item => item.type === 'feature_control_frame')).toEqual([frame])
  expect(drawing.entities.filter(item => item.type === 'leader')).toEqual([leader])
  expect(drawing.entities.some(item => item.type === 'datum_feature')).toBe(false)
  expect(frame).toMatchObject({
    id: 'flatness-dimension', layer: 'DIMENSIONS', source, cells: [{ symbol: 'flatness' }, { value: String(tolerance) }],
  })
  expect(leader).toMatchObject({ id: 'flatness-leader', layer: 'DIMENSIONS', source, annotationId: frame.id })
  const region = section.regions.find(item => item.id === leader.targetId)
  if (!region) throw new Error('Missing target material')
  const start = region.points[leader.edgeIndex]!
  const end = region.points[(leader.edgeIndex + 1) % region.points.length]!
  const [x, y] = leader.point
  const faceY = face === 'front' ? section.frontY : section.backY
  expect([start[1], end[1], y]).toEqual([faceY, faceY, faceY])
  expect(x).toBeGreaterThan(Math.min(start[0], end[0]))
  expect(x).toBeLessThan(Math.max(start[0], end[0]))
  expect(section.axes.some(axis => axis.x === x)).toBe(false)
  expect(x).not.toBe(0)
  if (recipe.raisedFace?.face === face) expect(Math.abs(x)).toBeGreaterThan(recipe.raisedFace.diameter / 2)

  const [left, bottom] = frame.insert
  const right = left + frame.cells[0].width + frame.cells[1].width
  const top = bottom + frame.height
  expect(left).toBeGreaterThan(-recipe.outerDiameter / 2)
  expect(right).toBeLessThan(recipe.outerDiameter / 2)
  expect(leader.base[0]).toBe(x)
  expect(leader.base[1]).toBeCloseTo(bottom + frame.height / 2, 9)
  expect(left - x).toBeGreaterThanOrEqual(leader.height)
  if (face === 'front') expect(top).toBeLessThan(section.minY)
  else expect(bottom).toBeGreaterThan(section.maxY)
  const footprints = [{ left, bottom, right, top }, ...frameLeaderGeometry(leader, frame).obstacles]
  const collisions = existingAnnotations(recipe).filter(box => footprints.some(area => overlaps(area, box)))
  expect(collisions).toEqual([])
  return flatness
}

it('omits both entities on drawings without flatness', () => {
  const section = flangeSection(body)!
  expect(flangeFlatness(body, section)).toBeUndefined()
})

it.each(['front', 'back'] as const)('attaches the two-cell frame normally to the %s body face', (face) => {
  const { frame, leader } = project(body, face)
  expectTypeOf(frame.id).toEqualTypeOf<'flatness-dimension'>()
  expectTypeOf(frame.type).toEqualTypeOf<'feature_control_frame'>()
  expectTypeOf(leader.id).toEqualTypeOf<'flatness-leader'>()
  expectTypeOf(leader.type).toEqualTypeOf<'leader'>()
  expectTypeOf(leader.source).toEqualTypeOf<typeof source>()
  expectTypeOf(frame.layer).toEqualTypeOf<'DIMENSIONS'>()
  expectTypeOf(frame.insert).toEqualTypeOf<[number, number]>()
  expectTypeOf(leader.point).toEqualTypeOf<[number, number]>()
  expectTypeOf(leader.base).toEqualTypeOf<[number, number]>()
  expect(Math.abs(leader.point[0])).toBeGreaterThan(body.boreDiameter / 2)
})

it.each(['front', 'back'] as const)('clears the %s raised face, step and depth dimensions', (face) => {
  const raisedFace = { face, diameter: 112, height: 12 }
  const counterbore = { face, diameter: 26, depth: 6 }
  const { leader } = project({ ...body, raisedFace, counterbore, startAngleDegrees: -37 }, face)
  expect(Math.abs(Math.abs(leader.point[0]) - 80)).toBeGreaterThan(13)
  project({ ...body, raisedFace, counterbore }, face === 'front' ? 'back' : 'front')
})

it.each(['front', 'back'] as const)('fits the frame inside both rims of a %s RF preview', (face) => {
  const raisedFace = { face, diameter: 120, height: 2 }
  project({ ...body, boreDiameter: 100, pitchDiameter: 150, holeDiameter: 18, raisedFace }, face, 0.035)
  project({
    ...body, outerDiameter: 240, boreDiameter: 100, pitchDiameter: 190, holeCount: 8, holeDiameter: 18,
    thickness: 24, startAngleDegrees: 22.5, raisedFace, counterbore: { face, diameter: 30, depth: 6 },
  }, face, 0.000001)
})

it.each([4, 5])('leaves the angle, diameter and machining note clear with %i countersinks', (holeCount) => {
  for (const face of ['front', 'back'] as const) {
    const raisedFace = { face, diameter: 96, height: 3 }
    const countersink = { face, diameter: 20, angleDegrees: 82.5 }
    project({ ...body, raisedFace, holeCount, countersink, startAngleDegrees: 33 }, face)
  }
})

it.each(['front', 'back'] as const)('uses actual %s cut edges of intersected and offset hole groups', (face) => {
  const raisedFace = { face, diameter: 84, height: 2 }
  const blindHole = { face, depth: 8, tipDepth: 2 }
  const pin = { face, datum: 'small', ratio: 20, specification: '按图' } as const
  for (const additional of [
    group, { ...group, blindHole }, { ...group, taperPin: pin },
    { ...group, startAngleDegrees: 2, counterbore: { face, diameter: 12, depth: 5 } },
  ]) {
    const { leader } = project({ ...body, raisedFace, additionalGroups: [additional] }, face)
    expect(Math.abs(Math.abs(leader.point[0]) - 55)).toBeGreaterThan(4)
  }
})

it('keeps a blind flange off the centreline and the opposite face intact behind the drills', () => {
  const plate = { ...body, kind: 'blind', boreDiameter: 0, holeCount: 5 } as const
  const blindHole = { face: 'front', depth: 6, tipDepth: 0 } as const
  const recipe = { ...plate, blindHole, additionalGroups: [{ ...group, startAngleDegrees: 2 }] }
  project(recipe, 'front', 0.000001)
  project(recipe, 'back', 999999.999999)
})

it('scales the annotation with the part and reserves the full decimal value width', () => {
  const original = project(body, 'back', 999999.999999)
  const scaled = project({
    ...body, outerDiameter: 400, boreDiameter: 120, thickness: 40, pitchDiameter: 320, holeDiameter: 24,
  }, 'back', 999999.999999)
  expect(scaled.frame.height).toBe(original.frame.height * 2)
  expect(scaled.frame.insert).toEqual(original.frame.insert.map(value => value * 2))
  expect(scaled.leader.height).toBe(original.leader.height * 2)
  expect(scaled.leader.point).toEqual(original.leader.point.map(value => value * 2))
  expect(scaled.leader.base).toEqual(original.leader.base.map(value => value * 2))
  const short = project(body, 'back', 0.02)
  expect(original.frame.cells[1].width).toBeGreaterThan(short.frame.cells[1].width)
})
