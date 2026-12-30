/** B106 inspection identities and readback across end views and A-A sections. */
import { expect, it } from 'vitest'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, type FlangeVersion } from '../src/cad-flange-manifest.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { resolvePart } from '../src/cad-part-version.ts'

const drawingId = '6de31263-2a85-4d41-affc-2618259e944d'
const revisionId = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
const flatId = 'c8252fc0-8145-4977-966e-f4f599ccfc0e'
const legacy: FlangeVersion['recipe'] = {
  units: 'mm', outerDiameter: 200, boreDiameter: 80, pitchDiameter: 150, holeDiameter: 18,
  holeCount: 4, startAngleDegrees: -30, direction: 'clockwise',
}
const blind = { ...legacy, kind: 'blind', boreDiameter: 0 } as const
const raisedFace = { diameter: 114, height: 3, face: 'front' } as const
const counterbore = { diameter: 28, depth: 6, face: 'back' } as const
const full = { drawingId, recipe: { ...blind, thickness: 24, raisedFace, counterbore } }

function read(version: FlangeVersion) {
  return parseLocalDrawing(JSON.stringify(flangeManifest(version)))
}

function inspect(version: FlangeVersion, id = drawingId) {
  return flangeInspection(id, version, read(version))
}

it('preserves legacy bore IDs and drops only the bore from a blind end view', () => {
  const original = inspect({ drawingId, recipe: legacy })
  expect(inspect({ drawingId, recipe: { ...legacy, kind: 'bored' } })).toEqual(original)
  const plate = inspect({ drawingId, recipe: blind })
  expect(plate.views.map(view => view.id)).toEqual(['end-view'])
  expect(plate.features).toEqual(original.features.filter(feature => feature.id !== 'bore'))
  expect(plate.instances).toEqual(original.instances.filter(instance => instance.id !== 'bore'))
  expect(plate.characteristics).toEqual(original.characteristics.filter(item => item.id !== drawingId + '/boreDiameter'))
  expect(() => flangeInspection(drawingId, { drawingId, recipe: { ...legacy, boreDiameter: 0 } }, read({ drawingId, recipe: blind })))
    .toThrow('内孔')
})

it.each([4, 5])('maps the continuous blind section to both walls of each pierced hole in a %i-hole pattern', (holeCount) => {
  const result = inspect({ drawingId, recipe: { ...full.recipe, holeCount } })
  const first = 'hole-0-of-1'
  const opposite = 'hole-1-of-2'
  const center = ['section-center', 'hatch-center']
  const adjacent = holeCount === 4 ? [first, opposite] : [first]
  const section = result.views.find(view => 'regions' in view)
  expect(section?.id).toBe('section-aa')
  expect(section?.regions).toContainEqual(expect.objectContaining({
    id: 'section-center', holeId: first, ...(holeCount === 4 && { holeIds: adjacent }), raisedFace: true,
  }))
  expect(result.features.map(item => item.id)).not.toContain('bore')
  expect(result.characteristics.map(item => item.requirementId)).not.toContain('bore')
  expect(result.instances.find(item => item.id === 'raised-face')?.sectionEntityIds).toEqual(center)
  for (const id of adjacent) {
    const side = id === first ? 'right' : 'left'
    const linked = result.instances.find(item => item.id === id)?.sectionEntityIds
    expect(linked).toHaveLength(4)
    expect(linked).toEqual(expect.arrayContaining([...center, 'section-' + side + '-outer', 'hatch-' + side + '-outer']))
    expect(result.instances.find(item => item.id === 'counterbore-' + id)).toMatchObject({ throughHoleId: id, sectionEntityIds: linked })
  }
  const uncut = result.instances.filter(item => item.featureId === 'holes' && !adjacent.includes(item.id))
  expect(uncut.every(item => !item.sectionEntityIds)).toBe(true)
})

it.each(['front', 'back'] as const)('keeps the bore, net thickness and %s RF measurements distinct', (face) => {
  const recipe = { ...legacy, kind: 'bored' as const, thickness: 24, raisedFace: { ...raisedFace, face } }
  const result = inspect({ drawingId, recipe })
  const inner = ['section-left-inner', 'hatch-left-inner', 'section-right-inner', 'hatch-right-inner']
  expect(result.features.find(item => item.id === 'raised-face')).toMatchObject({ face })
  expect(result.instances.find(item => item.id === 'raised-face')).toMatchObject({
    entityId: 'raised-face', viewId: 'end-view', center: [0, 0], radius: 57, sectionEntityIds: inner,
  })
  expect(result.instances.find(item => item.id === 'bore')).toMatchObject({ radius: 40, sectionEntityIds: inner })
  expect(result.characteristics.find(item => item.requirementId === 'thickness')).toMatchObject({
    nominal: 24, positions: [{ id: drawingId + '/thickness/group', instanceId: null }],
  })
  for (const parameter of ['diameter', 'height'] as const) {
    const id = drawingId + '/raisedFace.' + parameter
    const requirementId = 'raised-face-' + parameter
    const characteristic = result.characteristics.find(item => item.id === id)
    expect(characteristic).toMatchObject({
      featureId: 'raised-face', requirementId, dimensionId: requirementId + '-dimension',
      nominal: raisedFace[parameter], viewId: 'section-aa', viewIds: ['end-view', 'section-aa'],
      instanceIds: ['raised-face'], positions: [{ id: id + '/raised-face', instanceId: 'raised-face' }],
      source: { path: 'flange.recipe.raisedFace.' + parameter }, method: null, lowerLimit: null, upperLimit: null,
    })
    expect(characteristic?.entityIds).toEqual(expect.arrayContaining(['raised-face', 'section-' + face, ...inner]))
  }
})

