/** MY05 主视图标注与同版检验数据的交叉核对。 */
import { expect, it } from 'vitest'
import { auditAnnotations } from '../src/cad-audit-annotations.ts'
import { auditBalloonCandidates } from '../src/cad-audit-balloons.ts'
import { auditCandidateLinks } from '../src/cad-audit-links.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { readbackSchema } from '../src/cad-readback.ts'
import { stemInspection, stemManifest, stemRecipe } from '../src/cad-stem-manifest.ts'
import { surfaceGeometry } from '../src/cad-surface-geometry.ts'

const drawingId = '637d462d-3061-40ec-a69b-a439544eb092'
const versionId = '55b08e4f-8305-4ebc-a3af-e08945181154'
const diameterId = 'segment-guide-diameter'
const finishId = 'segment-guide-roughness'
const datumId = 'stem-datum-design'
const recipe = stemRecipe.parse({
  units: 'mm', datums: { design: 'shoulder-1', measurement: 'right', assembly: 'left' },
  segments: [
    { length: 55.001, diameter: 30, chamfer: { size: 2, angleDegrees: 45 } },
    { id: 'guide', length: 90, diameter: 40, designation: 'k6',
      roughness: { parameter: 'Ra', value: 1.6, unit: 'μm', removal: 'required' } },
    { length: 40, diameter: 24, roughness: { parameter: 'Rz', value: 1.6, unit: 'μm' } },
  ],
})

function snapshot(input = recipe) {
  const drawing = parseLocalDrawing(JSON.stringify(stemManifest(input, drawingId)))
  const inspection = { ...stemInspection(input, drawingId), versionId, parentId: drawingId }
  const dimensions = drawing.entities.flatMap((entity, index) => {
    const row = { dimensionId: entity.id, handle: (256 + index).toString(16) }
    if (entity.type === 'surface_finish') {
      return [{ ...row, value: entity.value, anchor: surfaceGeometry(entity).anchor }]
    }
    if (entity.type === 'linear_dimension') return [{ ...row, value: entity.expected, anchor: entity.base }]
    return []
  })
  const readback = readbackSchema.parse({ schemaVersion: 1, dwgSha256: 'a'.repeat(64), dimensions })
  const sheet = {
    versionId, stem: { recipe: input, drawingId, parentId: drawingId }, inspection,
    drawing: {
      drawing_id: drawingId,
      entities: drawing.entities.map(({ id, type }) => ({ id, type })),
      requirements: drawing.requirements?.map(({ id }) => ({ id })),
    },
  }
  return { bytes: Buffer.alloc(0), sheet, drawing, readback }
}

function fixture() {
  const data = snapshot()
  const { characteristics, features } = data.sheet.inspection
  const diameter = characteristics.find(item => item.dimensionId === diameterId)
  const surface = characteristics.find(item => item.dimensionId === finishId)
  const symbol = data.drawing.entities.find(item => item.id === finishId)
  const note = data.drawing.entities.find(item => item.id === datumId)
  const stem = features.find(item => item.id === 'stem')
  const datum = stem && 'datums' in stem && stem.datums?.find(row => row.role === 'design')
  const reading = data.readback.dimensions.find(row => row.dimensionId === finishId)
  if (!diameter?.tolerance || !surface || symbol?.type !== 'surface_finish' || note?.type !== 'text' ||
      !datum || !reading) throw new Error('缺少阀杆主视图核对项')
  return { data, diameter, tolerance: diameter.tolerance, surface, symbol, note, datum, reading }
}

it('同值 Ra/Rz 按图元定位，基本尺寸回读独立于样例极限，三类基准可各自指定', () => {
  const { data, diameter } = fixture()
  expect(diameter.lowerLimit).toBeGreaterThan(diameter.nominal)
  data.readback.dimensions.reverse()
  data.sheet.inspection.characteristics.reverse()
  data.sheet.inspection.features.reverse()
  data.drawing.entities.reverse()
  const before = { ...structuredClone(data), bytes: Buffer.from(data.bytes) }
  const issues = auditAnnotations(data)
  expect(issues).toHaveLength(1)
  const { location, detail, ...summary } = issues[0] ?? {}
  expect(summary).toEqual({ category: 'review', title: '样例公差来源待核' })
  expect(location).toContain(diameterId)
  expect(detail).toContain('Ø40 k6')
  expect(data).toEqual(before)
})

