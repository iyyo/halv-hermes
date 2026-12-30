/** 阀杆检验定位沿用出图投影和实体 ID，局部详图只做平移。 */
import type { InspectionItem, InspectionPosition } from '../cad-inspection-contract.ts'
import { entityBounds } from '../cad-sheet-bounds.ts'
import type { StemPoint } from '../cad-stem-detail.ts'
import { stemModel, type StemRecipe } from '../cad-stem-model.ts'
import { shaftSurface, stemSurfaces } from '../cad-stem-surfaces.ts'
import { stemProjection } from '../cad-stem-views.ts'
import { surfaceGeometry } from '../cad-surface-geometry.ts'

type View = ReturnType<typeof stemProjection>['views'][number]
type Entity = View['entities'][number]
type Dimension = Pick<Extract<Entity, { type: 'linear_dimension' }>, 'start' | 'end' | 'base' | 'angle'>

function geometry(view: View, main: boolean) {
  const ids = new Set(main ? view.mainIds : view.detailIds)
  return view.entities.filter(entity => entity.type !== 'text' && entity.type !== 'linear_dimension' &&
    entity.type !== 'radius_dimension')
    .filter(entity => ids.has(entity.id))
}

/** 可直接落在 SVG 图纸坐标中的轮廓、轴线或材料区。 */
export type StemGeometry = ReturnType<typeof geometry>[number]

/**
 * @param recipe 当前版本的轴段及加工参数。
 * @returns 与出图共用的轮廓、尺寸、特征和按实际投影裁切的选段区域。
 */
export function inspectionProjection(recipe: StemRecipe) {
  const model = stemProjection(stemModel(recipe))
  const features = new Map(model.views.map(view => [view.index, view]))
  const surfaces = new Map(stemSurfaces(model).surfaces.map(row => [row.featureId, row.entity]))
  const targets = model.segments.map((segment, index) => {
    const { start, end, radius, name, id } = segment
    const view = features.get(index)
    const top: StemPoint[] = view?.profileTop ?? [[start, radius], [end, radius]]
    const points = [...top, ...top.toReversed().map(([x, y]) => [x, -y])].join(' ')
    const entity = surfaces.get(id)
    const surface = entity && { ...shaftSurface(segment, index === 0), entity }
    return { id, name, points, surface, featureId: view?.id, edges: view ? geometry(view, true) : [] }
  })
  return { ...model, targets }
}

/**
 * @param arc CAD 逆时针圆弧，外层 SVG 统一翻转 Y 轴。
 * @returns 保留大弧与跨零度弧的 SVG 路径。
 */
export function arcPath(arc: Extract<StemGeometry, { type: 'arc' }>) {
  const { center, radius, start_angle: start, end_angle: end } = arc
  function point(degrees: number) {
    const angle = degrees * Math.PI / 180
    return [center[0] + radius * Math.cos(angle), center[1] + radius * Math.sin(angle)].join(' ')
  }
  const large = (end - start + 360) % 360 > 180 ? 1 : 0
  return `M ${point(start)} A ${radius} ${radius} 0 ${large} 1 ${point(end)}`
}

// 投到尺寸基线上，段长、总长和有高差的槽深均保留实际的尺寸界线。
function dimensionLine({ start, end, base, angle }: Dimension): StemPoint[] {
  const radians = angle * Math.PI / 180
  const dx = Math.cos(radians)
  const dy = Math.sin(radians)
  function foot([x, y]: StemPoint): StemPoint {
    const distance = (x - base[0]) * dx + (y - base[1]) * dy
    return [base[0] + dx * distance, base[1] + dy * distance]
  }
  return [start, foot(start), foot(end), end]
}

function detailLine(view: View, entities: StemGeometry[], dimension: Entity, position?: InspectionPosition): StemPoint[] {
  if (dimension.type === 'radius_dimension') return [dimension.center, dimension.point]
  const square = view.segment.square
  const stock = entities.find(entity => entity.type === 'circle')
  // 两组对边共用同一个 CAD 标注。测点方向按沿 +X 观察定义，右端视图水平镜像。
  if (square && stock && position?.angleDegrees !== undefined &&
      view.values.some(value => value.dimensionId === dimension.id && value.parameter === 'side')) {
    const angle = position.angleDegrees * Math.PI / 180
    const dx = (view.index === 0 ? 1 : -1) * square.side / 2 * Math.cos(angle)
    const dy = square.side / 2 * Math.sin(angle)
    const [x, y] = stock.center
    return [[x - dx, y - dy], [x + dx, y + dy]] satisfies StemPoint[]
  }
  return dimension.type === 'linear_dimension' ? dimensionLine(dimension) : []
}

function pitchNote(view: View, dimension: Entity | undefined, minHeight: number) {
  if (!view.segment.thread || dimension?.type !== 'text' ||
      !view.values.some(value => value.dimensionId === dimension.id && value.parameter === 'pitch')) return
  const [x, y] = dimension.insert
  if (x === undefined || y === undefined) return
  return { ...dimension, x, y, height: Math.max(dimension.height, minHeight) }
}

