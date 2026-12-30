/** Cross-check one resolved stem recipe against its native dimensions and archived main view. */
import { z } from 'zod'
import type { AuditIssue } from './cad-audit-contract.ts'
import type { readFeatureSheet } from './cad-feature-sheet.ts'
import { entityBounds } from './cad-sheet-bounds.ts'
import { stemModel, stemRecipe } from './cad-stem-model.ts'
import { shaftSurface } from './cad-stem-surfaces.ts'
import { stemProjection } from './cad-stem-views.ts'

type Snapshot = Awaited<ReturnType<typeof readFeatureSheet>>
type Model = ReturnType<typeof stemModel>
type Reading = NonNullable<Snapshot['readback']>['dimensions'][number]
const point = z.tuple([z.number(), z.number()])
type Point = z.infer<typeof point>
const drawing = z.object({
  drawing_id: z.string().optional(), entities: z.array(z.unknown()).max(2000),
})
const entity = z.looseObject({ id: z.string(), type: z.string() })
type Entities = Map<string, z.infer<typeof entity> | null>
const line = z.object({ type: z.literal('line'), start: point, end: point })
const span = z.object({ start: point, end: point, angle: z.number().optional() })
const profile = z.object({ type: z.literal('polyline'), closed: z.boolean(), points: z.array(point).min(3).max(2000) })
const inspection = z.object({
  drawingId: z.string().optional(), versionId: z.string().optional(), unit: z.literal('mm').optional(),
  characteristics: z.array(z.unknown()).optional(), features: z.array(z.unknown()).optional(),
})
const characteristic = z.object({
  dimensionId: z.string(), reference: z.boolean().optional(), nominal: z.number().optional(), unit: z.literal('mm'),
  featureId: z.string().optional(),
})
const shoulder = z.object({
  type: z.literal('shoulder'), id: z.string(), x: z.number(), height: z.number(),
  leftId: z.string().optional(), rightId: z.string().optional(),
})
type Inspection = z.infer<typeof inspection>

function equal(a: number, b: number) {
  return Math.abs(a - b) <= 1e-9
}

function coords([x, y]: Point) {
  return '(' + [x, y].map(value => Number(value.toFixed(9))).join(', ') + ')'
}

function at(reading: Reading) {
  return '主视图 · ' + reading.dimensionId + ' · 句柄 ' + reading.handle + ' · 坐标 ' + coords(reading.anchor)
}

function misplaced(dimension: Model['dimensions'][number], extension: z.infer<typeof span>,
  segment: Model['segments'][number] | undefined) {
  const { start, end, angle } = extension
  if (angle !== undefined && !equal(Math.abs(angle % 180), dimension.angle)) {
    return `标注方向应为 ${dimension.angle}°，图中为 ${angle}°。`
  }
  const actual = '图中从 ' + coords(start) + ' 至 ' + coords(end) + ' mm。'
  if (dimension.parameter === 'diameter' && segment) {
    const { first, last } = shaftSurface(segment, segment.start === 0)
    const onStock = [start, end].every(([x]) => x >= first[0] - 1e-9 && x <= last[0] + 1e-9)
    if (onStock && equal(Math.min(start[1], end[1]), -segment.radius) &&
        equal(Math.max(start[1], end[1]), segment.radius)) return
    return `轴径应在 X=${first[0]} 至 ${last[0]} mm 的外圆上连接 Y=±${segment.radius} mm，${actual}`
  }
  // 可从轮廓任一侧引出。端面高度取加工后的投影，不能直接套用毛坯半径。
  const [left, right]: [Point, Point] = start[0] < end[0] ? [start, end] : [end, start]
  if (equal(left[0], dimension.start[0]) && equal(right[0], dimension.end[0]) &&
      equal(Math.abs(left[1]), Math.abs(dimension.start[1])) && equal(Math.abs(right[1]), Math.abs(dimension.end[1]))) return
  return '应从 ' + coords(dimension.start) + ' 至 ' + coords(dimension.end) + ' mm，' + actual
}

