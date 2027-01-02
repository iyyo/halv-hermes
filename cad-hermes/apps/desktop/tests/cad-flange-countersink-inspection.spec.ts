/** Countersink inspection across legacy callouts, three-point dimensions and saved DWG readings. */
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, type FlangeVersion } from '../src/cad-flange-manifest.ts'
import { readInspection } from '../src/cad-inspection-read.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'

const drawingId = '6de31263-2a85-4d41-affc-2618259e944d'
const jobId = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
const original = '4×正面锥形沉孔 Ø12.8×90°'
const first = 'hole-0-of-1'
const sinkId = 'countersink-' + first
const diameterId = 'countersink-diameter-dimension'
const angleId = 'countersink-angle-dimension'
const noteId = 'countersink-note'
const recipe = {
  units: 'mm', outerDiameter: 200, boreDiameter: 80, pitchDiameter: 150, holeDiameter: 8,
  holeCount: 4, thickness: 18, startAngleDegrees: -30, direction: 'clockwise',
  countersink: { diameter: 12.8, angleDegrees: 90, face: 'front', original },
} as const
const front = { drawingId, recipe }
const back = { drawingId, parentId: drawingId, recipe: {
  ...recipe, kind: 'blind', boreDiameter: 0, holeCount: 5,
  countersink: { diameter: 16, angleDegrees: 82.5, face: 'back', original },
} } as const

function read(version: FlangeVersion) {
  return parseLocalDrawing(JSON.stringify(flangeManifest(version)))
}

function legacyDrawing(version: FlangeVersion) {
  const manifest = flangeManifest(version, false)
  manifest.entities = manifest.entities.filter(item => item.id !== angleId)
  const note = manifest.entities.find(item => item.id === noteId)
  const requirement = manifest.requirements.find(item => item.id === 'countersink-angle')
  if (note?.type !== 'text' || !requirement) throw new Error('Missing countersink callout')
  manifest.entities = manifest.entities.map(item => item === note ? { ...note, id: angleId } : item)
  requirement.entities = requirement.entities.filter(id => id !== noteId)
  return parseLocalDrawing(JSON.stringify(manifest))
}

it.each([front, back])('links the large end and full angle to each coaxial hole on $recipe.countersink.face', (version) => {
  const drawing = read(version)
  drawing.entities.reverse()
  const { instances, characteristics, features } = flangeInspection(jobId, version, drawing)
  const { holeCount, countersink } = version.recipe
  const { face, angleDegrees, diameter } = countersink
  const depth = (diameter - 8) / (2 * Math.tan(angleDegrees * Math.PI / 360))
  const feature = features.find(item => item.id === 'countersinks')
  expect(feature).toMatchObject({ count: holeCount, face, angleDegrees })
  expect(feature && 'derivedDepth' in feature && feature.derivedDepth).toBeCloseTo(depth, 10)
  const holes = instances.filter(item => item.featureId === 'holes')
  const sinks = instances.filter(item => item.featureId === 'countersinks')
  expect(sinks).toHaveLength(holeCount)
  for (const hole of holes) {
    const sink = sinks.find(item => item.throughHoleId === hole.id)
    expect(sink).toMatchObject({ id: 'countersink-' + hole.id, center: hole.center, radius: diameter / 2 })
    expect(sink?.sectionEntityIds).toEqual(hole.sectionEntityIds)
    if (hole.id === first || hole.id === 'hole-1-of-2') expect(sink?.sectionEntityIds).toHaveLength(4)
    else expect(sink?.sectionEntityIds).toBeUndefined()
  }
  const items = characteristics.filter(item => item.featureId === 'countersinks')
  expect(items).toHaveLength(2)
  expect(items.find(item => item.dimensionId === angleId)?.entityIds).toEqual(expect.arrayContaining([noteId, angleId]))
  for (const [parameter, dimensionId, unit] of [['diameter', diameterId, 'mm'], ['angleDegrees', angleId, '°']] as const) {
    const id = drawingId + '/countersink.' + parameter
    expect(items.find(item => item.dimensionId === dimensionId)).toMatchObject({
      id, nominal: countersink[parameter], unit, viewIds: ['end-view', 'section-aa'],
      source: { path: 'flange.recipe.countersink.' + parameter, original },
      instanceIds: sinks.map(sink => sink.id),
      positions: sinks.map(sink => ({ id: id + '/' + sink.id, instanceId: sink.id })),
    })
  }
})

