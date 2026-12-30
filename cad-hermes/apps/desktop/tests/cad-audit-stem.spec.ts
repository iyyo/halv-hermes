import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { auditStem } from '../src/cad-audit-stem.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { readbackSchema } from '../src/cad-readback.ts'
import { stemInspection, stemManifest, stemRecipe } from '../src/cad-stem-manifest.ts'

type Snapshot = Parameters<typeof auditStem>[0]
const head = { id: 'left', length: 55.001, diameter: 30 }
const guide = { id: 'guide', length: 90.125, diameter: 40, designation: 'k6' }
const tail = { id: 'end', length: 40, diameter: 24.001 }
const segments = [head, guide, tail]

function sample(parts: object[] = segments) {
  const drawingId = randomUUID()
  const versionId = randomUUID()
  const recipe = stemRecipe.parse({ units: 'mm', segments: parts })
  const stem = { drawingId, recipe, parentId: randomUUID() }
  const drawing = parseLocalDrawing(JSON.stringify(stemManifest(recipe, drawingId)))
  const inspection = { ...stemInspection(recipe, drawingId), versionId, parentId: stem.parentId }
  const dimensions = drawing.entities.flatMap((row, index) => {
    if (row.type !== 'linear_dimension' && row.type !== 'radius_dimension') return []
    return [{ dimensionId: row.id, value: row.expected, handle: (index + 1).toString(16), anchor: row.base }]
  }).reverse()
  const readback = readbackSchema.parse({ schemaVersion: 1, dwgSha256: 'a'.repeat(64), dimensions })
  const snapshot: Snapshot = {
    sheet: { stem, versionId, drawing: { ...drawing, drawing_id: drawingId }, inspection },
    drawing, readback, bytes: Buffer.alloc(0),
  }
  function reading(id: string) {
    const row = readback.dimensions.find(item => item.dimensionId === id)
    if (!row) throw new Error('缺少尺寸 ' + id)
    return row
  }
  function change(id: string, value: number) {
    const dimension = drawing.entities.find(row => row.id === id)
    const label = inspection.characteristics.find(row => row.dimensionId === id)
    if (dimension?.type !== 'linear_dimension' || !label) throw new Error('缺少轴段标注')
    dimension.expected = value
    label.nominal = value
    reading(id).value = value
  }
  return { snapshot, drawing, inspection, readback, reading, change }
}

it('改版使用实际段 ID，回读乱序、参考总长、倒角和键槽参考半径不影响尺寸链', () => {
  const { snapshot, reading } = sample([
    { ...head, chamfer: { size: 2, angleDegrees: 45, original: 'C1' } },
    { ...guide, slot: { width: 8, totalLength: 36, offset: 20, depth: 4, face: 'front' } },
    { ...tail, square: { side: 14, length: 15, angleDegrees: 0 } },
  ])
  reading('segment-guide-length').value += 1e-10
  expect(auditStem(snapshot)).toEqual([])
})

it('标注、检验名义值和回读一起偏移仍定位到轴段及失配总长', () => {
  const { snapshot, change, reading } = sample()
  change('segment-guide-length', 91.125)
  const issues = auditStem(snapshot)
  expect(issues).toHaveLength(2)
  expect(issues[0]?.category).toBe('review')
  expect(issues[0]?.title).toContain('轴段 2长度')
  expect(issues[0]?.location).toContain('segment-guide-length · 句柄 ' + reading('segment-guide-length').handle)
  expect(issues[0]?.location).toContain('坐标')
  expect(issues[0]?.detail).toMatch(/90\.125.*91\.125/u)
  expect(issues[1]?.title).toContain('尺寸链')
  expect(issues[1]?.detail).toMatch(/186\.126.*185\.126/u)
  expect(issues[1]?.location).toContain('total-length')
})

it('相抵的改长仍逐段核对，直径差 1 μm 独立定位', () => {
  const { snapshot, change } = sample()
  change('segment-left-length', 55)
  change('segment-end-length', 40.001)
  change('segment-end-diameter', 24)
  const issues = auditStem(snapshot)
  expect(issues.map(issue => issue.location.split(' · ')[1])).toEqual([
    'segment-left-length', 'segment-end-length', 'segment-end-diameter',
  ])
})