function surfaceLinks(patch: Record<string, unknown> = {}) {
  const { data } = fixture()
  const labels = new Map(data.sheet.inspection.characteristics.filter(row => row.parameter === 'roughness')
    .map(item => [item.dimensionId, item]))
  const balloons = data.drawing.entities.flatMap((entity) => {
    if (entity.type !== 'surface_finish') return []
    const { text, insert } = surfaceGeometry(entity)
    return [{ category: 'roughness', layer: entity.layer, unit: 'um', nominal: entity.value, raw_callout: text,
      xy: insert, ...(entity.id === finishId && patch) }]
  })
  const { candidates } = auditBalloonCandidates({
    mcad: { pmi: { ok: true, layout: 'Model', balloons } }, dim_anomalies: [], dim_anomalies_total: 0,
  })
  return auditCandidateLinks(data, labels, candidates)
}

it('粗糙度候选按原文插入点关联，回读按文字中心核验，um 与 μm 均按微米读数', () => {
  expect(surfaceLinks().notes[0]).toContain('2 / 2')
  expect(surfaceLinks({ unit: 'μm' }).issues).toEqual([])
  const { reading } = fixture()
  expect(surfaceLinks({ source_handle: reading.handle, xy: reading.anchor }).notes[0]).toContain('1 / 2')
})

it.each([
  { raw_callout: 'Rz 1.6' }, { raw_callout: 'Ra 0.8' }, { unit: 'mm' }, { nominal: 0.8 }, { category: 'dimension' },
])('同值 Ra 与 Rz 仍逐段核验参数、单位和类别 %j', (patch) => {
  const result = surfaceLinks(patch)
  expect(result.notes[0]).toContain('1 / 2')
  expect(result.issues).toHaveLength(1)
  expect(result.issues[0]?.location).toContain(finishId)
})

it.each([
  { designation: 'K6' }, { lowerDeviation: 2 }, { upperDeviation: -0.018 },
  { lowerLimit: null }, { upperLimit: 40.008 }, { tolerance: null }, { unit: 'μm' },
  { statement: '轴段 2轴径 Ø40 h7 mm' }, { featureId: 'segment-1' },
])('轴径检验项与本版配合不符 %j', (patch) => {
  const { data, diameter } = fixture()
  Object.assign(diameter, patch)
  const issues = auditAnnotations(data)
  expect(issues).toHaveLength(1)
  expect(issues[0]?.title).toBe('轴径公差待核')
  expect(issues[0]?.detail).toContain('不符')
  expect(issues[0]?.location).toContain(diameterId)
})

it('图面要求、微米查表证据和轴径读数分别核对，按同一图元合并', () => {
  const { data, tolerance } = fixture()
  const requirement = data.drawing.requirements?.find(row => row.id === 'req-' + diameterId)
  const reading = data.readback.dimensions.find(row => row.dimensionId === diameterId)
  if (!requirement || !reading) throw new Error('缺少轴径要求或读数')
  requirement.statement = '轴段 2轴径 Ø40 h7 mm'
  tolerance.rules.length = 0
  reading.value = 40.005
  const [issue] = auditAnnotations(data)
  expect(issue?.location).toContain('句柄 ' + reading.handle)
  expect(issue?.detail).toMatch(/图面要求.*公差查表.*40\.005 mm/u)
})

it('未知代号保留待核状态，拒绝凭空补入的极限尺寸', () => {
  const input = structuredClone(recipe)
  input.segments[1]!.designation = 'h7'
  const data = snapshot(input)
  const [issue] = auditAnnotations(data)
  expect(issue?.detail).toMatch(/Ø40 h7.*缺少可用的公差依据/u)
  expect(issue?.detail).not.toContain('40.002')
  const item = data.sheet.inspection.characteristics.find(row => row.dimensionId === diameterId)
  if (!item) throw new Error('缺少轴径要求')
  item.lowerLimit = 40.002
  expect(auditAnnotations(data)[0]?.detail).toContain('极限尺寸不符')
})

it.each([
  { parameter: 'Rz' }, { unit: 'mm' }, { value: 3.2 }, { removal: 'prohibited' },
  { targetId: 'stem-axis' }, { edgeIndex: 0 }, { point: [35, 15] }, { base: [35, 20] },
])('粗糙度符号或引线与受控外圆不符 %j', (patch) => {
  const { data, symbol, reading } = fixture()
  Object.assign(symbol, patch)
  const issues = auditAnnotations(data).filter(item => item.location.includes(finishId))
  expect(issues).toHaveLength(1)
  expect(issues[0]?.location).toContain('句柄 ' + reading.handle)
  expect(issues[0]?.detail).toContain('Ra 1.6 μm')
})

it('独立核对粗糙度的检验单位、标注值与文字回读位置', () => {
  const { data, surface, reading } = fixture()
  Object.assign(surface, { unit: 'mm' })
  reading.value = 6.3
  reading.anchor[0] += 1
  const issue = auditAnnotations(data).find(row => row.location.includes(finishId))
  expect(issue?.detail).toMatch(/回读位置.*单位不符.*6\.3 μm/u)
})

