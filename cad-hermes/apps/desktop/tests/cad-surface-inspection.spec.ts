/**
 * S03 surface requirements read from a persisted stem delivery.
 * @author wwj
 */
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { readInspection } from '../src/cad-inspection-read.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { CadLocalResultStore } from '../src/cad-local-result-store.ts'
import { stemVersion } from '../src/cad-part-version.ts'
import { stemInspection, stemManifest } from '../src/cad-stem-manifest.ts'

const sessionId = 'inspection/surface'
const drawingId = '71b2e9fc-9ab4-4c30-87ab-665d0eab40f2'
const versionId = '2677c386-8414-4659-a11e-afe289db217b'
const dimensionId = 'segment-2-roughness'
const characteristicId = drawingId + '/' + dimensionId
const original = '外圆 Ra 1.6，要求去除材料'
const slot = { width: 8, totalLength: 36, depth: 4, offset: 20, face: 'front' }
const dwg = Buffer.from(('AC1015' + versionId).padEnd(1200))

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'halv-surface-inspection-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

function store() {
  return new CadLocalResultStore(join(root, 'archive'), root)
}

function read() {
  return readInspection({ action: 'inspection-read', sessionId, jobId: versionId }, store())
}

// Synthetic converter rows use the printed TEXT and its baseline, independent of the inspection reader.
function observations(drawing: ReturnType<typeof parseLocalDrawing>) {
  const dimensions = drawing.entities.filter(entity =>
    entity.type === 'linear_dimension' || entity.type === 'radius_dimension' || entity.type === 'surface_finish')
  return dimensions.map((entity, index) => {
    if (entity.type !== 'surface_finish') {
      return { dimensionId: entity.id, handle: (256 + index).toString(16), value: entity.expected, anchor: entity.base }
    }
    const text = entity.id === dimensionId ? 'Ra 1.6' : 'Rz 0.000001'
    const handle = entity.id === dimensionId ? '0A71' : '0A72'
    const { base, height } = entity
    const x = base[0] + (2.4 + 2 / Math.sqrt(3) + text.length * 0.4) * height
    const y = base[1] + 3 * height
    return { dimensionId: entity.id, handle, value: Number(text.split(' ')[1]), anchor: [x, y] }
  }).toReversed()
}

function stemSheet(withFinish = true) {
  const stem = stemVersion.parse({ drawingId, parentId: drawingId, recipe: {
    units: 'mm', segments: [
      { diameter: 30, length: 50, ...(withFinish && {
        roughness: { parameter: 'Rz', value: 0.000001, unit: 'μm' },
      }) },
      { diameter: 40, length: 90, slot, ...(withFinish && {
        roughness: { parameter: 'Ra', value: 1.6, unit: 'μm', removal: 'required', original },
      }) },
      { diameter: 24, length: 40 },
    ],
  } })
  const drawing = parseLocalDrawing(JSON.stringify(stemManifest(stem.recipe, drawingId)))
  const inspection = { ...stemInspection(stem.recipe, drawingId), versionId, parentId: drawingId }
  return { versionId, stem, drawing, inspection, dimensions: observations(drawing) }
}

function finishFixture() {
  const sheet = stemSheet()
  const symbol = sheet.drawing.entities.find(row => row.id === dimensionId)
  const item = sheet.inspection.characteristics.find(row => row.dimensionId === dimensionId)
  const reading = sheet.dimensions.find(row => row.dimensionId === dimensionId)
  if (symbol?.type !== 'surface_finish' || !item || !reading) throw new Error('Missing segment 2 surface finish')
  return { sheet, symbol, item, reading }
}

type ReportMode = 'verified' | 'missing' | 'null' | 'unhashed' | 'legacy'

// Hash the exact fixture bytes, including deliberate edits, so semantic checks run after digest validation.
async function save(source: ReturnType<typeof stemSheet>, mode: ReportMode = 'verified') {
  const folder = await mkdtemp(join(root, 'HALV-CAD-'))
  const dwgPath = join(folder, '阀杆.dwg')
  const { dimensions, ...sheet } = source
  const report = { schemaVersion: 1, dwgSha256: createHash('sha256').update(dwg).digest('hex'), dimensions }
  const cadReadback = mode === 'null' ? null : report
  const hasReport = mode !== 'missing' && mode !== 'legacy'
  const hashed = mode !== 'unhashed' && mode !== 'legacy'
  const bytes = Buffer.from(JSON.stringify({ ...sheet, ...(hasReport && { cadReadback }) }))
  await writeFile(dwgPath, dwg)
  await writeFile(join(folder, '图纸特性.json'), bytes)
  await store().save(sessionId, {
    jobId: versionId, summary: '阀杆外圆检验', dwgPath, stem: sheet.stem,
    ...(hashed && { featureHash: createHash('sha256').update(bytes).digest('hex') }),
  })
}

