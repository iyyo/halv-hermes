import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { readDrawingAudit } from '../src/cad-audit-read.ts'
import { flangeBatches, missingFlangeDimensions } from '../src/cad-flange.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, flangeRecipe, type FlangeVersion } from '../src/cad-flange-manifest.ts'
import { reviseFlange } from '../src/cad-flange-revision.ts'
import { readInspection } from '../src/cad-inspection-read.ts'
import { parseLocalDrawing, type LocalCadChannel } from '../src/cad-local-drawing.ts'
import { localResultView } from '../src/cad-local-result-store.ts'
import { resolvePart } from '../src/cad-part-version.ts'

const jobId = '55b08e4f-8305-4ebc-a3af-e08945181154'
const requestId = '4985db6a-23bc-4b5d-8816-d14a27837f15'
const sessionId = 'S03'
const flatness = { face: 'front', tolerance: 0.02, original: '基体正面平面度0.020 mm' } as const
const base = {
  units: 'mm', outerDiameter: 200, boreDiameter: 100, pitchDiameter: 150, holeDiameter: 18,
  holeCount: 4, startAngleDegrees: 0, direction: 'counterclockwise', thickness: 24,
} as const
const flange: FlangeVersion = { drawingId: jobId, recipe: { ...base, flatness } }
const draw = (version: FlangeVersion) => parseLocalDrawing(JSON.stringify(flangeManifest(version)))

it('平面度只接受带全剖的明确基体端面和正数公差', () => {
  const missing = { ...flange.recipe, thickness: undefined }
  expect(missingFlangeDimensions(missing)).toEqual(['thickness'])
  expect(() => flangeBatches(missing, 4)).toThrow('基体净厚')
  expect(() => flangeRecipe.parse(missing)).toThrow('基体净厚')
  for (const change of [{ face: 'raised' }, { datum: 'A' }, { tolerance: 0 }, { tolerance: -1 },
    { tolerance: 1e-7 }, { tolerance: 1e7 }, { original: ' ' }]) {
    expect(flangeRecipe.safeParse({ ...base, flatness: { ...flatness, ...change } }).success).toBe(false)
  }
  expect(flangeRecipe.parse({ ...base, flatness: { ...flatness, tolerance: 1e-6 } }).flatness?.tolerance).toBe(1e-6)
})

it('从改图 IPC 修改数值、换面和删除，原文与同面的测点身份可追溯', async () => {
  const channel = { draw: vi.fn<LocalCadChannel['draw']>(), attach: vi.fn() }
  async function revise(changes: object) {
    await reviseFlange({ action: 'flange-revise', sessionId, jobId, requestId, holeCount: 4, ...changes },
      channel, [{ skillId: 'omnicad-drafting', name: '制图', description: '', enabled: true }])
    const input: unknown = JSON.parse(channel.draw.mock.calls.at(-1)![0])
    const version = (await resolvePart(input, sessionId, requestId, async () => ({ flange }))).flange!
    const drawing = draw(version)
    const inspection = flangeInspection(requestId, version, drawing)
    const item = inspection.characteristics.find(row => row.dimensionId === 'flatness-dimension')
    return { item, drawing }
  }
  const kept = await revise({ holeCount: 6 })
  const edited = await revise({ flatness: { face: 'front', tolerance: 0.01 } })
  expect(edited.item).toMatchObject({ id: jobId + '/flatness.front', nominal: 0.01, source: { original: flatness.original } })
  expect(edited.item?.positions).toEqual(kept.item?.positions)
  const moved = await revise({ flatness: { face: 'back', tolerance: 0.02 } })
  expect(moved.item?.positions).toEqual([{ id: jobId + '/flatness.back/group', instanceId: null }])
  expect(moved.item?.entityIds).toContain('section-back')
  expect(moved.item?.entityIds).not.toContain('section-front')
  const removed = await revise({ flatness: null })
  expect(removed.item).toBeUndefined()
  expect(removed.drawing).toEqual(draw({ drawingId: jobId, recipe: base }))
  await expect(revise({ flatness: { ...flatness, original: '改写原文' } })).rejects.toThrow('原注法')
})

