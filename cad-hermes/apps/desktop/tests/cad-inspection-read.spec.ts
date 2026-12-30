/** U04/U07 main-process integration with production manifests and a temporary result archive. */
import { createHash } from 'node:crypto'
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, flangeVersion, type FlangeVersion } from '../src/cad-flange-manifest.ts'
import type { InspectionSheet } from '../src/cad-inspection-contract.ts'
import { readInspection } from '../src/cad-inspection-read.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { CadLocalResultStore } from '../src/cad-local-result-store.ts'
import { stemVersion, type StemVersion } from '../src/cad-part-version.ts'
import { stemInspection, stemManifest } from '../src/cad-stem-manifest.ts'

const sessionId = 'inspection/session-a'
const drawingId = '6de31263-2a85-4d41-affc-2618259e944d'
const revisionId = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
const flangeEnd = {
  units: 'mm', outerDiameter: 200, boreDiameter: 100, pitchDiameter: 150, holeDiameter: 18,
  holeCount: 4, startAngleDegrees: 0, direction: 'counterclockwise',
} as const
const recessed = { ...flangeEnd, thickness: 24, counterbore: { diameter: 28, depth: 6, face: 'front' } } as const
type Drawing = ReturnType<typeof parseLocalDrawing>
type Sheet = { versionId: string; drawing: Drawing; inspection?: unknown; stem?: StemVersion; flange?: FlangeVersion }

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'halv-inspection-test-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

const radiusId = 'stem-detail-2-slot-radius-dimension'
const slot = { width: 8.001, totalLength: 36, depth: 4, offset: 20, face: 'front', original: '槽宽 8.001' }

function stemSheet(angleDegrees = 0, withSlot = false) {
  const stem = stemVersion.parse({ drawingId, parentId: drawingId, recipe: {
    units: 'mm', segments: [
      { diameter: 30, length: 50, square: { side: 14, length: 18, angleDegrees, original: '□14' } },
      { diameter: 40, length: 90, designation: 'k6', ...(withSlot && { slot }) },
      { diameter: 24, length: 40, thread: {
        kind: 'internal', diameter: 8, pitch: 1.25, hand: 'right', grade: '6H', length: 12,
        drillDiameter: 6.8, drillDepth: 16, tipDepth: 0, original: 'M8×1.25-6H',
      } },
    ],
  } })
  const drawing = parseLocalDrawing(JSON.stringify(stemManifest(stem.recipe, drawingId)))
  const inspection = { ...stemInspection(stem.recipe, drawingId), versionId: revisionId, parentId: drawingId }
  return { versionId: revisionId, stem, drawing, inspection }
}

function flangeSheet(recipe: FlangeVersion['recipe'] = flangeEnd, versionId = drawingId) {
  const flange = flangeVersion.parse({ drawingId, recipe, ...(versionId !== drawingId && { parentId: drawingId }) })
  const drawing = parseLocalDrawing(JSON.stringify(flangeManifest(flange)))
  return { versionId, flange, drawing, inspection: flangeInspection(versionId, flange, drawing) }
}

function store() {
  return new CadLocalResultStore(join(root, 'archive'), root)
}

function read(jobId: string, session = sessionId) {
  return readInspection({ action: 'inspection-read', sessionId: session, jobId }, store())
}

function item(sheet: InspectionSheet, dimensionId: string) {
  const target = sheet.characteristics.find(row => row.dimensionId === dimensionId)
  if (!target) throw new Error('Missing inspection dimension ' + dimensionId)
  return target
}

// Synthetic converter output uses the manifest geometry, deliberately shuffled and slightly off nominal.
function observations(drawing: Drawing) {
  const dimensions = drawing.entities.filter(row => row.type === 'linear_dimension' || row.type === 'radius_dimension')
  return dimensions.map((row, index) => {
    const handle = (106 + index).toString(16).toUpperCase()
    if (row.type === 'radius_dimension') {
      const value = Math.hypot(row.point[0] - row.center[0], row.point[1] - row.center[1]) + 2e-10
      return { dimensionId: row.id, handle, value, anchor: row.base }
    }
    const radians = row.angle * Math.PI / 180
    const dx = row.end[0] - row.start[0]
    const dy = row.end[1] - row.start[1]
    const value = Math.abs(dx * Math.cos(radians) + dy * Math.sin(radians)) + 2e-10
    return { dimensionId: row.id, handle, value, anchor: row.base }
  }).toReversed()
}

