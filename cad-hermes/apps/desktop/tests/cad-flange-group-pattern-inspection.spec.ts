/** 多组孔主组说明行在图元、分度圆要求和检验特性中须同版。 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, flangeVersion } from '../src/cad-flange-manifest.ts'
import { readInspection } from '../src/cad-inspection-read.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'

const note = 'primary-pattern-note'
const dwg = Buffer.from('B102 group pattern')

function sample(startAngleDegrees = 60, patterns = true) {
  const versionId = randomUUID()
  const flange = flangeVersion.parse({ drawingId: randomUUID(), parentId: randomUUID(), recipe: {
    units: 'mm', outerDiameter: 220, boreDiameter: 64, thickness: 24, holeCount: 6, holeDiameter: 14,
    pitchDiameter: 176, startAngleDegrees: 15, direction: 'clockwise',
    additionalGroups: [{ id: 'g7', holeCount: 4, holeDiameter: 10, pitchDiameter: 118,
      startAngleDegrees, direction: 'counterclockwise', blindHole: { face: 'back', depth: 10, tipDepth: 3 } }],
  } })
  const drawing = parseLocalDrawing(JSON.stringify(flangeManifest(flange, patterns)))
  const inspection = structuredClone(flangeInspection(versionId, flange, drawing))
  const pitch = drawing.requirements!.find(row => row.id === 'pitch')!
  const item = inspection.characteristics.find(row => row.requirementId === 'pitch')!
  const dimensions = drawing.entities.flatMap((entity, index) => entity.type === 'linear_dimension' || entity.type === 'angular_dimension'
    ? [{ dimensionId: entity.id, value: entity.expected, handle: (index + 1).toString(16), anchor: entity.base }] : [])
  const cadReadback = { schemaVersion: 1, dwgSha256: createHash('sha256').update(dwg).digest('hex'), dimensions }
  return { sheet: { versionId, flange, drawing, inspection, cadReadback }, pitch, item }
}

function legacy(startAngleDegrees?: number) {
  const data = sample(startAngleDegrees, false)
  const { sheet, pitch, item } = data
  sheet.drawing.entities = sheet.drawing.entities.filter(row => row.id !== note)
  pitch.entities = pitch.entities.filter(id => id !== note)
  item.entityIds = item.entityIds!.filter(id => id !== note)
  return data
}

async function read(sheet: ReturnType<typeof sample>['sheet']) {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'halv-group-pattern-')))
  try {
    const { flange, versionId: jobId } = sheet
    const dwgPath = join(folder, 'flange.dwg')
    const bytes = JSON.stringify(sheet)
    const featureHash = createHash('sha256').update(bytes).digest('hex')
    await writeFile(dwgPath, dwg)
    await writeFile(join(folder, '图纸特性.json'), bytes)
    return await readInspection({ action: 'inspection-read', sessionId: 'B102', jobId }, {
      read: async () => ({ jobId, flange, dwgPath, featureHash, summary: '多组孔' }),
    })
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

it('新图同时生成主组说明及两处关联，单独删掉说明时拒绝读取', async () => {
  const { sheet, pitch, item } = sample()
  expect(sheet.drawing.entities.filter(row => row.id === note)).toHaveLength(1)
  expect(pitch.entities).toContain(note)
  expect(item.entityIds).toContain(note)
  sheet.drawing.entities = sheet.drawing.entities.filter(row => row.id !== note)
  await expect(read(sheet)).rejects.toThrow(/引用了不存在的图元/u)
})

it('旧版按 ID 复核双组图，保留实际回读和逐孔测点', async () => {
  const { sheet } = legacy()
  sheet.drawing.entities.reverse()
  sheet.drawing.requirements!.reverse()
  const result = await read(sheet)
  expect(result.characteristics).toHaveLength(9)
  const depth = result.characteristics.find(row => row.dimensionId === 'g7-blind-depth-dimension')!
  const reading = sheet.cadReadback.dimensions.find(row => row.dimensionId === depth.dimensionId)
  expect({ dimensionId: depth.dimensionId, ...depth.readback }).toEqual(reading)
  expect(depth.positions).toHaveLength(4)
  expect(result.characteristics.find(row => row.dimensionId === 'pitch-dimension')?.positions).toHaveLength(1)
})

it('拒绝现行说明配旧要求及旧图元配现行检验清单', async () => {
  const { sheet, pitch, item } = sample(60, false)
  const entities = item.entityIds!
  pitch.entities = pitch.entities.filter(id => id !== note)
  item.entityIds = [...pitch.entities]
  await expect(read(sheet)).rejects.toThrow(/多组孔加工面/u)
  sheet.drawing.entities = sheet.drawing.entities.filter(row => row.id !== note)
  item.entityIds = entities
  await expect(read(sheet)).rejects.toThrow(/多组孔检验特性/u)
})

it('旧版拒绝同步删减分度圆关联、移动附加组说明及缺失测点', async () => {
  const { sheet, pitch, item } = legacy()
  pitch.entities = pitch.entities.filter(id => id !== 'pitch-circle')
  item.entityIds = [...pitch.entities]
  await expect(read(sheet)).rejects.toThrow(/多组孔加工面/u)
  const other = legacy().sheet
  const pattern = other.drawing.entities.find(row => row.id === 'g7-pattern-note')
  if (pattern?.type !== 'text') throw new Error('缺少附加组说明')
  pattern.insert[1] += 1
  await expect(read(other)).rejects.toThrow(/多组孔加工面/u)
  const missing = legacy().sheet
  missing.inspection.characteristics.find(row => row.requirementId === 'g7-blind-depth')!.positions.pop()
  await expect(read(missing)).rejects.toThrow(/多组孔检验特性/u)
})

it('A-A 偏切钻尖的后续布局须保留主组说明', async () => {
  await expect(read(legacy(17).sheet)).rejects.toThrow(/多组孔加工面/u)
})

it('旧版拒绝共用一个原生尺寸句柄', async () => {
  const { sheet } = legacy()
  const dimensions = sheet.cadReadback.dimensions
  dimensions[1]!.handle = dimensions[0]!.handle
  await expect(read(sheet)).rejects.toThrow(/句柄重复/u)
})
