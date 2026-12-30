import { expect, expectTypeOf, it } from 'vitest'
import { overlaps } from '../src/cad-balloon-collision.ts'
import { frameLeaderGeometry, noteLabel, textObstacle } from '../src/cad-balloon-geometry.ts'
import { leaderHitsBox } from '../src/cad-balloon-leader-geometry.ts'
import { balloonScene } from '../src/cad-balloon-scene.ts'
import type { DrawingEntity } from '../src/cad-drawing-entity.ts'
import { flangeInstanceId, type FlangeHoleGroup, type FlangeRecipe } from '../src/cad-flange.ts'
import { flangeDrawingViews, flangeManifest, flangeVersion } from '../src/cad-flange-manifest.ts'
import type { FlangePosition } from '../src/cad-flange-position.ts'
import { flangePositionGeometry } from '../src/cad-flange-position-geometry.ts'
import { flangeSection } from '../src/cad-flange-section.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { entityBounds } from '../src/cad-sheet-bounds.ts'

const drawingId = 'ca436383-1545-455e-b8f2-e86ceae06733'
const body = {
  units: 'mm', outerDiameter: 200, boreDiameter: 60, thickness: 20, holeCount: 4,
  holeDiameter: 12, pitchDiameter: 160, startAngleDegrees: 0, direction: 'counterclockwise',
} as const
const pin: FlangeHoleGroup = {
  id: 'g9', holeCount: 1, holeDiameter: 8, pitchDiameter: 100, startAngleDegrees: 45, direction: 'clockwise',
}
const position: FlangePosition = {
  groupId: 'g1', tolerance: 0.1, datums: [{ label: 'A', feature: 'front' }, { label: 'B', feature: 'boreAxis' }],
}
const source = 'flange.recipe.position.tolerance'

function box(item: DrawingEntity) {
  const [left, bottom, right, top] = entityBounds(item)!
  return { left, bottom, right, top }
}

function project(recipe: FlangeRecipe, spec = position) {
  const version = flangeVersion.parse({ drawingId, recipe: { ...recipe, position: spec } })
  const drawing = parseLocalDrawing(JSON.stringify(flangeManifest(version)))
  const { entities } = drawing
  const annotations = entities.filter(item => item.id?.startsWith('position-'))
  const requirement = drawing.requirements?.find(item => item.id === 'position')
  const baseline = flangeManifest(flangeVersion.parse({ drawingId, recipe }), false)
  const geometry = flangePositionGeometry(version.recipe, baseline.entities)
  expectTypeOf<(typeof geometry)[number]>().toExtend<{ id: string; layer: 'DIMENSIONS' | 'NOTES'; source: typeof source }>()
  expect(annotations).toEqual(geometry)
  for (const item of annotations) {
    expect(item.source).toBe(source)
    expect(item.layer).toBe(item.type === 'text' ? 'NOTES' : 'DIMENSIONS')
    expect(requirement?.entities).toContain(item.id)
  }
  const frames = annotations.filter(item => item.type === 'feature_control_frame')
  const leaders = annotations.filter(item => item.type === 'leader')
  const datums = annotations.filter(item => item.type === 'datum_feature')
  const note = annotations.find(item => item.type === 'text')
  expect(frames).toHaveLength(1)
  expect(leaders).toHaveLength(1)
  expect(datums.map(item => item.datum)).toEqual(spec.datums.map(ref => ref.label))
  const frame = frames[0]!
  const leader = leaders[0]!
  expect(frame).toMatchObject({
    id: 'position-dimension',
    cells: [{ symbol: 'position' }, { value: 'Ø' + String(spec.tolerance) }, ...spec.datums.map(ref => ({ datum: ref.label }))],
  })
  expect(leader).toMatchObject({ id: 'position-leader', annotationId: frame.id })
  const group = spec.groupId === 'g1' ? recipe : recipe.additionalGroups!.find(group => group.id === spec.groupId)!
  const prefix = spec.groupId === 'g1' ? '' : spec.groupId + '-'
  const ids = Array.from({ length: group.holeCount }, (_, i) => prefix + flangeInstanceId(i, group.holeCount))
  expect(ids).toContain(leader.targetId)
  expect(note).toMatchObject({ id: 'position-group-note', text: spec.groupId.toUpperCase() + '  ' + String(group.holeCount) + ' 孔' })
  const circle = entities.find(item => item.id === leader.targetId)
  if (circle?.type !== 'circle' || !note) throw new Error('Missing controlled hole or group note')
  const [x, y] = circle.center
  const dx = leader.base[0] - x
  const dy = leader.base[1] - y
  const ratio = group.holeDiameter / 2 / Math.hypot(dx, dy)
  expect(leader.point[0]).toBeCloseTo(x + ratio * dx, 9)
  expect(leader.point[1]).toBeCloseTo(y + ratio * dy, 9)
  expect(leader.base[1]).toBeCloseTo(frame.insert[1] + frame.height / 2, 9)
  expect(frame.insert[0] - leader.base[0]).toBeGreaterThanOrEqual(leader.height)
  const { obstacles } = balloonScene(baseline, {
    drawingId, versionId: drawingId, part: 'flange', ruleVersion: 'test', characteristics: [],
  })
  const footprint = [box(frame), textObstacle(noteLabel(note))]
  const protectedAreas = [...obstacles, ...datums.map(box)]
  expect(protectedAreas.filter(area => footprint.some(target => overlaps(area, target)))).toEqual([])
  expect(footprint.some(target => leaderHitsBox(leader.point, leader.base, target))).toBe(false)
  return { entities, frame, leader, datums, requirement, protectedAreas }
}