async function save(sheet: Sheet, mode: 'verified' | 'unhashed' | 'legacy' | 'null' = 'verified', session = sessionId) {
  const folder = await mkdtemp(join(root, 'HALV-CAD-'))
  const dwgPath = join(folder, '零件.dwg')
  const path = join(folder, '图纸特性.json')
  const { versionId, drawing, stem, flange } = sheet
  const dwg = Buffer.from(('AC1015' + versionId).padEnd(1200))
  const dimensions = observations(drawing)
  const report = { schemaVersion: 1, dwgSha256: createHash('sha256').update(dwg).digest('hex'), dimensions }
  const bytes = Buffer.from(JSON.stringify({ ...sheet, ...(mode !== 'legacy' && { cadReadback: mode === 'null' ? null : report }) }))
  await writeFile(dwgPath, dwg)
  await writeFile(path, bytes)
  const hashed = mode === 'verified' || mode === 'null'
  await store().save(session, {
    jobId: versionId, summary: '工程待复核', dwgPath, stem, flange,
    ...(hashed && { featureHash: createHash('sha256').update(bytes).digest('hex') }),
  })
  return { path, dwgPath, dimensions }
}

it('reads the slot radius from the right arc as a reference with no measurement positions', async () => {
  const { dimensions } = await save(stemSheet(0, true))
  const reading = dimensions.find(row => row.dimensionId === radiusId)
  if (!reading) throw new Error('Missing radius reading')
  const radius = item(await read(revisionId), radiusId)
  expect(radius).toMatchObject({
    name: '槽端半径', nominal: 4.0005, unit: 'mm', reference: true, positions: [],
    source: { path: 'stem.segments[1].slot.width', original: slot.original },
    readback: { value: reading.value, handle: reading.handle, anchor: reading.anchor },
  })
})

it('keeps the four existing slot characteristics on a pre-radius drawing', async () => {
  const { drawing, inspection, ...version } = stemSheet(0, true)
  drawing.entities = drawing.entities.filter(row => row.id !== radiusId)
  drawing.requirements = drawing.requirements?.filter(row => !row.entities.includes(radiusId))
  const characteristics = inspection.characteristics.filter(row => row.dimensionId !== radiusId)
  await save({ ...version, drawing, inspection: { ...inspection, characteristics } })
  const saved = await read(revisionId)
  expect(saved.characteristics.filter(row => row.featureId === 'stem-detail-2-slot')).toHaveLength(4)
  expect(item(saved, 'stem-detail-2-slot-width-dimension').positions).toHaveLength(1)
})

it.each([
  { nominal: 8.001 }, { reference: false }, { parameter: 'width' }, { unit: '°' },
  { viewIds: ['longitudinal-profile'] }, { entityIds: [radiusId] },
  { positions: [{ id: 'forged', instanceId: 'stem-detail-2-slot' }] },
  { source: { path: 'stem.segments[0].slot.width', original: slot.original, status: '待核对原始要求' } },
])('rejects altered slot radius inspection fields %o', async (changes) => {
  const source = stemSheet(0, true)
  const radius = source.inspection.characteristics.find(row => row.dimensionId === radiusId)
  if (!radius) throw new Error('Missing slot radius')
  Object.assign(radius, changes)
  await save(source)
  await expect(read(revisionId)).rejects.toThrow('槽端半径')
})

it.each(['text', 'required', 'wrong arc', 'wrong recipe'])('rejects a slot radius with %s', async (change) => {
  const source = stemSheet(0, true)
  const radius = source.drawing.entities.find(row => row.id === radiusId)
  if (radius?.type !== 'radius_dimension') throw new Error('Missing native radius')
  if (change === 'text') Object.assign(radius, { type: 'text', text: '(R4.0005)', insert: radius.base })
  if (change === 'required') radius.reference = false
  if (change === 'wrong arc') {
    const left = source.drawing.entities.find(row => row.id === 'stem-detail-2-slot-left-arc-plan')
    const right = source.drawing.entities.find(row => row.id === radius.targetId)
    if (!left?.id || !right?.id) throw new Error('Missing slot arcs')
    radius.targetId = left.id
    left.id = right.id
    right.id = radius.targetId
  }
  if (change === 'wrong recipe') source.stem.recipe.segments[1]!.slot!.width = 10
  await save(source, 'legacy')
  await expect(read(revisionId)).rejects.toThrow('槽端半径')
})

