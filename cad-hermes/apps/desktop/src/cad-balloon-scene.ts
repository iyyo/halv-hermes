/** 将已归档的阀杆、法兰图元投影为可排布检验气泡的模型空间图面。 */
import { balloonScene as sceneSchema, type BalloonBox, type BalloonPoint, type BalloonScene } from './cad-balloon-contract.ts'
import { frameAnnotation, positionDatumDimensions } from './cad-balloon-frame.ts'
import {
  angularDimensionGeometry, datumAnnotation, dimensionGeometry, frameLeaderGeometry, noteLabel,
  radiusDimensionGeometry, surfaceAnnotation, textObstacle,
} from './cad-balloon-geometry.ts'
import type { InspectionItem, InspectionSheet } from './cad-inspection-contract.ts'
import { parseLocalDrawing } from './cad-local-drawing.ts'
import { entityBounds } from './cad-sheet-bounds.ts'

type Drawing = ReturnType<typeof parseLocalDrawing>
type Entity = Drawing['entities'][number]
type Circle = Extract<Entity, { type: 'circle' | 'arc' }>
type Dimension = Extract<Entity, {
  type: 'linear_dimension' | 'angular_dimension' | 'radius_dimension' | 'surface_finish' | 'feature_control_frame' | 'datum_feature'
}>
type Edge = Circle | Extract<Entity, { type: 'line' }>

const modelLayers = new Set([
  'HOLES_EXTRA', 'HOLES_REAR', 'RECESS_EXTRA', 'RECESS_REAR', 'TAPER_EXTRA', 'TAPER_REAR',
  '0', 'OUTLINE', 'SECTION', 'HOLES', 'TAPER_PIN', 'COUNTERBORE', 'COUNTERSINK', 'RAISED_FACE', 'THREAD', 'HIDDEN',
])
const outlineLimit = 8192

function validatedDrawing(drawing: unknown): Drawing {
  try {
    return parseLocalDrawing(JSON.stringify(drawing))
  } catch (error) {
    throw new Error('气泡图的图元清单无效，请核对原图。', { cause: error })
  }
}

function sweepDegrees(item: Circle) {
  if (item.type === 'circle') return 360
  const delta = item.end_angle - item.start_angle
  if (Math.abs(delta) >= 360) return 360
  return (delta % 360 + 360) % 360
}

function roundPath(item: Circle, dashed: boolean, scale: number) {
  const { center: [x, y], radius } = item
  const point = (degrees: number) => {
    const angle = degrees * Math.PI / 180
    return [x + radius * Math.cos(angle), y + radius * Math.sin(angle)].join(' ')
  }
  const arc = ' A' + String(radius) + ' ' + String(radius) + ' 0 '
  const sweep = sweepDegrees(item)
  if (item.type === 'arc' && sweep < 360) {
    const flag = sweep > 180 ? '1 1 ' : '0 1 '
    return 'M' + point(item.start_angle) + arc + flag + point(item.end_angle)
  }
  // 背面沉孔和凸台沿用原图层，按圆周分段保留背面虚线。
  if (dashed) {
    const count = Math.min(128, Math.max(6, Math.round(2 * Math.PI * radius / (9 * scale))))
    const step = 360 / count
    return Array.from({ length: count }, (_, i) =>
      'M' + point(i * step) + arc + '0 1 ' + point((i + 2 / 3) * step)).join(' ')
  }
  const right = [x + radius, y].join(' ')
  const left = [x - radius, y].join(' ')
  return 'M' + right + arc + '0 1 ' + left + arc + '0 1 ' + right + ' Z'
}

function shapePath(item: Exclude<Entity, Dimension | { type: 'text' }>, dashed: boolean, scale: number) {
  switch (item.type) {
    case 'line':
      return 'M' + item.start.join(' ') + ' L' + item.end.join(' ')
    case 'circle':
    case 'arc':
      return roundPath(item, dashed, scale)
    case 'polyline':
    case 'hatch': {
      const end = item.type === 'hatch' || item.closed ? ' Z' : ''
      return 'M' + item.points.map(point => point.join(' ')).join(' L') + end
    }
    default:
      throw new Error('气泡图含当前阀杆或法兰不支持的图元，请核对原图。')
  }
}