it('同一张图不允许替换公差单元格、移动引线或移除设计参数后遗留形位框', () => {
  const drawing = draw(flange)
  const frame = drawing.entities.find(row => row.type === 'feature_control_frame')!
  const leader = drawing.entities.find(row => row.type === 'leader')!
  expect(frame.cells).toMatchObject([{ symbol: 'flatness' }, { value: '0.02' }])
  const inspect = () => flangeInspection(jobId, flange, drawing)
  frame.cells[1].value = '0.2'
  expect(inspect).toThrow('平面度')
  frame.cells[1].value = '0.02'
  leader.point[0] += 0.1
  expect(inspect).toThrow('平面度')
  expect(() => flangeInspection(jobId, { drawingId: jobId, recipe: base }, drawing)).toThrow('平面度')
})

it('重开 RF 图版须匹配 DWG 数值、文字中心和独立单测点，拒绝沿用旧面的特性', async () => {
  const version: FlangeVersion = { drawingId: jobId, recipe: {
    ...flange.recipe, raisedFace: { face: 'front', height: 2, diameter: 120 }, startAngleDegrees: 30,
  } }
  const drawing = draw(version)
  const inspection = flangeInspection(jobId, version, drawing)
  const frame = drawing.entities.find(item => item.type === 'feature_control_frame')!
  const [symbol, value] = frame.cells
  const anchor = [frame.insert[0] + symbol.width + value.width / 2, frame.insert[1] + frame.height / 2]
  const reading = { dimensionId: frame.id, value: 0.02, handle: 'F5', anchor }
  const dimensions = drawing.entities.filter(row => row.type === 'linear_dimension' || row.type === 'angular_dimension')
    .map((row, index) => ({ dimensionId: row.id, value: row.expected, handle: (256 + index).toString(16), anchor: row.base }))
  const root = await mkdtemp(join(tmpdir(), 'halv-flatness-'))
  const dwgPath = join(root, 'S03.dwg')
  const dwg = Buffer.from('S03')
  const hash = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')
  const cadReadback = { schemaVersion: 1, dwgSha256: hash(dwg), dimensions: [reading, ...dimensions] }
  async function saved(report: typeof cadReadback | null) {
    const bytes = JSON.stringify({ versionId: jobId, flange: version, drawing, inspection, cadReadback: report })
    await writeFile(join(root, '图纸特性.json'), bytes)
    return { jobId, flange: version, dwgPath, summary: 'S03', featureHash: hash(bytes) }
  }
  async function reopen(report: typeof cadReadback | null) {
    const record = await saved(report)
    return readInspection({ action: 'inspection-read', sessionId, jobId }, { read: async () => record })
  }
  try {
    await writeFile(dwgPath, dwg)
    const record = await saved(cadReadback)
    expect(localResultView(record)).toMatchObject({ hasAudit: true })
    expect(localResultView({ ...record, flange: { ...version, recipe: base } })).not.toHaveProperty('hasAudit')
    const request = { action: 'audit-read', sessionId, jobId }
    const local = await readDrawingAudit(request, { read: async () => record }, root)
    expect(local).toMatchObject({ completed: false, localOnly: true, issues: [] })
    expect(local.notes).toContain('基体正面平面度 0.02 mm · A-A 全剖 · DWG 文字句柄 F5')
    const missing = await saved(null)
    const review = await readDrawingAudit(request, { read: async () => missing }, root)
    expect(review.missingReadback).toBe(true)
    expect(review.notes.join('')).not.toContain('句柄')
    const item = inspection.characteristics.at(-1)!
    item.nominal = 0.2
    const mismatch = await saved(cadReadback)
    const result = await readDrawingAudit(request, { read: async () => mismatch }, root)
    expect(result.issues).toMatchObject([{ title: '基体平面度待核' }])
    expect(result.issues[0]?.location).toContain('句柄 F5')
    item.nominal = 0.02
    const sheet = await reopen(cadReadback)
    expect(sheet.characteristics.at(-1)).toMatchObject({
      name: '基体正面平面度', views: ['A-A 全剖'], lowerLimit: null, upperLimit: null,
      positions: [{ id: jobId + '/flatness.front/group', label: '基体正面平面度', instanceId: null }],
      readback: { value: 0.02, handle: 'F5', anchor },
    })
    await expect(reopen(null)).rejects.toThrow('回读')
    reading.value = 0.2
    await expect(reopen(cadReadback)).rejects.toThrow('回读值')
    reading.value = 0.0200000001
    await expect(reopen(cadReadback)).rejects.toThrow('回读值')
    reading.value = 0.02
    reading.anchor = frame.insert
    await expect(reopen(cadReadback)).rejects.toThrow('数值格')
    reading.anchor = anchor
    inspection.characteristics.at(-1)!.id = jobId + '/flatness.back'
    await expect(reopen(cadReadback)).rejects.toThrow('受控面')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