it('仅以已核验的回读定位粗糙度，缺行时提示待核', () => {
  const { data, reading } = fixture()
  const sheet = { ...data.sheet, cadReadback: structuredClone(data.readback) }
  data.readback.dimensions = data.readback.dimensions.filter(item => item !== reading)
  const issue = auditAnnotations({ ...data, sheet }).find(row => row.location.includes(finishId))
  expect(issue?.detail).toContain('缺少对应的标注回读')
  expect(issue?.location).not.toContain('句柄')
})

it.each([
  { x: 55 }, { face: 'left' }, { role: 'assembly' }, { featureId: 'segment-guide' }, { entityId: 'stem-axis' },
])('按端面或轴肩核对设计基准的用途、坐标和关联 %j', (patch) => {
  const { data, datum } = fixture()
  Object.assign(datum, patch)
  const issue = auditAnnotations(data).find(row => row.location.includes(datumId))
  expect(issue?.detail).toMatch(/轴肩 1.*55\.001 mm.*检验清单/u)
})

it('图面漏注与错误文字分别定位，其他检验项残缺仍能核查', () => {
  const { data, symbol, note } = fixture()
  data.drawing.entities = data.drawing.entities.filter(row => row !== symbol)
  note.text = '设计基准  左端面'
  const inspection = { features: [null, ...data.sheet.inspection.features], characteristics: [null, 42] }
  const issues = auditAnnotations({ ...data, sheet: { ...data.sheet, inspection } })
  expect(issues.find(row => row.location.includes(finishId))?.detail).toContain('图元缺失')
  expect(issues.find(row => row.location.includes(datumId))?.detail).toContain('设计基准注记')
  expect(issues.find(row => row.location.includes(diameterId))?.detail).toContain('检验特性缺失')
})

it('同版清除公差、粗糙度和设计基准后，识别旧标注残留', () => {
  const data = snapshot()
  const cleared = structuredClone(recipe)
  delete cleared.segments[1]!.designation
  delete cleared.segments[1]!.roughness
  delete cleared.datums?.design
  expect(auditAnnotations(snapshot(cleared))).toEqual([])
  data.sheet.stem.recipe = cleared
  const ids = auditAnnotations(data).map(issue => issue.location.split(' · ')[1])
  expect(ids).toEqual([diameterId, finishId, datumId])
})

it('重复记录只影响对应的检验特性，明确来自其他版本的清单不能佐证本版', () => {
  const { data, surface } = fixture()
  data.sheet.inspection.characteristics.push(surface)
  const repeated = auditAnnotations(data)
  expect(repeated).toHaveLength(2)
  expect(repeated.find(issue => issue.location.includes(finishId))?.detail).toContain('检验特性缺失或重复')
  data.sheet.inspection.versionId = drawingId
  const stale = auditAnnotations(data)
  expect(stale).toHaveLength(4)
  expect(stale.every(issue => issue.detail.includes('检验清单与当前图版不符'))).toBe(true)
})

it('左、右端面设计基准按各自图面注记核查，清单未保存回读时不推断漏标', () => {
  for (const design of ['left', 'right']) {
    const data = snapshot({ ...recipe, datums: { design } })
    const history = { ...data, readback: undefined }
    expect(auditAnnotations(history).map(row => row.title)).toEqual(['样例公差来源待核'])
    const requirement = data.drawing.requirements?.find(row => row.id === 'req-' + datumId)
    if (!requirement) throw new Error('缺少设计基准图面要求')
    requirement.scope = 'required'
    const issue = auditAnnotations(history).find(row => row.location.includes(datumId))
    expect(issue?.detail).toContain(design === 'left' ? '距左端 0 mm' : '距左端 185.001 mm')
    expect(issue?.detail).toContain('图面要求')
  }
})

it('历史无要求、其他图种和缺少扩展信息的记录保持可读', () => {
  const legacy = snapshot(stemRecipe.parse({ units: 'mm', segments: [
    { diameter: 30, length: 55 }, { diameter: 40, length: 90 },
  ] }))
  const sheet = { ...legacy.sheet, inspection: { features: [{ id: 'stem', datum: null }] } }
  expect(auditAnnotations({ ...legacy, sheet, readback: undefined, drawing: {} })).toEqual([])
  const data = snapshot()
  expect(auditAnnotations({ ...data, sheet: { ...data.sheet, stem: undefined } })).toEqual([])
  const incomplete = { ...data.sheet, inspection: null }
  const issues = auditAnnotations({ ...data, sheet: incomplete, drawing: null, readback: undefined })
  expect(issues).toHaveLength(4)
  expect(issues.every(item => item.category === 'review')).toBe(true)
})