function annotationStyle(entities: Entity[], part: InspectionSheet['part']) {
  const stem = part === 'stem'
  const details = entities.some(item => item.id?.startsWith('stem-detail-'))
  const holes = new Map<string, number>()
  let diameter = 0
  let length = 0
  for (const item of entities) {
    if (item.type === 'circle' && ['HOLES', 'HOLES_EXTRA', 'HOLES_REAR'].includes(item.layer ?? '')) {
      const prefix = item.id?.match(/^g\d+-/u)?.[0] ?? ''
      const dimension = prefix + 'hole-dimension'
      holes.set(dimension, (holes.get(dimension) ?? 0) + 1)
    }
    if (item.type === 'circle' && item.id === 'outer') diameter = item.radius * 2
    if (item.type !== 'linear_dimension' || !item.expected) continue
    if (item.id === 'total-length') length = item.expected
    if (item.id?.startsWith('segment-') && item.id.endsWith('-diameter')) {
      diameter = Math.max(diameter, item.expected)
    }
  }
  // 与交付器的图纸比例相同。旧清单的全图尺寸可能没有 expected。
  let scale = 1
  if (stem && length && diameter) scale = Math.max(0.3, Math.min(length / 180, diameter / 40))
  if (!stem && diameter) scale = diameter / 200
  return { stem, details, holes, scale }
}

function dimensionText(item: Extract<Dimension, { type: 'linear_dimension' }>,
  style: ReturnType<typeof annotationStyle>, characteristic?: InspectionItem) {
  const { id = '', start, end, expected, angle } = item
  const radians = (angle % 360) * Math.PI / 180
  const projected = Math.abs((end[0] - start[0]) * Math.cos(radians) + (end[1] - start[1]) * Math.sin(radians))
  const digits = (expected ?? projected).toFixed(style.stem ? 3 : 8).replace(/0+$/u, '').replace(/\.$/u, '')
  if (id === 'total-length') return '(' + digits + ')'
  if (/^(?:g\d+-)?pitch-dimension$/u.test(id)) return 'PCD Ø' + digits
  const count = style.holes.get(id)
  if (count) return String(count) + '×Ø' + digits
  if (id.startsWith('segment-') && id.endsWith('-diameter')) {
    const grade = characteristic?.designation
    return 'Ø' + digits + (grade ? ' ' + grade : '')
  }
  if (/-(?:diameter|drillDiameter|rootDiameter|outerDiameter|seatDiameter)-dimension$/u.test(id) ||
      /^(?:g\d+-)?taper-other-dimension$/u.test(id) ||
      ['outer-dimension', 'bore-dimension', 'hole-dimension'].includes(id)) return 'Ø' + digits
  return digits
}

type PlacedDimension = ReturnType<typeof dimensionGeometry> & { datums?: BalloonScene['texts'] }

function placedDimension(entity: Dimension, style: ReturnType<typeof annotationStyle>, item?: InspectionItem): PlacedDimension {
  const anchor = item?.readback?.anchor
  if (entity.type === 'feature_control_frame') return frameAnnotation(entity, anchor)
  if (entity.type === 'datum_feature') return datumAnnotation(entity)
  if (entity.type === 'surface_finish') {
    const surface = surfaceAnnotation(entity, anchor)
    if (surface.circle) {
      const circle = { type: 'circle' as const, ...surface.circle }
      surface.d += ' ' + roundPath(circle, false, style.scale)
      surface.obstacles.push(boundsOf(circle))
    }
    return surface
  }
  if (entity.type === 'radius_dimension') return radiusDimensionGeometry(entity, anchor)
  if (entity.type === 'angular_dimension') return angularDimensionGeometry(entity, anchor)
  const text = dimensionText(entity, style, item)
  const id = entity.id?.replace(/^g\d+-/u, '')
  return dimensionGeometry(id && id !== entity.id ? { ...entity, id } : entity, { ...style, text, anchor })
}

