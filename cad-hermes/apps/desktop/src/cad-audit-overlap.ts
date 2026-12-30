/** 同一图版内独立直线图元的共线重叠检查。 */
import { z } from 'zod'
import type { AuditIssue } from './cad-audit-contract.ts'
import { drawingMetadata } from './cad-drawing-metadata.ts'
import type { readFeatureSheet } from './cad-feature-sheet.ts'

const epsilon = 1e-9
const point = z.tuple([z.number(), z.number()])
const key = z.string().trim().min(1)
const origin = z.object({ viewId: key.optional(), role: key.optional() })
const line = origin.extend({
  type: z.literal('line'), start: point, end: point, layer: key.default('0'),
  source: z.union([z.string(), origin]).nullish(), linetype: key.optional(),
})
const drawing = z.object({ entities: z.array(z.unknown()), layers: drawingMetadata.layers })
const view = z.object({ id: key, name: key.optional(), entityIds: z.array(key).optional() })
const inspection = z.object({ views: z.array(view).default([]) })
const projection = z.object({ viewId: key, name: key.optional(), entityIds: z.array(key) })
const positions = z.record(z.string(), z.object({ projections: z.array(projection) }))
type Snapshot = Awaited<ReturnType<typeof readFeatureSheet>>
type Point = z.infer<typeof point>
type Segment = { id: string; start: Point; end: Point; length: number }

function viewIndex(sheet: Snapshot['sheet']) {
  const views = inspection.safeParse(sheet.inspection ?? {}).data
  const links = positions.safeParse(sheet.positionViews ?? {}).data
  if (!views || !links) return
  const names = new Map<string, string>()
  const membership = new Map<string, Set<string>>()
  function register(id: string, name: string | undefined, entities: string[] = []) {
    names.set(id, name ?? names.get(id) ?? id)
    for (const entity of entities) {
      const ids = membership.get(entity) ?? new Set<string>()
      ids.add(id)
      membership.set(entity, ids)
    }
  }
  for (const row of views.views) register(row.id, row.name, row.entityIds)
  for (const { projections } of Object.values(links)) {
    for (const row of projections) register(row.viewId, row.name, row.entityIds)
  }
  return { names, membership }
}

// 辅助线可有意覆盖轮廓。自定义图层也可能通过线型或来源标记中心线。
const auxiliary = new Set([
  'CENTER', 'CENTERLINE', 'AXIS', 'AXES', 'AUX', 'AUXILIARY', 'CONSTRUCTION', 'GUIDE', 'REFERENCE',
  'DIM', 'DIMENSION', 'DIMENSIONS', 'NOTE', 'NOTES', 'CUT', 'HATCH', 'HIDDEN', 'THREAD', 'DEFPOINTS',
  'LEADER', 'FRAME', 'BORDER', '图框', '中心线', '轴线', '辅助线', '构造线', '尺寸标注', '标注', '剖切线', '引线', '虚线', '参考线',
])

function readLines(snapshot: Snapshot) {
  const data = drawing.safeParse(snapshot.drawing).data
  if (!data) return []
  const lines = []
  for (const [index, entity] of snapshot.sheet.drawing.entities.entries()) {
    if (entity.type !== 'line') continue
    const shape = line.safeParse(data.entities[index]).data
    if (!shape) continue
    const { layer, start, end, source } = shape
    const metadata = typeof source === 'object' ? source : undefined
    const role = typeof source === 'string' ? source : metadata?.role
    const style = shape.linetype ?? data.layers?.[layer]?.linetype
    if ([layer, style, shape.role, role].some(value => value && auxiliary.has(value.toUpperCase()))) continue

    const length = Math.hypot(end[0] - start[0], end[1] - start[1])
    if (length <= epsilon) continue
    const id = entity.id?.trim() || `图元 ${index + 1}`
    lines.push({ id, layer, start, end, length, viewId: shape.viewId, sourceView: metadata?.viewId })
  }
  return lines
}