it('总长仅作交叉核对，只有显式列为非参考的完整尺寸链才提示重复约束', () => {
  const { snapshot, inspection, change } = sample()
  const total = inspection.characteristics.find(row => row.dimensionId === 'total-length')
  if (!total) throw new Error('缺少总长')
  total.reference = false
  expect(auditStem(snapshot).map(issue => issue.title)).toEqual(['阀杆尺寸链 · 闭合尺寸重复约束'])
  total.reference = true
  change('total-length', 186)
  expect(auditStem(snapshot).map(issue => issue.title)).toEqual(['阀杆尺寸链 · 分段合计与总长不符'])
})

it('轴向尺寸整体平移仍能发现，端点交换不误报', () => {
  const { snapshot, drawing } = sample()
  const dimension = drawing.entities.find(item => item.id === 'segment-guide-length')
  if (dimension?.type !== 'linear_dimension') throw new Error('缺少段长')
  const { start, end } = dimension
  dimension.start = end
  dimension.end = start
  expect(auditStem(snapshot)).toEqual([])
  start[0] += 1
  end[0] += 1
  const issues = auditStem(snapshot)
  expect(issues).toHaveLength(1)
  expect(issues[0]?.title).toContain('尺寸界线错位')
  expect(issues[0]?.detail).toMatch(/55\.001.*56\.001/u)
})

it('轴径可在本段外圆上换位和反向，移到相邻段或偏离轴线时按原生句柄定位', () => {
  const { snapshot, drawing, reading } = sample()
  const id = 'segment-guide-diameter'
  const diameter = drawing.entities.find(row => row.id === id)
  if (diameter?.type !== 'linear_dimension') throw new Error('缺少轴径')
  diameter.start = [60, 20]
  diameter.end = [60, -20]
  diameter.angle = -90
  expect(auditStem(snapshot)).toEqual([])
  diameter.angle = 0
  expect(auditStem(snapshot)[0]?.detail).toContain('标注方向应为 90°')
  diameter.angle = 90
  for (const [x, offset] of [[55, 0], [60, 0.001]] as const) {
    diameter.start = [x, 20 + offset]
    diameter.end = [x, -20 + offset]
    const issues = auditStem(snapshot)
    expect(issues).toMatchObject([{ title: '轴段 2轴径 · 尺寸界线错位' }])
    expect(issues[0]?.location).toContain(id + ' · 句柄 ' + reading(id).handle)
    expect(issues[0]?.detail).toContain(String(x))
  }
})

it('段长误接相邻小径、参考总长整体平移时，投影读数相同仍逐项定位', () => {
  const { snapshot, drawing } = sample([{ ...head, chamfer: { size: 2, angleDegrees: 45 } }, guide, tail])
  const length = drawing.entities.find(row => row.id === 'segment-guide-length')
  const total = drawing.entities.find(row => row.id === 'total-length')
  if (length?.type !== 'linear_dimension' || total?.type !== 'linear_dimension') throw new Error('缺少长度尺寸')
  const { start, end } = total
  total.start = end
  total.end = start
  total.angle = 180
  expect(auditStem(snapshot)).toEqual([])
  length.start[1] = -15
  total.start[0] += 1
  total.end[0] += 1
  const issues = auditStem(snapshot)
  expect(issues.map(row => row.title)).toEqual(['轴段 2长度 · 尺寸界线错位', '总长（参考） · 尺寸界线错位'])
  expect(issues[0]?.detail).toMatch(/-20.*-15/u)
  expect(issues[1]?.location).toContain('total-length · 句柄')
})

it('同值段长检验项重号或指向另一轴段时，保留原标注定位', () => {
  const { snapshot, inspection } = sample()
  const length = inspection.characteristics.find(row => row.dimensionId === 'segment-left-length')
  if (!length) throw new Error('缺少段长')
  inspection.characteristics.unshift({ ...length, reference: true })
  expect(auditStem(snapshot)).toMatchObject([{ title: '轴段 1长度 · 检验特性重复' }])
  inspection.characteristics.shift()
  length.featureId = 'segment-guide'
  const issues = auditStem(snapshot)
  expect(issues).toMatchObject([{ title: '轴段 1长度 · 关联轴段不符' }])
  expect(issues[0]?.location).toContain('segment-left-length')
})