function boundsOf(entity: Entity): BalloonBox {
  const bounds = entityBounds(entity)
  if (!bounds) throw new Error('无法确定气泡图的图元范围。')
  const [left, bottom, right, top] = bounds
  return { left, bottom, right, top }
}

function enclosure(areas: BalloonBox[]): BalloonBox {
  let left = Infinity
  let bottom = Infinity
  let right = -Infinity
  let top = -Infinity
  for (const box of areas) {
    left = Math.min(left, box.left)
    bottom = Math.min(bottom, box.bottom)
    right = Math.max(right, box.right)
    top = Math.max(top, box.top)
  }
  return { left, bottom, right, top }
}

function canvas(areas: BalloonBox[], sheet: Drawing['sheet']) {
  let { left, bottom, right, top } = enclosure(areas)
  if (sheet) [left, bottom, right, top] = sheet.bounds
  const radius = Math.max(right - left, top - bottom) / 60
  const margin = sheet ? 0 : 4 * radius
  const box = { left: left - margin, bottom: bottom - margin, right: right + margin, top: top + margin }
  return { box, radius }
}

function modelEdges(entities: Entity[]) {
  const edges: Edge[] = []
  for (const item of entities) {
    if (!modelLayers.has(item.layer ?? '0')) continue
    if (item.type === 'line' || item.type === 'circle' || item.type === 'arc') edges.push(item)
    if (item.type !== 'polyline') continue
    for (const [i, start] of item.points.entries()) {
      const end = item.points[i + 1] ?? (item.closed ? item.points[0] : undefined)
      if (end) edges.push({ type: 'line', start, end })
    }
  }
  return edges
}

// 水平、竖直线只需一个框。斜线限制短边，圆弧限制弧长及每段扫角。
function pieces(edge: Edge, step: number) {
  if (edge.type === 'line') {
    const dx = Math.abs(edge.end[0] - edge.start[0])
    const dy = Math.abs(edge.end[1] - edge.start[1])
    return Math.max(1, Math.ceil(Math.min(dx, dy) / step))
  }
  const sweep = sweepDegrees(edge)
  const length = edge.radius * sweep * Math.PI / 180
  return Math.max(1, Math.ceil(sweep / 30), Math.ceil(length / step))
}

function outlinePieces(edge: Edge, count: number, boxes: BalloonBox[]) {
  if (count === 1) {
    boxes.push(boundsOf(edge))
    return
  }
  if (edge.type === 'line') {
    const { start, end } = edge
    let from = start
    for (let i = 1; i <= count; i++) {
      const to: BalloonPoint = [
        start[0] + (end[0] - start[0]) * i / count,
        start[1] + (end[1] - start[1]) * i / count,
      ]
      boxes.push(boundsOf({ type: 'line', start: from, end: to }))
      from = to
    }
    return
  }
  const first = edge.type === 'arc' ? edge.start_angle % 360 : 0
  const step = sweepDegrees(edge) / count
  for (let i = 0; i < count; i++) {
    // 复用出图边界计算，包含跨零弧段及段内的水平、竖直极值。
    boxes.push(boundsOf({ type: 'arc', center: edge.center, radius: edge.radius,
      start_angle: first + i * step, end_angle: first + (i + 1) * step }))
  }
}

function outlineBoxes(entities: Entity[], radius: number) {
  const edges = modelEdges(entities)
  const boxes: BalloonBox[] = []
  // 极密折线合并相邻边。常规图给每条边预留一框，剩余按所需精度分配。
  if (edges.length > outlineLimit) {
    const stride = Math.ceil(edges.length / outlineLimit)
    for (let i = 0; i < edges.length; i += stride) {
      boxes.push(enclosure(edges.slice(i, i + stride).map(boundsOf)))
    }
    return boxes
  }
  const parts = edges.map(edge => pieces(edge, radius / 5))
  const extra = parts.reduce((sum, count) => sum + count - 1, 0)
  const share = Math.min(1, (outlineLimit - edges.length) / Math.max(1, extra))
  for (const [i, edge] of edges.entries()) {
    const count = 1 + Math.floor(((parts[i] ?? 1) - 1) * share)
    outlinePieces(edge, count, boxes)
  }
  return boxes
}