it.each([0, 22.5])('loads the selected stem revision, two square directions and text-only pitch at %s°', async (angle) => {
  const source = stemSheet(angle)
  const { dimensions } = await save(source)
  const result = await read(revisionId)
  expect(result).toMatchObject({ part: 'stem', drawingId, versionId: revisionId, ruleVersion: 'stem-machining/1' })
  expect(result.characteristics.map(row => row.id)).toEqual(source.inspection.characteristics.map(row => row.id))
  for (const { dimensionId, handle, value, anchor } of dimensions) {
    if (!dimensionId) throw new Error('Missing dimension ID')
    expect(item(result, dimensionId).readback).toEqual({ handle, value, anchor })
  }
  const fit = item(result, 'segment-2-diameter')
  expect(fit).toMatchObject({
    designation: 'k6', nominal: 40, lowerLimit: 40.002, upperLimit: 40.018, review: '待工程复核',
    positions: [{ label: '轴段 2' }], views: ['主视图'], readback: { value: 40.0000000002 },
  })
  expect(fit.toleranceSource).toContain('来源待核')
  const side = item(result, 'stem-detail-1-square-side-dimension')
  expect(side.source.original).toBe('□14')
  expect(side.views).toEqual(['主视图', '轴段 1 · 左端方头'])
  expect(side.positions).toEqual([0, 90].map(offset => ({
    id: side.id + '/stem-detail-1-square/' + String(offset), instanceId: 'stem-detail-1-square',
    label: `对边 ${angle + offset}°`, angleDegrees: angle + offset,
  })))
  expect(item(result, 'stem-detail-1-square-note-1')).toMatchObject({ nominal: angle, unit: '°', readback: null })
  expect(item(result, 'stem-detail-3-thread-note-1')).toMatchObject({
    name: '螺距', nominal: 1.25, source: { original: 'M8×1.25-6H' }, designation: '6H', readback: null,
  })
  expect(item(result, 'total-length')).toMatchObject({ reference: true, nominal: 180, positions: [] })
  expect(JSON.stringify(result)).not.toContain('dwgPath')
})

it('maps both counterbore characteristics to the corresponding through holes and keeps the pitch grouped', async () => {
  await save(flangeSheet(recessed))
  const result = await read(drawingId)
  expect(result).toMatchObject({ part: 'flange', ruleVersion: 'flange-section/1' })
  const holes = item(result, 'hole-dimension').positions
  expect(holes.map(point => point.holeId)).toEqual(['hole-0-of-1', 'hole-1-of-4', 'hole-1-of-2', 'hole-3-of-4'])
  expect(holes.map(point => point.label)).toEqual(['通孔 1', '通孔 2', '通孔 3', '通孔 4'])
  for (const parameter of ['diameter', 'depth']) {
    const recess = item(result, 'counterbore-' + parameter + '-dimension')
    expect(recess.views).toEqual(['端视图', 'A-A 全剖'])
    expect(recess.readback?.value).toBeCloseTo(parameter === 'diameter' ? 28 : 6, 8)
    expect(recess.positions).toEqual(holes.map(({ instanceId, center }, index) => {
      if (!instanceId || !center) throw new Error('Missing through-hole identity or center')
      const angle = index * Math.PI / 2
      expect(center[0]).toBeCloseTo(75 * Math.cos(angle), 8)
      expect(center[1]).toBeCloseTo(75 * Math.sin(angle), 8)
      const side = index === 0 ? 'right' : 'left'
      const axis = index % 2 === 0
      return {
        id: `${drawingId}/counterbore.${parameter}/counterbore-${instanceId}`, instanceId: 'counterbore-' + instanceId,
        holeId: instanceId, label: `沉孔 ${index + 1}`, center,
        projections: [
          { viewId: 'end-view', name: '端视图', kind: 'end', entityIds: ['counterbore-' + instanceId] },
          ...(axis ? [{ viewId: 'section-aa', name: 'A-A 全剖', kind: 'axis', entityIds: [
            'section-' + side + '-inner', 'hatch-' + side + '-inner',
            'section-' + side + '-outer', 'hatch-' + side + '-outer', 'section-axis-' + instanceId,
          ] }] : []),
        ],
        ...(!axis && { sectionMissed: true }),
      }
    }))
  }
  expect(item(result, 'pitch-dimension').positions).toEqual([
    { id: drawingId + '/pitchDiameter/group', instanceId: null, label: '孔组' },
  ])
})

it.each(['unhashed', 'null'] as const)('preserves design data but leaves all observations pending for %s', async (mode) => {
  const source = stemSheet()
  await save(source, mode)
  const result = await read(revisionId)
  expect(result.characteristics).toHaveLength(source.inspection.characteristics.length)
  expect(item(result, 'segment-2-diameter')).toMatchObject({ lowerLimit: 40.002, upperLimit: 40.018 })
  expect(result.characteristics.every(row => row.readback === null)).toBe(true)
})

