import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { auditAnnotations } from '../src/cad-audit-annotations.ts'
import { auditBalloonCandidates } from '../src/cad-audit-balloons.ts'
import { auditCandidateLinks } from '../src/cad-audit-links.ts'
import { readDrawingAudit } from '../src/cad-audit-read.ts'
import { frameAnnotation } from '../src/cad-balloon-frame.ts'
import { flangeBatches, missingFlangeDimensions } from '../src/cad-flange.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, flangeRecipe, type FlangeVersion } from '../src/cad-flange-manifest.ts'
import { reviseFlange } from '../src/cad-flange-revision.ts'
import { readInspection } from '../src/cad-inspection-read.ts'
import { parseLocalDrawing, type LocalCadChannel } from '../src/cad-local-drawing.ts'
import { resolvePart } from '../src/cad-part-version.ts'
import { readbackSchema } from '../src/cad-readback.ts'

const jobId = '55b08e4f-8305-4ebc-a3af-e08945181154'
const requestId = '4985db6a-23bc-4b5d-8816-d14a27837f15'
const sessionId = 'S03'
const dimensionId = 'position-dimension'
const face = { label: 'A', feature: 'front' } as const
const axis = { label: 'B', feature: 'boreAxis' } as const
const pin = { label: 'C', feature: 'holeAxis', groupId: 'g2' } as const
const position = { groupId: 'g1', tolerance: 0.1, datums: [face, axis], original: 'G1 位置度Ø0.10 A-B' }
const base = {
  units: 'mm', outerDiameter: 200, boreDiameter: 100, pitchDiameter: 150, holeDiameter: 18,
  holeCount: 4, startAngleDegrees: 0, direction: 'counterclockwise', thickness: 24,
} as const
const g2 = { id: 'g2', holeCount: 1, holeDiameter: 8, pitchDiameter: 150, startAngleDegrees: 45, direction: base.direction }
const g3 = { ...g2, id: 'g3', holeCount: 2, startAngleDegrees: 135 }
const flange: FlangeVersion = { drawingId: jobId, recipe: {
  ...base, additionalGroups: [g2, g3], flatness: { face: 'front', tolerance: 0.1 }, position,
} }
const draw = (version: FlangeVersion) => parseLocalDrawing(JSON.stringify(flangeManifest(version)))
const hash = (data: string) => createHash('sha256').update(data).digest('hex')

it('受控组与独立定位孔的归属、厚度、基准代号和公差带都须明确', () => {
  const missing = { ...base, position, thickness: undefined }
  expect(missingFlangeDimensions(missing)).toEqual(['thickness'])
  expect(() => flangeBatches(missing, 4)).toThrow('净厚')
  for (const fields of [{ groupId: 'g4' }, { tolerance: 0 }, { tolerance: 1e-7 }, { tolerance: 1e7 }, { original: ' ' },
    { datums: [] }, { datums: [{ ...axis, label: 'B1' }] }, { datums: [face, { ...axis, label: 'A' }] },
    { datums: [face, { label: 'B', feature: 'back' }] }, { datums: [axis, { label: 'O', feature: 'outerAxis' }] },
    { datums: [{ ...face, groupId: 'g2' }] }, { datums: [{ ...pin, groupId: 'g3' }] }, { groupId: 'g2', datums: [pin] },
  ]) expect(flangeRecipe.safeParse({ ...flange.recipe, position: { ...position, ...fields } }).success).toBe(false)
  expect(() => flangeRecipe.parse({ ...base, position, kind: 'blind', boreDiameter: 0 })).toThrow('内孔轴线')
  expect(() => flangeRecipe.parse({ ...flange.recipe, position: { ...position, datums: [pin] },
    additionalGroups: [{ ...g2, counterbore: { diameter: 12, depth: 4, face: 'front' } }],
  })).toThrow('单孔通孔')
})