it('keeps shared hole identities after renumbering and leaves an unspecified source empty', () => {
  const initial = { drawingId, recipe: { ...recipe, countersink: { ...recipe.countersink, original: undefined } } }
  const revised = { drawingId, parentId: drawingId, recipe: { ...initial.recipe, holeCount: 8 } }
  const before = flangeInspection(drawingId, initial, read(initial))
  const after = flangeInspection(jobId, revised, read(revised))
  for (const item of before.characteristics.filter(row => row.featureId === 'countersinks')) {
    const current = after.characteristics.find(row => row.id === item.id)
    expect(current?.positions).toHaveLength(8)
    for (const position of item.positions) expect(current?.positions).toContainEqual(position)
    expect(current?.source.original).toBeNull()
  }
})

it.each([
  [sinkId, { center: [0, 0] }],
  [sinkId, { layer: 'COUNTERBORE' }],
  [noteId, { text: '4×背面锥形沉孔 Ø12.8×90°' }],
  [noteId, { text: '4×正面锥形沉孔 Ø12.8×45°' }],
  [noteId, { insert: [0, 0] }],
  [noteId, { rotation: 90 }],
  [angleId, { layer: 'NOTES' }],
  [angleId, { expected: 45 }],
  [angleId, { height: 1 }],
  [angleId, { center: [-75, -218] }],
  [angleId, { start: [-68.6, -218], end: [-81.4, -218] }],
  [angleId, { base: [-75, -250] }],
  [angleId, { type: 'linear_dimension', expected: 90 }],
  [diameterId, { start: [68.6, -200], end: [81.4, -200] }],
  [diameterId, { type: 'text', text: 'Ø12.8' }],
  ['cut-axis', { start: [0, 0] }],
  ['section-axis-' + first, { end: [0, 0] }],
] as const)('rejects a substituted %s even with unchanged requirements', (id, changes) => {
  const drawing = read(front)
  const entity = drawing.entities.find(item => item.id === id)
  if (!entity) throw new Error('Missing entity ' + id)
  Object.assign(entity, changes)
  expect(() => flangeInspection(jobId, front, drawing)).toThrow(/锥形沉孔|法兰端视圆/u)
})

it.each([angleId, noteId])('rejects a missing %s even when the corresponding link was removed', (id) => {
  const drawing = read(front)
  drawing.entities = drawing.entities.filter(row => row.id !== id)
  for (const row of drawing.requirements ?? []) row.entities = row.entities.filter(ref => ref !== id)
  expect(() => flangeInspection(jobId, front, drawing)).toThrow('锥形沉孔')
})

it.each([front, back])('rejects a valid $recipe.countersink.face angle projected on the wrong hole', (version) => {
  const drawing = read(version)
  const angle = drawing.entities.find(item => item.id === angleId)
  if (angle?.type !== 'angular_dimension') throw new Error('Missing three-point dimension')
  const offset = -2 * angle.center[0]
  for (const point of [angle.center, angle.start, angle.end, angle.base]) point[0] += offset
  const shifted = parseLocalDrawing(JSON.stringify(drawing))
  expect(() => flangeInspection(jobId, version, shifted)).toThrow('剖面锥口')
})

it('rejects a legacy text substitution beside a native callout or with a stale full angle', () => {
  const drawing = legacyDrawing(front)
  const angle = drawing.entities.find(item => item.id === angleId)
  if (angle?.type !== 'text') throw new Error('Missing legacy callout')
  drawing.entities.push({ ...angle, id: noteId })
  expect(() => flangeInspection(jobId, front, drawing)).toThrow('锥形沉孔')
  drawing.entities.pop()
  angle.text = original.replace('90°', '45°')
  expect(() => flangeInspection(jobId, front, drawing)).toThrow('锥形沉孔')
})

it('rejects a displaced cone bottom even when the hatch follows the modified wall', () => {
  const drawing = read(front)
  for (const id of ['section-right-outer', 'hatch-right-outer']) {
    const entity = drawing.entities.find(item => item.id === id)
    if (entity?.type !== 'polyline' && entity?.type !== 'hatch') throw new Error('Missing section ' + id)
    const point = entity.points.find(([x, y]) => x === 79 && y > -218 && y < -200)
    if (!point) throw new Error('Missing bottom of countersink')
    point[1] += 1
  }
  expect(() => flangeInspection(jobId, front, drawing)).toThrow('剖视轮廓')
})