/**
 * @param drawing 同版图纸特性清单中未经裁剪的 drawing。
 * @param sheet 已核对版次及 DWG 摘要的检验特性。
 * @returns 毫米、Y 轴向上的图面。outlines 用于气泡优先避让，obstacles 保护文字和尺寸。
 */
export function balloonScene(drawing: unknown, sheet: InspectionSheet): BalloonScene {
  const model = validatedDrawing(drawing)
  if (model.drawing_id && model.drawing_id !== sheet.drawingId) throw new Error('气泡图与检验特性的图纸不匹配。')
  const style = annotationStyle(model.entities, sheet.part)
  const items = new Map(sheet.characteristics.map(item => [item.dimensionId, item]))
  const position = model.requirements?.find(row => row.id === 'position')
  const frames = new Map(model.entities.filter(entity => entity.type === 'feature_control_frame').map(frame => [frame.id, frame]))
  const anchors = new Map<string, BalloonPoint>()
  const lineAnchors = new Map<string, BalloonPoint>()
  const paths: BalloonScene['paths'] = []
  const texts: BalloonScene['texts'] = []
  const obstacles: BalloonBox[] = []
  const areas: BalloonBox[] = []
  for (const entity of model.entities) {
    const layer = entity.layer ?? '0'
    if (entity.type === 'leader') {
      const frame = frames.get(entity.annotationId)
      if (!frame) throw new Error('引线须关联本图的形位公差框。')
      const leader = frameLeaderGeometry(entity, frame)
      paths.push({ layer, d: leader.d })
      obstacles.push(...leader.obstacles)
      continue
    }
    if (entity.type !== 'text' && entity.type !== 'datum_feature' && entity.type !== 'surface_finish' &&
        entity.type !== 'feature_control_frame' && entity.type !== 'linear_dimension' &&
        entity.type !== 'angular_dimension' && entity.type !== 'radius_dimension') {
      const dashed = model.layers?.[layer]?.linetype === 'DASHED'
      paths.push({ d: shapePath(entity, dashed, style.scale), layer })
      const area = boundsOf(entity)
      areas.push(area)
      if (layer === 'CUT' || entity.id?.startsWith('position-')) obstacles.push(area)
      continue
    }
    const item = items.get(entity.id ?? '')
    let label: BalloonScene['texts'][number]
    let datums: BalloonScene['texts'] = []
    if (entity.type === 'text') {
      label = noteLabel(entity)
    } else {
      const dimension = placedDimension(entity, style, item)
      if (item && dimension.lineAnchor) lineAnchors.set(item.dimensionId, dimension.lineAnchor)
      paths.push({ layer, d: dimension.d })
      obstacles.push(...dimension.obstacles)
      datums = dimension.datums ?? []
      if (datums.length && !model.entities.some(row => row.type === 'datum_feature')) {
        throw new Error('位置度公差框缺少对应的基准标识。')
      }
      label = dimension.label
    }
    if (label.text.length > 2000 || /\p{Cc}|<\/?[a-z!]/iu.test(label.text)) {
      throw new Error('气泡图标注须为单行纯文本，请核对原图。')
    }
    if (item) anchors.set(item.dimensionId, item.readback?.anchor ?? label.at)
    const bounds = label.bounds ?? textObstacle(label)
    texts.push({ ...label, bounds }, ...datums)
    obstacles.push(bounds)
  }
  const extent = canvas(areas.concat(obstacles), model.sheet)
  const outer = model.entities.find(item => item.id === 'outer')
  const flange = sheet.part === 'flange' && outer?.type === 'circle'
    ? { center: outer.center, radius: outer.radius } : undefined
  const result = sceneSchema.safeParse({
    ...extent, paths, texts, obstacles, outlines: outlineBoxes(model.entities, extent.radius),
    ...(position && { positionDatumDimensions: positionDatumDimensions(
      position.entities, model.entities, items.get('position-dimension')?.featureId) }),
    ...(flange && { flange }),
    anchors: Object.fromEntries(anchors), lineAnchors: Object.fromEntries(lineAnchors),
  })
  if (!result.success) throw new Error('气泡图坐标或图框无效，请核对原图。')
  return result.data
}