it('IPC 改公差、换序、换组、删除与保留原注法，保留同一张图的独立平面度', async () => {
  const channel = { draw: vi.fn<LocalCadChannel['draw']>(), attach: vi.fn() }
  async function revise(changes: object) {
    await reviseFlange({ action: 'flange-revise', sessionId, jobId, requestId, holeCount: 4, ...changes },
      channel, [{ skillId: 'omnicad-drafting', name: '制图', description: '', enabled: true }])
    const input: unknown = JSON.parse(channel.draw.mock.calls.at(-1)![0])
    const version = (await resolvePart(input, sessionId, requestId, async () => ({ flange }))).flange!
    const drawing = draw(version)
    const { characteristics } = flangeInspection(requestId, version, drawing)
    const item = characteristics.find(row => row.dimensionId === dimensionId)
    return { version, drawing, item, characteristics }
  }
  await expect(revise({})).rejects.toThrow('法兰参数与原图相同')
  const kept = await revise({ thickness: 25 })
  expect(kept.version.recipe.position).toEqual(position)
  const reordered = await revise({ position: { groupId: 'g1', tolerance: 0.08, datums: [axis, face] } })
  expect(reordered.item).toMatchObject({ id: jobId + '/position.tolerance', source: { original: position.original },
    statement: 'G1 孔组位置度 Ø0.08 mm · B 内孔轴线 · A 基体正面', nominal: 0.08, positions: kept.item?.positions })
  const moved = await revise({ position: { groupId: 'g3', tolerance: 0.05, datums: [face, axis, pin] } })
  const id = jobId + '/g3/position.tolerance'
  const holes = moved.characteristics.find(row => row.dimensionId === 'g3-hole-dimension')!.instanceIds
  expect(moved.item).toMatchObject({ id, featureId: 'g3-holes', lowerLimit: null, upperLimit: null,
    statement: 'G3 孔组位置度 Ø0.05 mm · A 基体正面 · B 内孔轴线 · C G2 定位孔轴线',
    positions: holes.map(instanceId => ({ id: id + '/' + instanceId, instanceId })) })
  expect(moved.item!.entityIds).toContain('g2-hole-dimension')
  expect(moved.item!.entityIds).not.toContain('hole-dimension')
  const cleared = await revise({ position: null })
  expect(cleared.item).toBeUndefined()
  expect(cleared.drawing.entities.some(row => row.id?.startsWith('position-'))).toBe(false)
  expect(cleared.version.recipe.flatness).toEqual(flange.recipe.flatness)
  await expect(revise({ position: { ...position, original: '改写原文' } })).rejects.toThrow('原注法')
  await expect(revise({ additionalGroups: [g2], position: moved.version.recipe.position })).rejects.toThrow('受控孔组')
})

function fixture() {
  const drawing = draw(flange)
  const inspection = flangeInspection(jobId, flange, drawing)
  const item = inspection.characteristics.find(row => row.dimensionId === dimensionId)!
  const dimensions = drawing.entities.flatMap((row, index) => {
    const handle = (256 + index).toString(16)
    if (row.type === 'feature_control_frame') {
      return [{ dimensionId: row.id, handle, value: 0.1, anchor: frameAnnotation(row).label.at }]
    }
    if (row.type !== 'linear_dimension' && row.type !== 'angular_dimension') return []
    return [{ dimensionId: row.id, handle, value: row.expected, anchor: row.base }]
  })
  const readback = readbackSchema.parse({ schemaVersion: 1, dwgSha256: hash('DWG'), dimensions })
  const reading = readback.dimensions.find(row => row.dimensionId === dimensionId)!
  const sheet = { versionId: jobId, flange, inspection, drawing: { ...drawing, drawing_id: jobId } }
  const snapshot = { bytes: Buffer.alloc(0), sheet, drawing, readback }
  return { snapshot, item, reading }
}