it('retains measurement identities after a revision, replay and explicit removal of RF', async () => {
  const before = inspect(full)
  const request = { flange: { parentId: drawingId, holeCount: 8, thickness: 26 } }
  const { flange } = await resolvePart(request, 'B106', revisionId, async () => ({ flange: full }))
  if (!flange) throw new Error('Missing revised flange')
  const after = inspect(flange, revisionId)
  expect(after.parentId).toBe(drawingId)
  expect(after.characteristics.map(item => item.id)).toEqual(before.characteristics.map(item => item.id))
  for (const previous of before.characteristics) {
    const revised = after.characteristics.find(item => item.id === previous.id)
    expect(revised?.positions).toEqual(expect.arrayContaining([...previous.positions]))
  }
  expect(after.characteristics.find(item => item.requirementId === 'hole')?.positions).toHaveLength(8)
  const replay = read(flange)
  replay.entities.reverse()
  expect(flangeInspection(revisionId, flange, replay)).toEqual(after)
  const removal = { flange: { parentId: revisionId, holeCount: 8, raisedFace: null } }
  const removed = await resolvePart(removal, 'B106', flatId, async () => ({ flange }))
  if (!removed.flange) throw new Error('Missing flange after RF removal')
  const flat = inspect(removed.flange, flatId)
  expect(flat.parentId).toBe(revisionId)
  expect(flat.instances.map(item => item.id)).not.toContain('raised-face')
  expect(flat.characteristics.map(item => item.positions)).toEqual(after.characteristics
    .filter(item => item.featureId !== 'raised-face').map(item => item.positions))
  expect(inspect(full)).toEqual(before)
})

it('rejects a through-hole moved to the centre even when the number of circles is unchanged', () => {
  const drawing = read(full)
  const hole = drawing.entities.find(item => item.id === 'hole-0-of-1')
  if (hole?.type !== 'circle') throw new Error('Missing through-hole')
  hole.center = [0, 0]
  expect(() => flangeInspection(drawingId, full, drawing)).toThrow('hole-0-of-1')
})

it('rejects an extra central circle, residual bore dimension or stale bore requirement on a blind flange', () => {
  const old = read({ drawingId, recipe: legacy })
  const plate = { drawingId, recipe: blind }
  for (const id of ['bore', 'bore-dimension']) {
    const drawing = read(plate)
    drawing.entities.push(...old.entities.filter(item => item.id === id))
    expect(() => flangeInspection(drawingId, plate, drawing)).toThrow(/中心孔|内孔/u)
  }
  const drawing = read(plate)
  drawing.requirements?.push({ id: 'bore', statement: '内孔', scope: 'required', entities: ['outer'] })
  expect(() => flangeInspection(drawingId, plate, drawing)).toThrow('内孔')
})

it('rejects a substituted RF circle and an incomplete or incorrect section link', () => {
  for (const change of [{ layer: 'OUTLINE' }, { center: [1, 0] }, { radius: 40 }]) {
    const drawing = read(full)
    const circle = drawing.entities.find(item => item.id === 'raised-face')
    if (circle?.type !== 'circle') throw new Error('Missing RF circle')
    Object.assign(circle, change)
    expect(() => flangeInspection(drawingId, full, drawing)).toThrow('raised-face')
  }
  for (const missing of ['raised-face', 'section-front', 'section-center', 'hatch-center']) {
    const drawing = read(full)
    const requirement = drawing.requirements?.find(item => item.id === 'raised-face-height')
    if (!requirement) throw new Error('Missing RF height requirement')
    requirement.entities = requirement.entities.filter(id => id !== missing)
    expect(() => flangeInspection(drawingId, full, drawing)).toThrow('凸台')
  }
})

it.each(['thickness', 'raised-face-diameter', 'raised-face-height'])('rejects displaced %s anchors even at the correct nominal', (id) => {
  const drawing = read(full)
  const dimension = drawing.entities.find(item => item.id === id + '-dimension')
  if (dimension?.type !== 'linear_dimension') throw new Error('Missing dimension')
  dimension.start[1] += 3
  dimension.end[1] += 3
  expect(() => flangeInspection(drawingId, full, drawing)).toThrow(/净厚|凸台/u)
})