function checkFace(recipe: FlangeRecipe, mark: Extract<DrawingEntity, { type: 'datum_feature' }>, face: 'front' | 'back') {
  const section = flangeSection(recipe)!
  const region = section.regions.find(region => region.id === mark.targetId)!
  const a = region.points[mark.edgeIndex!]!
  const b = region.points[(mark.edgeIndex! + 1) % region.points.length]!
  const [x, y] = mark.point
  const sign = face === 'front' ? -1 : 1
  expect([a[1], b[1], y]).toEqual(Array(3).fill(face === 'front' ? section.frontY : section.backY))
  expect(Math.min(x - Math.min(a[0], b[0]), Math.max(a[0], b[0]) - x)).toBeGreaterThanOrEqual(0.6 * mark.height - 1e-8)
  expect(mark.base[0]).toBe(x)
  expect(sign * (mark.base[1] - y)).toBeGreaterThanOrEqual(3 * mark.height)
  if (recipe.raisedFace?.face === face) expect(Math.abs(x)).toBeGreaterThan(recipe.raisedFace.diameter / 2)
}

function checkAxis(entities: DrawingEntity[], label: string, id: string) {
  const mark = entities.find(item => item.id === 'position-datum-' + label)
  const line = entities.find(item => item.id === 'position-extension-' + label)
  const dimension = entities.find(item => item.id === id)
  if (mark?.type !== 'datum_feature' || line?.type !== 'line' || dimension?.type !== 'linear_dimension') {
    throw new Error('Missing diameter or datum feature')
  }
  expect(mark.targetId).toBe(line.id)
  const [x, y] = mark.point
  expect(x).toBeCloseTo((line.start[0] + line.end[0]) / 2, 9)
  expect(y).toBeCloseTo((line.start[1] + line.end[1]) / 2, 9)
  const radians = dimension.angle * Math.PI / 180
  const dx = Math.cos(radians)
  const dy = Math.sin(radians)
  const along = (x - dimension.base[0]) * dx + (y - dimension.base[1]) * dy
  expect(Math.abs(along)).toBeCloseTo(dimension.expected! / 2, 9)
  expect((x - dimension.base[0]) * dy - (y - dimension.base[1]) * dx).toBeCloseTo(0, 9)
  expect(((mark.base[0] - x) * dx + (mark.base[1] - y) * dy) * along).toBeGreaterThan(0)
}