it('主视轮廓翻转及分界线反向等价，错位和小径端点偏差均可定位', () => {
  const { snapshot, drawing } = sample()
  const line = drawing.entities.find(row => row.id === 'stem-shoulder-2')
  const profile = drawing.entities.find(row => row.id === 'stem-profile')
  if (line?.type !== 'line' || profile?.type !== 'polyline') throw new Error('缺少轴肩')
  profile.points.reverse()
  const { start, end } = line
  line.start = end
  line.end = start
  expect(auditStem(snapshot)).toEqual([])
  const vertex = profile.points.find(([x, y]) => x === 55.001 && y === 20)
  if (!vertex) throw new Error('缺少轴肩上顶点')
  vertex[0] += 0.001
  line.end[1] += 0.0005
  const issues = auditStem(snapshot)
  expect(issues).toHaveLength(2)
  expect(issues[0]?.location).toMatch(/主视图.*轴肩 1.*55\.001.*stem-profile/u)
  expect(issues[0]?.detail).toContain('上侧')
  expect(issues[1]?.location).toContain('stem-shoulder-2')
  expect(issues[1]?.detail).toContain('12.0005')
})

it('同版检验轴肩位置或台阶高过期，按两侧段号定位，跨版记录不参与比较', () => {
  const { snapshot, inspection } = sample()
  const feature = inspection.features.find(row => row.type === 'shoulder')
  if (!feature || !('height' in feature) || !('x' in feature)) throw new Error('缺少轴肩特性')
  feature.height = 4
  feature.x = 50
  const issues = auditStem(snapshot)
  expect(issues).toHaveLength(1)
  expect(issues[0]?.location).toContain('segment-left.segment-guide')
  expect(issues[0]?.detail).toMatch(/55\.001.*5 mm.*50.*4 mm/u)
  inspection.versionId = randomUUID()
  expect(auditStem(snapshot)).toEqual([])
})

it('历史图整组没有轴肩线可读，仅缺一条才提示，跨肩加工投影除外', () => {
  const { snapshot, drawing } = sample()
  drawing.entities = drawing.entities.filter(row => row.id !== 'stem-shoulder-1')
  expect(auditStem(snapshot)).toMatchObject([{ title: '轴肩 1 · 缺少分界线' }])
  drawing.entities.push({ id: 'stem-detail-2-slot-main-edge', type: 'line', start: [50, 0], end: [60, 0] })
  expect(auditStem(snapshot)).toEqual([])
  drawing.entities = drawing.entities.filter(row => !row.id?.startsWith('stem-shoulder-') && row.id !== 'stem-detail-2-slot-main-edge')
  expect(auditStem(snapshot)).toEqual([])
})

it('同号错位分界线排在正常线之前也能发现，超出轴段数的额外分界线独立定位', () => {
  const { snapshot, drawing } = sample()
  const edge = drawing.entities.find(row => row.id === 'stem-shoulder-1')
  if (edge?.type !== 'line') throw new Error('缺少轴肩')
  drawing.entities.unshift({ ...edge, start: [54, -15], end: [54, 15] })
  const issues = auditStem(snapshot)
  expect(issues).toMatchObject([{ title: '轴肩 1 · 分界线编号重复' }])
  expect(issues[0]?.location).toContain('stem-shoulder-1')
  drawing.entities.shift()
  drawing.entities.push({ ...edge, id: 'stem-shoulder-3', start: [160, -10], end: [160, 10] })
  const extra = auditStem(snapshot)
  expect(extra).toMatchObject([{ title: '阀杆轴肩 · 多余分界线' }])
  expect(extra[0]?.location).toMatch(/stem-shoulder-3.*160/u)
})

it('轴肩特性重号和两侧轴段关联颠倒均可定位，旧图缺少关联字段时按已有坐标核对', () => {
  const { snapshot, inspection } = sample()
  const step = inspection.features.find(row => row.type === 'shoulder')
  if (!step || !('leftId' in step)) throw new Error('缺少轴肩特性')
  inspection.features.unshift({ ...step, x: 42 })
  expect(auditStem(snapshot)).toMatchObject([{ title: '轴肩 1 · 特性编号重复' }])
  inspection.features.shift()
  const { leftId, rightId } = step
  step.leftId = rightId
  step.rightId = leftId
  expect(auditStem(snapshot)).toMatchObject([{ title: '轴肩 1 · 关联轴段不符' }])
  snapshot.sheet.inspection = { ...inspection, features: [{ id: step.id, type: 'shoulder', x: step.x, height: step.height }] }
  expect(auditStem(snapshot)).toEqual([])
})