function dimensionIssues(model: Model, entities: Entities, readings: Reading[], data?: Inspection) {
  const issues: AuditIssue[] = []
  const labels = new Map<string, z.infer<typeof characteristic> | null>()
  for (const row of data?.characteristics ?? []) {
    const label = characteristic.safeParse(row).data
    if (label) labels.set(label.dimensionId, labels.has(label.dimensionId) ? null : label)
  }
  const segments = new Map(model.segments.map(segment => [segment.id, segment]))
  const byId = new Map(readings.map(row => [row.dimensionId, row]))
  const lengths: Reading[] = []
  let total: Reading | undefined
  for (const dimension of model.dimensions) {
    const { id, nominal, name, parameter } = dimension
    const item = entities.get(id)
    const reading = byId.get(id)
    if (item?.type !== 'linear_dimension' || !reading) continue
    const label = labels.get(id)
    if (parameter !== 'diameter' && label === null) {
      issues.push({ category: 'review', title: name + ' · 检验特性重复',
        detail: '同一长度标注对应多条检验特性，请核对尺寸链。', location: at(reading) })
    } else if (parameter === 'length' && label?.featureId !== undefined && label.featureId !== dimension.featureId) {
      issues.push({ category: 'review', title: name + ' · 关联轴段不符',
        detail: '应关联 ' + dimension.featureId + '，检验特性关联 ' + label.featureId + '。', location: at(reading) })
    }
    if (parameter === 'totalLength') total = reading
    else if (label?.reference) continue
    if (parameter === 'length') lengths.push(reading)
    // The general inspection audit already reports missing callouts and nominal/readback discrepancies.
    if (label?.nominal !== undefined && !equal(label.nominal, reading.value)) continue
    if (!equal(nominal, reading.value)) {
      if (parameter === 'totalLength') continue
      issues.push({
        category: 'review', title: name + ' · 与轴段参数不符',
        detail: '本版轴段参数 ' + String(nominal) + ' mm · 几何回读 ' + String(reading.value) + ' mm', location: at(reading),
      })
      continue
    }
    const extension = span.safeParse(item).data
    const detail = extension && misplaced(dimension, extension, segments.get(dimension.featureId))
    if (detail) issues.push({ category: 'review', title: name + ' · 尺寸界线错位', detail, location: at(reading) })
  }
  // Only a complete set of axial dimensions can be summed. The reference total never contributes a segment.
  if (!total || lengths.length !== model.segments.length) return issues
  const sum = lengths.reduce((value, row) => value + Math.round(row.value * 1000), 0) / 1000
  const reference = labels.get(total.dimensionId)
  if (!equal(sum, total.value) && (reference?.nominal === undefined || equal(reference.nominal, total.value))) {
    issues.push({
      category: 'review', title: '阀杆尺寸链 · 分段合计与总长不符',
      detail: '分段回读合计 ' + String(sum) + ' mm · 总长回读 ' + String(total.value) + ' mm'
        + ' · 本版参数总长 ' + String(model.totalLength) + ' mm',
      location: at(total),
    })
  }
  if (reference?.reference === false && lengths.every(row => labels.get(row.dimensionId)?.reference === false)) {
    issues.push({
      category: 'review', title: '阀杆尺寸链 · 闭合尺寸重复约束',
      detail: '检验特性将各段长度和总长均列为非参考尺寸，请确认总长的参考属性。', location: at(total),
    })
  }
  return issues
}

/** A shoulder has two exposed steps in the closed profile and, on recent drawings, a separate inner line. */
function matchesEdge(a: Point, b: Point, x: number, low: number, high: number) {
  return equal(a[0], x) && equal(b[0], x) && equal(Math.min(a[1], b[1]), low) && equal(Math.max(a[1], b[1]), high)
}

function hasEdge(points: Point[], x: number, low: number, high: number) {
  return points.some((a, index) => {
    const b = points[(index + 1) % points.length]
    return b && matchesEdge(a, b, x, low, high)
  })
}

function profilePoints(model: Model, entities: Entities, issues: AuditIssue[]) {
  const location = '主视图 · stem-profile'
  const contour = entities.get('stem-profile')
  if (contour === null) {
    issues.push({ category: 'review', title: '阀杆主视轮廓编号重复',
      detail: '同一图版有多条主视轮廓，请核对轴肩归属。', location })
    return
  }
  if (contour && contour.type !== 'polyline' && entityBounds(contour)) {
    issues.push({ category: 'review', title: '阀杆主视轮廓图元类型不符',
      detail: '主视轮廓应为闭合多段线，图中为 ' + contour.type + '。', location })
    return
  }
  const outline = profile.safeParse(contour).data
  if (!outline) return
  const { points } = outline
  // 两端都在的轮廓即使漏了台阶顶点也要核对，孤立的轮廓片段不足以推断缺边。
  if (points.length < model.profile.length && ![0, model.totalLength].every(x =>
    points.some(([px, y]) => equal(px, x) && y > 0) && points.some(([px, y]) => equal(px, x) && y < 0))) return
  if (!outline.closed) {
    issues.push({ category: 'review', title: '阀杆主视轮廓未闭合',
      detail: '请核对两端端面和上下侧轮廓的连接。', location })
  }
  return points
}