it('omits the entire annotation on legacy drawings', () => {
  expect(flangePositionGeometry(body, [])).toEqual([])
  expect(flangeDrawingViews(body).position).toEqual([])
})

it('binds a radial leader to the primary pattern and references the A-A body and bore', () => {
  const { entities, datums, requirement, leader, frame, protectedAreas } = project(body)
  expect(requirement?.statement).toBe('G1 孔组位置度 Ø0.1 mm · A 基体正面 · B 内孔轴线')
  checkFace(body, datums[0]!, 'front')
  checkAxis(entities, 'B', 'bore-dimension')
  const path = frameLeaderGeometry(leader, frame).obstacles
  expect(protectedAreas.filter(area => path.some(hit => overlaps(hit, area)))).toEqual([])
})

it.each(['front', 'back'] as const)('keeps the %s datum on the RF rim clear of the flatness frame', (face) => {
  const recipe = {
    ...body, raisedFace: { diameter: 104, height: 3, face }, counterbore: { diameter: 22, depth: 5, face },
    flatness: { tolerance: 0.035, face }, startAngleDegrees: 22.5,
  }
  const { datums, entities } = project(recipe, {
    ...position, datums: [{ label: 'BX', feature: 'boreAxis' }, { label: 'A', feature: face }],
  })
  checkAxis(entities, 'BX', 'bore-dimension')
  checkFace(recipe, datums[1]!, face)
  const flatness = entities.filter(item => item.id?.startsWith('flatness-'))
  expect(flatness).toHaveLength(2)
  for (const mark of datums) expect(flatness.some(item => overlaps(box(item), box(mark)))).toBe(false)
})

it.each([0, 22.5, 90, -67, 182])('projects an outer-axis datum onto the rotated %i° diameter', (startAngleDegrees) => {
  const recipe: FlangeRecipe = { ...body, boreDiameter: 0, kind: 'blind', startAngleDegrees, additionalGroups: [pin] }
  const { entities, datums } = project(recipe, {
    groupId: 'g1', tolerance: 0.000001, datums: [
      { label: 'C', feature: 'holeAxis', groupId: pin.id }, { label: 'Z', feature: 'back' },
      { label: 'BB', feature: 'outerAxis' },
    ],
  })
  checkFace(recipe, datums[1]!, 'back')
  checkAxis(entities, 'C', 'g9-hole-dimension')
  checkAxis(entities, 'BB', 'outer-dimension')
})

it('selects a stable extra group, never the recess mouth, even with G1 as the locating hole', () => {
  const group: FlangeHoleGroup = {
    ...pin, id: 'g207', holeCount: 6, counterbore: { diameter: 13, depth: 5, face: 'back' },
  }
  const recipe: FlangeRecipe = { ...body, holeCount: 1, additionalGroups: [group], flatness: { face: 'back', tolerance: 0.015 } }
  const spec: FlangePosition = {
    groupId: group.id, tolerance: 999999.999999, datums: [{ label: 'AA', feature: 'holeAxis', groupId: 'g1' }],
  }
  const { entities, frame } = project(recipe, spec)
  checkAxis(entities, 'AA', 'hole-dimension')
  expect(frame.cells[1].width).toBeGreaterThan(project(recipe, { ...spec, tolerance: 0.1 }).frame.cells[1].width)
})

it('fits the complete triangle on a narrow body lip behind blind drills', () => {
  const recipe: FlangeRecipe = {
    ...body, raisedFace: { diameter: 197, height: 2, face: 'front' },
    blindHole: { face: 'back', depth: 8, tipDepth: 0 },
  }
  checkFace(recipe, project(recipe).datums[0]!, 'front')
})