it('主视轮廓明确开口或缺失上侧台阶顶点时提示，局部残片不推断整轴缺边', () => {
  const { snapshot, drawing } = sample()
  const outline = drawing.entities.find(row => row.id === 'stem-profile')
  if (outline?.type !== 'polyline') throw new Error('缺少主视轮廓')
  outline.closed = false
  expect(auditStem(snapshot)).toMatchObject([{ title: '阀杆主视轮廓未闭合' }])
  outline.closed = true
  outline.points = outline.points.filter(([x, y]) => x !== 55.001 || y !== 20)
  const issues = auditStem(snapshot)
  expect(issues).toMatchObject([{ title: '轴肩 1 · 轮廓台阶不符' }])
  expect(issues[0]?.detail).toContain('上侧')
  outline.points = outline.points.slice(0, 3)
  expect(auditStem(snapshot)).toEqual([])
})

it('主视轮廓重号或由其他图元占用轮廓和分界线编号时，按编号提示一次', () => {
  const { snapshot, drawing } = sample()
  const outline = drawing.entities.find(row => row.id === 'stem-profile')
  if (outline?.type !== 'polyline') throw new Error('缺少主视轮廓')
  drawing.entities.push(structuredClone(outline))
  expect(auditStem(snapshot)).toMatchObject([{ title: '阀杆主视轮廓编号重复' }])
  drawing.entities = drawing.entities.filter(row => row.id !== 'stem-profile' && row.id !== 'stem-shoulder-2')
  drawing.entities.push(
    { id: 'stem-profile', type: 'line', start: [0, 15], end: [55.001, 15] },
    { id: 'stem-shoulder-2', type: 'circle', center: [145.126, 0], radius: 12.0005 },
  )
  expect(auditStem(snapshot)).toMatchObject([
    { title: '阀杆主视轮廓图元类型不符', location: '主视图 · stem-profile' },
    { title: '轴肩 2 · 分界线图元类型不符' },
  ])
})

it('只剩孤立分界线或整组只剩残缺坐标时，不推断其他轴肩漏画', () => {
  const { snapshot, drawing } = sample()
  const edge = drawing.entities.find(item => item.id === 'stem-shoulder-1')
  const profile = drawing.entities.find(item => item.id === 'stem-profile')
  if (edge?.type !== 'line' || profile?.type !== 'polyline') throw new Error('缺少轴肩')
  snapshot.drawing = { entities: [edge] }
  expect(auditStem(snapshot)).toEqual([])
  snapshot.drawing = { entities: [profile, { ...edge, start: [55] }] }
  expect(auditStem(snapshot)).toEqual([])
})

it('通用审图已有的漏标和名义值不符不重复报，残缺回读不拼接为短轴', () => {
  const { snapshot, inspection, readback, reading } = sample()
  reading('segment-guide-diameter').value = 41
  readback.dimensions = readback.dimensions.filter(row => row.dimensionId !== 'segment-left-length')
  expect(auditStem(snapshot)).toEqual([])
  const guideLength = inspection.characteristics.find(row => row.dimensionId === 'segment-guide-length')
  if (!guideLength) throw new Error('缺少段长')
  guideLength.reference = true
  reading('segment-guide-length').value = 95
  expect(auditStem(snapshot)).toEqual([])
})

it('非阀杆、历史无回读、图版不符、残缺图元和特性均不猜测', () => {
  const { snapshot, drawing } = sample()
  expect(auditStem({ ...snapshot, sheet: { ...snapshot.sheet, stem: undefined } })).toEqual([])
  expect(auditStem({ ...snapshot, readback: undefined })).toEqual([])
  expect(auditStem({ ...snapshot, drawing: { ...drawing, drawing_id: randomUUID() } })).toEqual([])
  snapshot.sheet.inspection = { features: [null], characteristics: [{}] }
  snapshot.drawing = { entities: [null, { id: 'stem-profile', type: 'polyline', points: [[0, 0]] }] }
  expect(auditStem(snapshot)).toEqual([])
})