function lineGroups(snapshot: Snapshot) {
  const groups = new Map<string, { location: string; segments: Segment[] }>()
  const views = viewIndex(snapshot.sheet)
  if (!views) return groups
  const lines = readLines(snapshot)
  // 历史清单可能仅在图元来源上区分主视与详图。
  const known = new Set(views.names.keys())
  for (const row of lines) {
    if (row.viewId) known.add(row.viewId)
    if (row.sourceView) known.add(row.sourceView)
  }
  const [onlyView] = views.names.keys()
  for (const row of lines) {
    const ids = new Set(views.membership.get(row.id))
    if (row.viewId) ids.add(row.viewId)
    if (row.sourceView) ids.add(row.sourceView)
    if (ids.size > 1 || (!ids.size && known.size > 1)) continue
    const [viewId = onlyView ?? ''] = ids
    const { layer } = row
    const groupKey = JSON.stringify([viewId, layer])
    let group = groups.get(groupKey)
    if (!group) {
      const location = [views.names.get(viewId) ?? viewId, '图层 ' + layer].filter(Boolean).join(' · ')
      group = { location, segments: [] }
      groups.set(groupKey, group)
    }
    group.segments.push(row)
  }
  return groups
}

function collinear(base: Segment, other: Segment) {
  const { start, end, length } = base
  const dx = end[0] - start[0]
  const dy = end[1] - start[1]
  function onLine(p: Point) {
    return Math.abs(dx * (p[1] - start[1]) - dy * (p[0] - start[0])) <= epsilon * length
  }
  return onLine(other.start) && onLine(other.end)
}

function coordinates(point: Point) {
  return '(' + point.map(value => Number(value.toFixed(9))).join(', ') + ')'
}

// 沿跨度较大的坐标轴扫描。保留覆盖最远的前段，嵌套多条线时每个新增图元只报一次。
function overlaps(segments: Segment[], location: string): AuditIssue[] {
  const [base] = segments
  if (!base || segments.length < 2) return []
  const axis = Math.abs(base.end[0] - base.start[0]) >= Math.abs(base.end[1] - base.start[1]) ? 0 : 1
  const ordered = segments.map(({ id, start, end }) => start[axis] <= end[axis]
    ? { id, start, end } : { id, start: end, end: start })
  ordered.sort((a, b) => a.start[axis] - b.start[axis] || b.end[axis] - a.end[axis])
  const issues: AuditIssue[] = []
  let previous: typeof ordered[number] | undefined
  for (const [index, current] of ordered.entries()) {
    const last = ordered[index - 1]
    if (last && Math.abs(current.start[axis] - last.start[axis]) <= epsilon &&
        Math.abs(current.end[axis] - last.end[axis]) <= epsilon) continue
    if (!previous || current.start[axis] >= previous.end[axis] - epsilon) {
      previous = current
      continue
    }
    const contained = current.end[axis] <= previous.end[axis]
    const end = contained ? current.end : previous.end
    issues.push({
      category: 'review', title: '同层直线部分重叠',
      detail: `${previous.id} 与 ${current.id} 共线${contained ? '，前者包含后者' : ''}，请核对加工轮廓。`,
      location: `${location} · 重叠段坐标 ${coordinates(current.start)} 至 ${coordinates(end)}`,
    })
    if (!contained) previous = current
  }
  return issues
}

/**
 * @param snapshot 已核对图版的图纸特性清单，原始端点与清单图元按索引对应。
 * @returns 同层同视图的部分重叠与包含待核项。完全重线由原有重合检查处理。
 */
export function auditOverlap(snapshot: Awaited<ReturnType<typeof readFeatureSheet>>): AuditIssue[] {
  const issues: AuditIssue[] = []
  for (const { segments, location } of lineGroups(snapshot).values()) {
    const groups: Segment[][] = []
    // 用较长的基准线计算垂距，避免短段方向误差随延长距离放大。
    segments.sort((a, b) => b.length - a.length)
    for (const segment of segments) {
      const group = groups.find(([base]) => base && collinear(base, segment))
      if (group) group.push(segment)
      else groups.push([segment])
    }
    for (const group of groups) issues.push(...overlaps(group, location))
  }
  return issues
}