it.each([first, sinkId, 'section-front', 'section-right-outer', 'hatch-right-inner', 'section-left-outer', noteId, angleId])(
  'rejects a full angle without its %s link', (id) => {
    const drawing = read(front)
    const angle = drawing.requirements?.find(item => item.id === 'countersink-angle')
    if (!angle) throw new Error('Missing full angle')
    angle.entities = angle.entities.filter(ref => ref !== id)
    expect(() => flangeInspection(jobId, front, drawing)).toThrow('关联')
  },
)

it.each(['native', 'legacy'])('reads the %s angle and checks its saved measurements and links', async (mode) => {
  const folder = await mkdtemp(join(tmpdir(), 'halv-countersink-'))
  try {
    const drawing = mode === 'native' ? read(back) : legacyDrawing(back)
    const inspection = flangeInspection(jobId, back, drawing)
    const dwgPath = join(folder, 'S02.dwg')
    const dwg = Buffer.from('S02 synthetic drawing')
    await writeFile(dwgPath, dwg)
    const dwgSha256 = createHash('sha256').update(dwg).digest('hex')
    const dimensions = drawing.entities.filter(row => row.type === 'linear_dimension' || row.type === 'angular_dimension')
      .map((row, index) => ({
        dimensionId: row.id, handle: (index + 1).toString(16), anchor: row.base,
        value: row.id === angleId ? 82.5000000002 : row.expected,
      })).reverse()
    const cadReadback = { schemaVersion: 1, dwgSha256, dimensions }
    async function load() {
      const bytes = JSON.stringify({ versionId: jobId, flange: back, drawing, inspection, cadReadback })
      await writeFile(join(folder, '图纸特性.json'), bytes)
      const featureHash = createHash('sha256').update(bytes).digest('hex')
      return readInspection({ action: 'inspection-read', sessionId: 's02', jobId }, {
        read: async () => ({ jobId, summary: 'S02', dwgPath, flange: back, featureHash }),
      })
    }
    const sheet = await load()
    const diameter = sheet.characteristics.find(item => item.dimensionId === diameterId)
    const angle = sheet.characteristics.find(item => item.dimensionId === angleId)
    expect(diameter).toMatchObject({ nominal: 16, unit: 'mm', readback: { value: 16 } })
    expect(angle).toMatchObject({ nominal: 82.5, unit: '°', reference: false, source: { original } })
    if (mode === 'native') {
      expect(angle?.textOnly).toBeUndefined()
      const reading = dimensions.find(row => row.dimensionId === angleId)
      if (!reading) throw new Error('Missing angle reading')
      expect(angle?.readback).toEqual({ value: 82.5000000002, handle: reading.handle, anchor: reading.anchor })
      cadReadback.dimensions = dimensions.filter(row => row !== reading)
      await expect(load()).rejects.toThrow('回读尺寸数量')
      cadReadback.dimensions = dimensions
      reading.value = 82.5 * Math.PI / 180
      await expect(load()).rejects.toThrow('回读值')
      reading.value = 82.5
    } else {
      expect(angle?.textOnly).toBe(true)
      expect(angle?.readback).toBeNull()
    }
    expect(angle?.positions).toHaveLength(5)
    expect(angle?.positions[0]).toMatchObject({ holeId: first, instanceId: sinkId, label: '锥形沉孔 1' })
    expect(angle?.positions[0]?.center).toEqual(diameter?.positions[0]?.center)
    const stored = inspection.characteristics.find(item => item.dimensionId === angleId)
    const sink = inspection.instances.find(item => item.id === sinkId)
    if (!stored || !sink) throw new Error('Missing countersink')
    stored.nominal = 90
    await expect(load()).rejects.toThrow('锥形沉孔')
    stored.nominal = 82.5
    const links = stored.entityIds
    if (!links) throw new Error('Missing section links')
    const removed = mode === 'native' ? noteId : angleId
    stored.entityIds = links.filter(id => id !== removed)
    await expect(load()).rejects.toThrow('锥形沉孔')
    stored.entityIds = links
    const section = sink.sectionEntityIds
    if (!section) throw new Error('Missing hole projection')
    sink.sectionEntityIds = section.slice(1)
    await expect(load()).rejects.toThrow('锥形沉孔')
    sink.sectionEntityIds = section
    sink.throughHoleId = 'hole-1-of-5'
    await expect(load()).rejects.toThrow('锥形沉孔')
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