it.each([18, 18.2])('rebuilds the legacy flange without an inspection snapshot for Ø%s', async (holeDiameter) => {
  const { versionId, flange, drawing } = flangeSheet({ ...flangeEnd, holeDiameter })
  await save({ versionId, flange, drawing }, 'legacy')
  const result = await read(drawingId)
  expect(result).toMatchObject({ part: 'flange', versionId, drawingId, ruleVersion: 'flange-end-view/1' })
  expect(result.characteristics).toHaveLength(4)
  expect(result.characteristics.every(row => row.readback === null)).toBe(true)
  const holes = item(result, 'hole-dimension')
  expect(holes.nominal).toBe(holeDiameter)
  expect(holes.positions.map(point => point.label)).toEqual(['通孔 1', '通孔 2', '通孔 3', '通孔 4'])
  expect(holes.positions[0]).toMatchObject({ center: [75, 0], holeId: 'hole-0-of-1' })
})

it('rejects a real one-micrometre discrepancy between the characteristic and its native dimension', async () => {
  const source = flangeSheet()
  const hole = source.inspection.characteristics.find(row => row.dimensionId === 'hole-dimension')
  if (!hole) throw new Error('Missing hole characteristic')
  hole.nominal = 18.001
  await save(source)
  await expect(read(drawingId)).rejects.toThrow('尺寸与检验特性不匹配')
})

it('rejects an older inspection whose linear dimension has lost its expected value', async () => {
  const source = flangeSheet()
  const hole = source.drawing.entities.find(row => row.id === 'hole-dimension')
  if (hole?.type !== 'linear_dimension') throw new Error('Missing native hole dimension')
  delete hole.expected
  await save(source, 'legacy')
  await expect(read(drawingId)).rejects.toThrow('尺寸与检验特性不匹配')
})

it('loads the requested historical job after restart and isolates sessions even when job IDs coincide', async () => {
  await save(flangeSheet())
  await save(flangeSheet(recessed, revisionId))
  await save(flangeSheet({ ...flangeEnd, holeCount: 8 }), 'verified', 'session-b')
  expect(item(await read(drawingId), 'hole-dimension').positions).toHaveLength(4)
  expect(item(await read(revisionId), 'counterbore-depth-dimension').nominal).toBe(6)
  expect(item(await read(drawingId, 'session-b'), 'hole-dimension').positions).toHaveLength(8)
  await expect(read(revisionId, 'session-b')).rejects.toThrow('图版不可用')
  await expect(readInspection({ action: 'inspection-read', sessionId, jobId: revisionId, dwgPath: root }, store())).rejects.toThrow()
})

it('rejects modified sidecar contents and a swapped DWG even when its file header is valid', async () => {
  const first = await save(flangeSheet())
  const second = await save(flangeSheet(recessed, revisionId))
  await copyFile(first.dwgPath, second.dwgPath)
  await expect(read(revisionId)).rejects.toThrow('摘要')
  await copyFile(second.path, first.path)
  await expect(read(drawingId)).rejects.toThrow('清单已变化')
})

it('rejects a same-version edit to the readback anchor even if every dimension value still matches', async () => {
  const { path, dimensions } = await save(stemSheet())
  const reading = dimensions.find(row => row.dimensionId === 'segment-2-diameter')
  if (!reading) throw new Error('Missing shaft diameter observation')
  const contents = await readFile(path, 'utf8')
  const changed = contents.replace(JSON.stringify(reading), JSON.stringify({ ...reading, anchor: [999, 999] }))
  expect(changed).not.toBe(contents)
  await writeFile(path, changed)
  await expect(read(revisionId)).rejects.toThrow('清单已变化')
})

it('checks ownership of an unhashed sidecar before accepting its design data', async () => {
  const original = await save(flangeSheet(), 'legacy')
  const revised = await save(flangeSheet(recessed, revisionId), 'legacy')
  await copyFile(original.path, revised.path)
  await expect(read(revisionId)).rejects.toThrow('图版不匹配')
})

it('rejects an unhashed sheet from another session with matching IDs but a different recipe', async () => {
  const original = await save(flangeSheet(), 'legacy')
  const other = await save(flangeSheet({ ...flangeEnd, holeCount: 8 }), 'legacy', 'session-b')
  await copyFile(other.path, original.path)
  await expect(read(drawingId)).rejects.toThrow('图版不匹配')
})

it.each(['drawingId', 'versionId', 'parentId'] as const)('rejects a mismatched inspection %s even with valid hashes', async (key) => {
  const source = stemSheet()
  await save({ ...source, inspection: { ...source.inspection, [key]: 'c8252fc0-8145-4977-966e-f4f599ccfc0e' } })
  await expect(read(revisionId)).rejects.toThrow('图版不匹配')
})
