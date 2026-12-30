/** B102 用发布目录中的真实检验清单核对归档内容，模拟转换器的 DWG 回读。 */
import { createHash } from 'node:crypto'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { z } from 'zod'
import { buildArchiveInspection, serializeArchiveInspection } from '../src/cad-archive-inspection.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, flangeVersion } from '../src/cad-flange-manifest.ts'
import { readInspection } from '../src/cad-inspection-read.ts'
import type { LocalDrawingFiles } from '../src/cad-local-delivery.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { measurementDesign, measurementDesignOf } from '../src/cad-measurement-contract.ts'
import { stemVersion } from '../src/cad-part-version.ts'
import { stemInspection, stemManifest } from '../src/cad-stem-manifest.ts'
import { stemModel } from '../src/cad-stem-model.ts'
import { stemDetailViews } from '../src/cad-stem-views.ts'

const drawingId = '6de31263-2a85-4d41-affc-2618259e944d'
const jobId = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
const dwg = 'AC1015'.padEnd(1200)
const hole = {
  form: 'B', diameter: 2.5, outerDiameter: 8, seatDiameter: 6.3, depth: 7, tipDepth: 0.75,
  original: '两端 B 型中心孔，原始工单备注',
}
const archive = z.strictObject({
  schemaVersion: z.literal(1), jobId: z.literal(jobId), parentId: z.literal(drawingId),
  items: z.array(z.strictObject({
    itemId: z.string(), design: measurementDesign.omit({ positionLabel: true }),
    positions: z.array(z.strictObject({ id: z.string(), label: z.string() })).min(1),
  })).min(1),
})
let root: string