it('重开由同版 DWG 公差数值格定位逐孔测点，拒绝同值串格、换测点或缺回读', async () => {
  const { snapshot, item, reading } = fixture()
  const root = await mkdtemp(join(tmpdir(), 'halv-position-'))
  const dwgPath = join(root, 'S03.dwg')
  const request = { action: 'inspection-read', sessionId, jobId }
  async function saved(cadReadback: typeof snapshot.readback | null) {
    const bytes = JSON.stringify({ ...snapshot.sheet, cadReadback })
    await writeFile(join(root, '图纸特性.json'), bytes)
    return { read: async () => ({ jobId, flange, dwgPath, summary: 'S03', featureHash: hash(bytes) }) }
  }
  try {
    await writeFile(dwgPath, 'DWG')
    const store = await saved(snapshot.readback)
    const sheet = await readInspection(request, store)
    const target = sheet.characteristics.find(row => row.dimensionId === dimensionId)!
    const diameter = sheet.characteristics.find(row => row.dimensionId === 'hole-dimension')!
    expect(target.positions.map(({ holeId, projections }) => ({ holeId, projections }))).toEqual(
      diameter.positions.map(({ holeId, projections }) => ({ holeId, projections })))
    const review = await readDrawingAudit({ ...request, action: 'audit-read' }, store, root)
    expect(review.notes.join('')).toContain(item.statement + ' · 端视图 · DWG 文字句柄 ' + reading.handle)
    expect(review.issues).toEqual([])
    await expect(readInspection(request, await saved(null))).rejects.toThrow('回读')
    const anchor = reading.anchor
    reading.anchor = snapshot.readback.dimensions.find(row => row.dimensionId === 'flatness-dimension')!.anchor
    await expect(readInspection(request, await saved(snapshot.readback))).rejects.toThrow('数值格')
    reading.anchor = anchor
    reading.value += 1e-10
    await expect(readInspection(request, await saved(snapshot.readback))).rejects.toThrow('回读值')
    reading.value = 0.1
    item.positions.reverse()
    await expect(readInspection(request, await saved(snapshot.readback))).rejects.toThrow('位置度')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('MY05 按原图核对基准顺序、引线和测点，MY08 区分独立文字和矛盾候选', () => {
  const { snapshot, item, reading } = fixture()
  function candidate(extra: object[]) {
    const { candidates } = auditBalloonCandidates({
      mcad: { pmi: { ok: true, layout: 'Model', balloons: extra } }, dim_anomalies: [],
    })
    return auditCandidateLinks(snapshot, new Map([[dimensionId, item]]), candidates)
  }
  const text = { source: 'TEXT', source_handle: reading.handle, layer: 'DIMENSIONS', xy: reading.anchor,
    raw_callout: 'Ø0.1', nominal: 0.1, unit: 'mm' }
  expect(candidate([]).verifiedText[0]).toContain(item.statement)
  expect(candidate([text]).issues).toEqual([])
  for (const patch of [{ raw_callout: '0.1' }, { source_handle: 'FF' }, { source: 'DIMENSION' }, { nominal: 0.01 }]) {
    expect(candidate([{ ...text, ...patch }]).issues).toMatchObject([{ title: 'G1 孔组位置度 · 气泡待核' }])
  }
  const { drawing } = snapshot
  drawing.entities.reverse()
  expect(auditAnnotations(snapshot)).toEqual([])
  const frame = drawing.entities.find(row => row.id === dimensionId)
  if (frame?.type !== 'feature_control_frame') throw new Error('缺少位置度框')
  frame.cells.splice(2, 2, ...frame.cells.slice(2).reverse())
  expect(candidate([]).issues[0]?.detail).toContain('基准顺序')
  item.positions.pop()
  const issues = auditAnnotations(snapshot)
  expect(issues).toHaveLength(1)
  expect(issues[0]?.detail).toContain('基准顺序')
  expect(issues[0]?.detail).toContain('测点')
  expect(issues[0]?.location).toContain('句柄 ' + reading.handle)
  expect(() => flangeInspection(jobId, flange, drawing)).toThrow('位置度')
})