function detailLayout(view: View, dimensionId?: string, position?: InspectionPosition, minTextHeight = 0) {
  const entities = geometry(view, false)
  const dimension = view.entities.find(entity => entity.id === dimensionId)
  const line = dimension ? detailLine(view, entities, dimension, position) : []
  const radius = dimension?.type === 'radius_dimension' ? dimension : undefined
  const note = pitchNote(view, dimension, minTextHeight)
  const boxes = entities.map(entityBounds).filter(box => box !== undefined)
  const xs = line.map(([x]) => x)
  const ys = line.map(([, y]) => y)
  if (note) {
    xs.push(note.x, note.x + note.height * note.text.length)
    ys.push(note.y + note.height)
  }
  const left = Math.min(...boxes.map(box => box[0]), ...xs)
  const bottom = Math.min(...boxes.map(box => box[1]), ...ys)
  const right = Math.max(...boxes.map(box => box[2]), ...xs)
  const top = Math.max(...boxes.map(box => box[3]), ...ys)
  const centerSize = view.segment.centerHole && dimension?.type === 'linear_dimension' ? dimension.expected : undefined
  return { entities, line, radius, note, centerSize, center: (left + right) / 2, bottom, width: right - left, height: top - bottom }
}

function previewLabel({ segment, index }: View) {
  if (segment.slot) return '正面键槽轴向详图与横剖预览'
  const end = index === 0 ? '左端' : '右端'
  if (segment.chamfer) return end + '外圆倒角剖面预览'
  if (segment.square) return end + '方头轴向详图与端视预览'
  if (segment.thread) return end + (segment.thread.kind === 'internal' ? '内螺纹剖面预览' : '外螺纹剖面预览')
  return end + '中心孔剖面预览'
}

/** 按出图布局保留当前轴段的整组详图，轴向与横向共用毫米比例。 */
export function stemFeaturePreview(recipe: StemRecipe, index: number) {
  const segment = recipe.segments[index]
  if (!segment || !(segment.slot || segment.thread || segment.square || segment.centerHole || segment.chamfer)) return
  const view = stemProjection(stemModel(recipe)).views.find(row => row.index === index)
  if (!view) return
  const { center, bottom, width, height, entities } = detailLayout(view)
  const margin = Math.max(width, height) / 20
  const viewBox = [center - width / 2 - margin, -bottom - height - margin, width + 2 * margin, height + 2 * margin]
  return { entities, viewBox: viewBox.join(' '), label: previewLabel(view), spacing: (height + 2 * margin) / 16 }
}

export function centerHolePreview(recipe: StemRecipe, index: number) {
  if (recipe.segments[index]?.centerHole) return stemFeaturePreview(recipe, index)
}

/**
 * @param model 当前版本投影。
 * @param item 选中的检验特性。
 * @param position 所选特性下的测点。
 * @param scale 缩小时围绕投影中心扩展视口，放大由滚动容器承载。
 * @returns 主视及当前详图的定位线、选中轴段与等比视窗。
 */
export function inspectionFocus(model: ReturnType<typeof inspectionProjection>, item: InspectionItem | undefined,
  position: InspectionPosition | undefined, scale = 1) {
  const { totalLength, maxRadius } = model
  const dimension = item && model.dimensions.find(entry => entry.id === item.dimensionId && entry.featureId === item.featureId)
  const surface = item && model.targets.find(target =>
    target.id === item.featureId && target.surface?.entity.id === item.dimensionId)?.surface
  const view = item && model.views.find(entry => entry.id === item.featureId &&
    entry.values.some(value => value.dimensionId === item.dimensionId))
  const point = item?.positions.find(entry => entry.id === position?.id)
  let label = point?.label ?? item?.name
  if (view?.segment.centerHole && item) label = view.title + ' · ' + item.name
  if (view?.segment.thread && item && !(label?.includes(view.title) && label.includes(item.name))) {
    label = item.name.includes(view.title) ? item.name : view.title + ' · ' + item.name
  }
  const detail = view && detailLayout(view, item.dimensionId, point, Math.max(totalLength, maxRadius * 2) / 30)
  const line = surface ? [surface.first, surface.last] : dimension ? dimensionLine(dimension) : []
  const symbol = surface && { ...surfaceGeometry(surface.entity), height: surface.entity.height }
  const extent = symbol?.lines.flat() ?? []
  if (symbol) {
    const { anchor, insert, height } = symbol
    extent.push(insert, [2 * anchor[0] - insert[0], insert[1] + height])
  }
  const left = Math.min(0, ...extent.map(([x]) => x))
  const right = Math.max(totalLength, ...extent.map(([x]) => x))
  const width = Math.max(right - left, detail?.width ?? 0)
  const unit = Math.max(width, maxRadius * 2) / 36
  const bottom = Math.min(-maxRadius, ...line.map(([, y]) => y), ...extent.map(([, y]) => y))
  const top = Math.max(maxRadius, ...extent.map(([, y]) => y)) + (detail ? detail.height + 3 * unit : 0)
  const center = (left + right) / 2
  const frameWidth = (width + 4 * unit) / scale
  const height = top - bottom + (symbol ? 4 : 6) * unit
  const y = -top - 2 * unit - (height / scale - height) / 2
  const viewBox = [center - frameWidth / 2, y, frameWidth, height / scale].join(' ')
  return {
    viewBox, unit, bottom, center, line, detail, detailY: maxRadius + 3 * unit - (detail?.bottom ?? 0),
    segmentId: surface ? item.featureId : view?.segment.id ?? dimension?.featureId, featureId: view?.id,
    label: surface ? item.name : view || dimension ? label : undefined, positionId: point?.id,
    surface: symbol,
  }
}