beforeEach(async () => { root = await realpath(await mkdtemp(join(tmpdir(), 'halv-archive-inspection-'))) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

function digest(text: string) {
  return createHash('sha256').update(text).digest('hex')
}

function stemSheet() {
  const stem = stemVersion.parse({ drawingId, parentId: drawingId, recipe: { units: 'mm', segments: [
    { length: 50, diameter: 20, centerHole: hole }, { length: 70, diameter: 30, centerHole: hole },
  ] } })
  const drawing = parseLocalDrawing(JSON.stringify(stemManifest(stem.recipe, drawingId)))
  const inspection = { ...stemInspection(stem.recipe, drawingId), versionId: jobId, parentId: drawingId }
  const dimensions = drawing.entities.flatMap((entity, index) => {
    if (entity.type !== 'linear_dimension' || !entity.id || !entity.expected) return []
    return [{ dimensionId: entity.id, handle: (106 + index).toString(16), value: entity.expected + 2e-10, anchor: entity.base }]
  }).reverse()
  const cadReadback = { schemaVersion: 1, dwgSha256: digest(dwg), dimensions }
  return { versionId: jobId, stem, drawing, inspection, cadReadback }
}

function flangeSheet() {
  const flange = flangeVersion.parse({ drawingId, parentId: drawingId, recipe: {
    units: 'mm', outerDiameter: 200, boreDiameter: 100, pitchDiameter: 150, holeDiameter: 18,
    holeCount: 4, startAngleDegrees: 0, direction: 'counterclockwise', thickness: 24,
    counterbore: { diameter: 28, depth: 6, face: 'front' },
  } })
  const drawing = parseLocalDrawing(JSON.stringify(flangeManifest(flange)))
  return { versionId: jobId, flange, drawing, inspection: flangeInspection(jobId, flange, drawing) }
}

async function publish(sheet: Pick<LocalDrawingFiles, 'flange' | 'stem'> & {
  versionId: string
  drawing: unknown
  inspection?: unknown
  cadReadback?: unknown
}): Promise<LocalDrawingFiles> {
  const dwgPath = join(root, '零件.dwg')
  const json = JSON.stringify(sheet)
  await writeFile(dwgPath, dwg)
  await writeFile(join(root, '图纸特性.json'), json)
  return { dwgPath, featureHash: digest(json), ...(sheet.stem && { stem: sheet.stem }),
    ...(sheet.flange && { flange: sheet.flange }) }
}

async function archived(files: LocalDrawingFiles) {
  const json = await buildArchiveInspection(jobId, files)
  if (!json) throw new Error('缺少检验附件')
  return archive.parse(JSON.parse(json)).items
}

function readFlange(files: LocalDrawingFiles) {
  return readInspection({ action: 'inspection-read', sessionId: 'B102', jobId }, {
    read: async () => ({ ...files, jobId, summary: '法兰' }),
  })
}

it('普通图和仅有制图要求的旧图省略附件', async () => {
  const dwgPath = join(root, '普通图.dwg')
  await expect(buildArchiveInspection(jobId, { dwgPath })).resolves.toBeUndefined()
  await expect(buildArchiveInspection(jobId, { dwgPath, featureHash: digest('制图要求') })).resolves.toBeUndefined()
})

it('同值的两端中心孔各保留五个独立标注和原始精度，排除参考总长及工单原文', async () => {
  const source = stemSheet()
  const files = await publish(source)
  const items = await archived(files)
  expect(items.some(row => row.design.dimensionId === 'total-length')).toBe(false)
  expect(JSON.stringify(items)).not.toContain(hole.original)
  const centers = items.filter(row => row.design.featureId.endsWith('-centerHole'))
  expect(new Set(centers.map(row => row.design.handle)).size).toBe(10)
  for (const featureId of ['stem-detail-1-centerHole', 'stem-detail-2-centerHole']) {
    const end = centers.filter(row => row.design.featureId === featureId)
    expect(end).toHaveLength(5)
    for (const { itemId, design, positions } of end) {
      const reading = source.cadReadback.dimensions.find(row => row.dimensionId === design.dimensionId)
      expect(design).toMatchObject({ drawingId, part: 'stem', handle: reading?.handle, cadValue: reading?.value })
      const label = source.inspection.features.find(item => item.id === featureId)?.name
      expect(positions).toEqual([{ id: itemId + '/' + featureId, label }])
    }
  }
})

it('法兰端视与剖视共用一个特性，按测点还原实测设计并保留旧版空回读', async () => {
  const files = await publish(flangeSheet())
  const items = await archived(files)
  const sheet = await readFlange(files)
  expect(items.map(row => row.itemId)).toEqual(sheet.characteristics.map(item => item.id))
  const depth = items.find(row => row.design.dimensionId === 'counterbore-depth-dimension')
  expect(depth?.positions.map(point => point.label)).toEqual(['沉孔 1', '沉孔 2', '沉孔 3', '沉孔 4'])
  expect(depth?.design).toMatchObject({ handle: null, cadValue: null })
  for (const item of sheet.characteristics) {
    const row = items.find(entry => entry.itemId === item.id)
    if (!row) throw new Error('归档遗漏检验特性')
    expect(row.positions.map(point => point.id)).toEqual(item.positions.map(point => point.id))
    for (const [index, point] of item.positions.entries()) {
      expect({ ...row.design, positionLabel: row.positions[index]?.label }).toEqual(measurementDesignOf(sheet, item, point))
    }
  }
})

it('检验图缺少摘要、已发布清单或检验快照时中止归档', async () => {
  const { flange, drawing, versionId } = flangeSheet()
  const files = await publish({ flange, drawing, versionId })
  expect((await readFlange(files)).characteristics).toHaveLength(7)
  await expect(buildArchiveInspection(jobId, { dwgPath: files.dwgPath, flange })).rejects.toThrow('摘要')
  await expect(buildArchiveInspection(jobId, files)).rejects.toThrow('缺少归档检验清单')
  await rm(join(root, '图纸特性.json'))
  await expect(buildArchiveInspection(jobId, files)).rejects.toThrow('归档检验清单')
})

it('拒绝错版、替换 DWG 或发布后互换同值两端的合法句柄', async () => {
  const source = stemSheet()
  const files = await publish(source)
  await expect(buildArchiveInspection(drawingId, files)).rejects.toThrow('归档检验清单')
  await writeFile(files.dwgPath, dwg + 'changed')
  await expect(buildArchiveInspection(jobId, files)).rejects.toThrow('归档检验清单')
  const [left, right] = source.cadReadback.dimensions.filter(row => row.dimensionId.endsWith('-centerHole-diameter-dimension'))
  if (!left || !right) throw new Error('缺少两端小径回读')
  const handle = left.handle
  left.handle = right.handle
  right.handle = handle
  await publish(source)
  await expect(buildArchiveInspection(jobId, files)).rejects.toThrow('归档检验清单')
})

it('两端中心孔可回读旧版保护锥间距，单端错移仍拒绝归档', async () => {
  const source = stemSheet()
  const views = stemDetailViews(stemModel(source.stem.recipe), 2)
  const shared = source.drawing.entities.filter(row => !row.id?.includes('-centerHole-'))
  const entities = [...shared, ...views.flatMap(view => view.entities)]
  source.drawing = parseLocalDrawing(JSON.stringify({ ...source.drawing, entities }))
  for (const entity of source.drawing.entities) {
    if (entity.type !== 'linear_dimension') continue
    const reading = source.cadReadback.dimensions.find(row => row.dimensionId === entity.id)
    if (reading) reading.anchor = entity.base
  }
  const outer = source.drawing.entities.find(row => row.id === 'stem-detail-1-centerHole-outerDiameter-dimension')
  if (outer?.type !== 'linear_dimension') throw new Error('缺少保护锥大径')
  expect(outer.start[0] - outer.base[0]).toBe(20)
  const items = await archived(await publish(source))
  expect(items.filter(row => row.design.featureId.endsWith('-centerHole'))).toHaveLength(10)
  outer.base[0] -= 1
  await expect(buildArchiveInspection(jobId, await publish(source))).rejects.toThrow('中心孔轮廓')
})

it('即使清单摘要匹配也拒绝整端中心孔检验项缺失', async () => {
  const source = stemSheet()
  const { inspection } = source
  inspection.characteristics = inspection.characteristics.filter(item => item.featureId !== 'stem-detail-2-centerHole')
  await expect(buildArchiveInspection(jobId, await publish(source))).rejects.toThrow('中心孔检验特性')
})

const holeId = drawingId + '/holeDiameter'
it.each([
  ['重复测点', [holeId + '/1', holeId + '/1']],
  ['异项测点', [drawingId + '/pitchDiameter/group']],
  ['空测点', []],
  ['测点超长', [holeId + '/' + 'a'.repeat(512)]],
  ['空测点后缀', [holeId + '/']],
  ['空字符', [holeId + '/1\0']],
] as const)('拒绝%s', async (_, ids) => {
  const source = flangeSheet()
  const item = source.inspection.characteristics.find(row => row.id === holeId)
  const first = item?.positions[0]
  if (!item || !first?.instanceId) throw new Error('缺少孔径测点')
  const instanceId = first.instanceId
  item.positions = ids.map(id => ({ id, instanceId }))
  await expect(buildArchiveInspection(jobId, await publish(source))).rejects.toThrow('测点关联无效')
})

it('拒绝两个特性引用同一标注', async () => {
  const source = flangeSheet()
  const { characteristics } = source.inspection
  const item = characteristics.find(row => row.featureId === 'body')
  if (!item) throw new Error('缺少本体厚度')
  const id = item.id + '-copy'
  characteristics.push({ ...item, id, positions: [{ id: id + '/group', instanceId: null }] })
  await expect(buildArchiveInspection(jobId, await publish(source))).rejects.toThrow('测点关联无效')
})

it('归档前拒绝仅保留厚度的残缺图版', async () => {
  const source = flangeSheet()
  source.inspection.characteristics = source.inspection.characteristics.filter(row => row.featureId === 'body')
  await expect(buildArchiveInspection(jobId, await publish(source))).rejects.toThrow('检验特性数量')
})

it('允许 8192 个测点，按 UTF-8 字节限制附件并拦截超量测点', async () => {
  const sheet = await readFlange(await publish(flangeSheet()))
  const item = sheet.characteristics.find(row => row.featureId === 'body')
  if (!item) throw new Error('缺少本体厚度')
  sheet.characteristics = [item]
  const encode = () => serializeArchiveInspection(sheet, drawingId)
  item.positions = Array.from({ length: 8192 }, (_, index) => ({
    id: item.id + '/' + String(index), instanceId: null, label: '厚度',
  }))
  expect(archive.parse(JSON.parse(encode())).items[0]?.positions).toHaveLength(8192)
  for (const point of item.positions) point.label = '厚'.repeat(360)
  expect(encode).toThrow('8 MiB')
  item.positions.push({ id: item.id + '/extra', instanceId: null, label: '厚度' })
  expect(encode).toThrow('测点数量')
})