it('reads Ra and Rz TEXT in μm with one shaft position, independent of the slot dimensions in mm', async () => {
  const { sheet, symbol, reading } = finishFixture()
  expect(symbol).toMatchObject({ targetId: 'stem-profile', edgeIndex: 2, removal: 'required', unit: 'μm' })
  await save(sheet)
  const saved = await read()
  const ra = saved.characteristics.find(row => row.dimensionId === dimensionId)
  expect(ra).toMatchObject({
    id: characteristicId, name: '轴段 2 外圆粗糙度 Ra', featureId: 'segment-2', views: ['主视图'],
    nominal: 1.6, unit: 'μm', reference: false, lowerLimit: null, upperLimit: null,
    source: { path: 'stem.segments[1].roughness.value', original },
    readback: { handle: '0A71', value: 1.6, anchor: reading.anchor },
  })
  expect(ra?.positions).toEqual([{ id: characteristicId + '/segment-2', instanceId: 'segment-2', label: '轴段 2' }])
  expect(saved.characteristics.find(row => row.dimensionId === 'segment-1-roughness')).toMatchObject({
    name: '轴段 1 外圆粗糙度 Rz', unit: 'μm', nominal: 0.000001, readback: { handle: '0A72', value: 0.000001 },
  })
  expect(saved.characteristics.find(row => row.dimensionId === 'stem-detail-2-slot-radius-dimension')).toMatchObject({
    unit: 'mm', nominal: 4, reference: true, positions: [], readback: { value: 4 },
  })
})

it.each(['mm', 'µm'] as const)('rejects a roughness characteristic with the wrong unit %s', async (unit) => {
  const { sheet, item } = finishFixture()
  Object.assign(item, { unit })
  await save(sheet)
  await expect(read()).rejects.toThrow(/粗糙度/u)
})

it('rejects a surface symbol stored in millimetres even when the inspection unit is μm', async () => {
  const { sheet, symbol } = finishFixture()
  Object.assign(symbol, { unit: 'mm' })
  await save(sheet)
  await expect(read()).rejects.toThrow(/μm|粗糙度/u)
})

it.each(['missing', 'null', 'unhashed'] as const)('rejects a %s report for a stem with finishes', async (mode) => {
  await save(stemSheet(), mode)
  await expect(read()).rejects.toThrow(/粗糙度.*回读/u)
})

it('rejects a report containing every native dimension but missing one finish TEXT', async () => {
  const sheet = stemSheet()
  sheet.dimensions = sheet.dimensions.filter(row => row.dimensionId !== dimensionId)
  await save(sheet)
  await expect(read()).rejects.toThrow(/回读尺寸数量/u)
})

it('rejects an earlier TEXT value and identifies the mismatch in micrometres', async () => {
  const { sheet, reading } = finishFixture()
  reading.value = 3.2
  await save(sheet)
  await expect(read()).rejects.toThrow(/segment-2-roughness.*3\.2 μm.*1\.6 μm/u)
})

it('rejects the leader elbow in place of the estimated TEXT centre', async () => {
  const { sheet, symbol, reading } = finishFixture()
  reading.anchor = symbol.base
  await save(sheet)
  await expect(read()).rejects.toThrow(/粗糙度.*回读位置/u)
})

it.each([
  { featureId: 'segment-1' },
  { source: { path: 'stem.segments[0].roughness.value', original, status: '取样方向、评定条件待工程复核' } },
  { positions: [] },
  { positions: [{ id: characteristicId + '/segment-2', instanceId: 'segment-1' }] },
  { positions: [{ id: characteristicId + '/segment-2', instanceId: 'segment-2' },
    { id: characteristicId + '/extra', instanceId: 'segment-2' }] },
])('rejects a mismatched shaft or measurement position %o', async (changes) => {
  const { sheet, item } = finishFixture()
  Object.assign(item, changes)
  await save(sheet)
  await expect(read()).rejects.toThrow(/粗糙度.*轴段/u)
})

it('rejects a leader moved onto another valid outer edge at the same text location', async () => {
  const { sheet, symbol } = finishFixture()
  symbol.edgeIndex = 0
  symbol.point = [25, 15]
  await save(sheet)
  await expect(read()).rejects.toThrow(/粗糙度.*轴段/u)
})

it('rejects a changed removal symbol even when the printed Ra value and anchor match', async () => {
  const { sheet, symbol } = finishFixture()
  symbol.removal = 'prohibited'
  await save(sheet)
  await expect(read()).rejects.toThrow(/粗糙度.*轴段/u)
})

it.each(['legacy', 'verified'] as const)('keeps shaft and slot positions on a %s pre-finish drawing', async (mode) => {
  await save(stemSheet(false), mode)
  const saved = await read()
  expect(saved.characteristics.some(row => row.dimensionId.endsWith('-roughness'))).toBe(false)
  expect(saved.characteristics.find(row => row.dimensionId === 'segment-2-diameter')).toMatchObject({
    nominal: 40, unit: 'mm', positions: [{ instanceId: 'segment-2' }],
    readback: mode === 'legacy' ? null : { value: 40 },
  })
  expect(saved.characteristics.find(row => row.dimensionId === 'stem-detail-2-slot-width-dimension')).toMatchObject({
    nominal: 8, unit: 'mm', positions: [{ instanceId: 'stem-detail-2-slot' }],
    readback: mode === 'legacy' ? null : { value: 8 },
  })
})