it('keeps the triangle clear of both extension lines for a shallow front raised face', () => {
  const recipe: FlangeRecipe = {
    ...body, boreDiameter: 100, thickness: 24, holeDiameter: 18, pitchDiameter: 150, startAngleDegrees: 22.5,
    raisedFace: { face: 'front', diameter: 120, height: 2 }, flatness: { face: 'front', tolerance: 0.02 },
  }
  const { datums } = project(recipe)
  checkFace(recipe, datums[0]!, 'front')
  expect(datums[0]!.point[0]).toBeGreaterThan(60)
})

it('uses the rear blind-hole circle of a second additional pattern with a sparse group ID', () => {
  const group: FlangeHoleGroup = {
    ...pin, id: 'g42', holeCount: 5, pitchDiameter: 128, startAngleDegrees: 11,
    blindHole: { face: 'back', depth: 5, tipDepth: 1 },
  }
  const { entities, leader } = project({ ...body, additionalGroups: [pin, group] }, {
    ...position, groupId: group.id, datums: [...position.datums, { label: 'C', feature: 'holeAxis', groupId: pin.id }],
  })
  expect(entities.find(item => item.id === leader.targetId)?.layer).toBe('HOLES_REAR')
  checkAxis(entities, 'C', 'g9-hole-dimension')
})

it('exits the near G3 hole and clears the common Ø150 pitch circle and coincident PCD extensions', () => {
  const locating = { ...pin, id: 'g2', pitchDiameter: 150, direction: body.direction }
  const controlled = { ...locating, id: 'g3', holeCount: 2, holeDiameter: 12, startAngleDegrees: 135 }
  const recipe: FlangeRecipe = {
    ...body, boreDiameter: 100, pitchDiameter: 150, holeDiameter: 18, thickness: 24,
    flatness: { face: 'front', tolerance: 0.02 }, additionalGroups: [locating, controlled],
  }
  const { frame, leader, datums, entities } = project(recipe, {
    groupId: 'g3', tolerance: 0.05,
    datums: [...position.datums, { label: 'C', feature: 'holeAxis', groupId: 'g2' }],
  })
  expect(leader.targetId).toBe('g3-hole-1-of-2')
  expect(Math.hypot(leader.base[0] - leader.point[0], leader.base[1] - leader.point[1])).toBeLessThan(45)
  expect(leader.base[0]).toBeGreaterThan(leader.point[0])
  expect(leader.base[1]).toBeLessThan(leader.point[1])
  expect(box(frame).top).toBeLessThan(-75)
  expect(box(frame).right).toBeLessThan(145)
  checkAxis(entities, 'C', 'g2-hole-dimension')
  const locator = datums[2]!
  const [x, y] = locator.base
  expect(75 - y - locator.height).toBeGreaterThan(1.5)
  expect(Math.hypot(x - locator.height, y - locator.height) - 75).toBeGreaterThan(1.5)
})

it('scales the frame, group note and leader with the model', () => {
  const original = project(body)
  const scaled = project({ ...body, outerDiameter: 400, boreDiameter: 120, pitchDiameter: 320, holeDiameter: 24, thickness: 40 })
  expect(scaled.frame.height).toBe(original.frame.height * 2)
  expect(scaled.frame.insert).toEqual(original.frame.insert.map(value => value * 2))
  expect(scaled.leader.point).toEqual(original.leader.point.map(value => value * 2))
  expect(scaled.leader.base).toEqual(original.leader.base.map(value => value * 2))
  expect(scaled.entities.find(item => item.id === 'position-group-note')).toMatchObject({ height: scaled.frame.height / 2 })
})

it('rejects a missing controlled hole instead of pointing at another group or a pitch circle', () => {
  const recipe = { ...body, additionalGroups: [pin] }
  const projections = flangeDrawingViews(recipe, false).entities.filter(item => item.id !== 'g9-hole-0-of-1')
  expect(() => flangePositionGeometry({ ...recipe, position: { ...position, groupId: 'g9' } }, projections))
    .toThrow('位置度缺少受控孔圆')
})
