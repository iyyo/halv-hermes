/** Check a callout against the named contour, even when several surfaces meet. */
import type { DrawingEntity } from './cad-local-drawing.ts'
import { onArc } from './cad-radius-dimension.ts'
import { surfaceGeometry } from './cad-surface-geometry.ts'
import { assertDrawingWithinSheet } from './cad-sheet-bounds.ts'

type Callout = Extract<DrawingEntity, { type: 'surface_finish' | 'leader' | 'datum_feature' }>
type Point = [number, number]
type Bounds = readonly [number, number, number, number]
const epsilon = 1e-8

function edge(target: DrawingEntity, edgeIndex?: number) {
  if (target.type === 'line') return [target.start, target.end] as const
  if (target.type !== 'polyline' || edgeIndex === undefined) {
    throw new Error('引线须关联直线、圆、圆弧或多段线的指定边。')
  }
  const start = target.points[edgeIndex]
  const end = target.points[edgeIndex + 1] ?? (target.closed ? target.points[0] : undefined)
  if (!start || !end) throw new Error('引线关联的多段线边号超出范围。')
  return [start, end] as const
}

function checkTarget(item: Callout, target: DrawingEntity) {
  const { point, base, edgeIndex, height } = item
  if (target.type !== 'polyline' && edgeIndex !== undefined) throw new Error('仅多段线引线可以指定边号。')
  const dx = base[0] - point[0]
  const dy = base[1] - point[1]
  if (item.type === 'datum_feature') {
    if (target.type !== 'line' && target.type !== 'polyline') throw new Error('基准标识须关联直线或多段线边。')
    if (Math.hypot(dx, dy) < 3 * height) throw new Error('基准框中心与轮廓的距离须至少为三个字高。')
  } else if (Math.hypot(dx, dy) < height || Math.abs(dy) <= epsilon) {
    throw new Error('请留出至少一个字高的引线长度，并将折点移离箭头所在水平线。')
  }
  if (target.type === 'arc' || target.type === 'circle') {
    const x = point[0] - target.center[0]
    const y = point[1] - target.center[1]
    if (Math.abs(Math.hypot(x, y) - target.radius) > epsilon ||
        (target.type === 'arc' && !onArc(target, x, y))) throw new Error('引线箭头未落在目标圆或圆弧上。')
    if (Math.abs(x * dx + y * dy) <= epsilon * target.radius) throw new Error('引线与目标圆弧相切，请调整折点。')
    return
  }
  const [start, end] = edge(target, edgeIndex)
  const length = Math.hypot(end[0] - start[0], end[1] - start[1])
  if (length <= epsilon) throw new Error('引线无法定位到零长度的边。')
  const u = (end[0] - start[0]) / length
  const v = (end[1] - start[1]) / length
  const x = point[0] - start[0]
  const y = point[1] - start[1]
  const along = x * u + y * v
  if (item.type === 'datum_feature') {
    const horizontal = Math.abs(end[1] - start[1]) <= epsilon && Math.abs(dx) <= epsilon
    const vertical = Math.abs(end[0] - start[0]) <= epsilon && Math.abs(dy) <= epsilon
    if (!horizontal && !vertical) throw new Error('基准引线须垂直于水平或竖直的轮廓边。')
    const half = height * 0.6
    if (Math.abs(x * v - y * u) > epsilon || along < half - epsilon || along > length - half + epsilon) {
      throw new Error('基准三角形底边须完整落在指定轮廓边上。')
    }
    return
  }
  if (Math.abs(x * v - y * u) > epsilon || along < -epsilon || along > length + epsilon) {
    throw new Error('引线箭头未落在指定轮廓边上。')
  }
  if (Math.abs(dx * v - dy * u) <= epsilon) throw new Error('引线与轮廓边重合，请调整折点。')
}

function checkExtent(item: Callout, bounds: Bounds) {
  const points: Point[] = [item.point, item.base]
  if (item.type === 'surface_finish') {
    const { lines, insert, anchor } = surfaceGeometry(item)
    points.push(...lines.flat(), insert, [2 * anchor[0] - insert[0], insert[1] + item.height])
  } else {
    const dx = item.base[0] - item.point[0]
    const dy = item.base[1] - item.point[1]
    const scale = item.height / Math.hypot(dx, dy)
    for (const side of [-0.15, 0.15]) {
      points.push([item.point[0] + (0.8 * dx - side * dy) * scale, item.point[1] + (0.8 * dy + side * dx) * scale])
    }
  }
  assertDrawingWithinSheet([{ type: 'polyline', points }], bounds)
}

function checkDatumReferences(entities: DrawingEntity[]) {
  const features = entities.filter(item => item.type === 'datum_feature')
  if (!features.length) return
  const labels = new Set(features.map(item => item.datum))
  if (labels.size !== features.length) throw new Error('同一张图纸的基准标识不能重复。')
  for (const frame of entities) {
    if (frame.type !== 'feature_control_frame') continue
    const seen = new Set<string>()
    for (const cell of frame.cells) {
      if (!('datum' in cell)) continue
      if (seen.has(cell.datum)) throw new Error('同一形位公差框的基准不能重复。')
      if (!labels.has(cell.datum)) throw new Error('缺少形位公差框对应的基准标识 ' + cell.datum)
      seen.add(cell.datum)
    }
  }
}

/** Validate after unique IDs and explicit or inferred drawing bounds have been resolved. */
export function validateCallouts(entities: DrawingEntity[], bounds: Bounds | undefined) {
  checkDatumReferences(entities)
  const byId = new Map(entities.map(item => [item.id, item]))
  for (const item of entities) {
    if (item.type !== 'leader' && item.type !== 'surface_finish' && item.type !== 'datum_feature') continue
    const target = byId.get(item.targetId)
    if (!target) throw new Error('找不到引线指向的轮廓。')
    checkTarget(item, target)
    if (item.type === 'leader') {
      const frame = byId.get(item.annotationId)
      if (frame?.type !== 'feature_control_frame') throw new Error('引线须关联本图的形位公差框。')
      const [x, y] = frame.insert
      if (x - item.base[0] < item.height || Math.abs(y + frame.height / 2 - item.base[1]) > epsilon) {
        throw new Error('引线折点应在形位公差框左侧中点的水平线上，并留出一个字高。')
      }
    }
    if (bounds && item.type !== 'datum_feature') checkExtent(item, bounds)
  }
}