function shoulderIssues(model: Model, entities: Entities, data?: Inspection) {
  const issues: AuditIssue[] = []
  const features = new Map<string, z.infer<typeof shoulder> | null>()
  for (const row of data?.features ?? []) {
    const feature = shoulder.safeParse(row).data
    if (feature) features.set(feature.id, features.has(feature.id) ? null : feature)
  }
  const points = profilePoints(model, entities, issues)
  const expected = new Set(model.shoulders.map((_, index) => 'stem-shoulder-' + String(index + 1)))
  let hasLines = false
  for (const [id, item] of entities) {
    if (!/^stem-shoulder-\d+$/u.test(id)) continue
    const edge = line.safeParse(item).data
    if (!edge) continue
    if (expected.has(id)) hasLines = true
    else issues.push({ category: 'review', title: '阀杆轴肩 · 多余分界线',
      detail: `本版只有 ${model.shoulders.length} 处轴肩，请核对分界线编号。`,
      location: '主视图 · ' + id + ' · ' + coords(edge.start) + ' 至 ' + coords(edge.end) })
  }
  const cuts = [...entities.values()].filter(item => item && /^stem-detail-.*-main-/u.test(item.id)).map(entityBounds)
  for (const [index, step] of model.shoulders.entries()) {
    const left = model.segments[index]
    const right = model.segments[index + 1]
    if (!left || !right) continue
    const { x, height, name } = step
    const inner = Math.min(left.radius, right.radius)
    const outer = Math.max(left.radius, right.radius)
    const anchor = '主视图 · ' + name + ' · X=' + String(x) + ' mm · '
    const feature = features.get(step.id)
    if (feature === null) {
      issues.push({ category: 'review', title: name + ' · 特性编号重复',
        detail: '同一对轴段存在多条轴肩特性，请核对检验清单。', location: anchor + step.id })
    } else if (feature && ((feature.leftId !== undefined && feature.leftId !== left.id) ||
        (feature.rightId !== undefined && feature.rightId !== right.id))) {
      issues.push({ category: 'review', title: name + ' · 关联轴段不符',
        detail: '从左至右应关联 ' + left.id + ' 和 ' + right.id + '。', location: anchor + step.id })
    } else if (feature && (!equal(feature.x, x) || !equal(feature.height, height))) {
      issues.push({
        category: 'review', title: name + ' · 特性与轴段参数不符',
        detail: '本版位置 ' + String(x) + ' mm、高度 ' + String(height) + ' mm，'
          + '检验特性位置 ' + String(feature.x) + ' mm、高度 ' + String(feature.height) + ' mm。',
        location: anchor + step.id,
      })
    }
    // Machined ends add vertices. Search adjacent points in either winding instead of assuming fixed edge indices.
    const missing: string[] = []
    if (points) {
      if (!hasEdge(points, x, inner, outer)) missing.push('上侧')
      if (!hasEdge(points, x, -outer, -inner)) missing.push('下侧')
      if (missing.length) issues.push({
        category: 'review', title: name + ' · 轮廓台阶不符',
        detail: missing.join('、') + '轮廓应在 X=' + String(x) + ' mm 连接半径 ' + String(inner) + ' 和 '
          + String(outer) + ' mm，台阶高 ' + String(height) + ' mm。',
        location: anchor + 'stem-profile',
      })
    }
    const id = 'stem-shoulder-' + String(index + 1)
    const item = entities.get(id)
    if (item === null) {
      issues.push({ category: 'review', title: name + ' · 分界线编号重复',
        detail: '同一编号对应多个图元，请核对轴肩分界线。', location: anchor + id })
      continue
    }
    if (item && item.type !== 'line' && entityBounds(item)) {
      issues.push({ category: 'review', title: name + ' · 分界线图元类型不符',
        detail: '分界线应为直线，图中为 ' + item.type + '。', location: anchor + id })
      continue
    }
    // Older profiles have no inner lines at all. Main-view cuts may also intentionally interrupt a shoulder.
    if (!hasLines || cuts.some(bounds => !bounds || (bounds[0] <= x && x <= bounds[2]))) continue
    if (!item && (!points || missing.length)) continue
    const edge = line.safeParse(item).data
    if (item && (!edge || matchesEdge(edge.start, edge.end, x, -inner, inner))) continue
    const actual = edge ? '图中为 ' + coords(edge.start) + ' 至 ' + coords(edge.end) + '。' : '本版分界线组缺少该线。'
    issues.push({
      category: 'review', title: name + (edge ? ' · 分界线错位' : ' · 缺少分界线'),
      detail: '分界线应从 ' + coords([x, -inner]) + ' 至 ' + coords([x, inner]) + ' mm。' + actual,
      location: anchor + id,
    })
  }
  return issues
}

/**
 * @param snapshot - One version and its verified DWG observations from readFeatureSheet.
 * @returns Local review findings without changing the kernel's error or dimension counts.
 */
export function auditStem(snapshot: Snapshot): AuditIssue[] {
  const { sheet, readback } = snapshot
  const stem = sheet.stem
  if (!stem || sheet.flange || !readback?.dimensions || sheet.drawing.drawing_id !== stem.drawingId) return []
  const raw = drawing.safeParse(snapshot.drawing).data
  const recipe = stemRecipe.safeParse(stem.recipe).data
  if (!raw || !recipe || (raw.drawing_id && raw.drawing_id !== stem.drawingId)) return []
  const entities: Entities = new Map()
  for (const row of raw.entities) {
    const item = entity.safeParse(row).data
    if (item) entities.set(item.id, entities.has(item.id) ? null : item)
  }
  const data = inspection.safeParse(sheet.inspection).data
  const sameVersion = (!data?.drawingId || data.drawingId === stem.drawingId) && (!data?.versionId || data.versionId === sheet.versionId)
  const records = sameVersion ? data : undefined
  const model = stemProjection(stemModel(recipe))
  return [...dimensionIssues(model, entities, readback.dimensions, records), ...shoulderIssues(model, entities, records)]
}
