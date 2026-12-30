/** Arrange 1:1 machining details above the stem without moving the longitudinal datum. */
import { entityBounds } from './cad-sheet-bounds.ts'
import { stemThreadDetail } from './cad-stem-thread.ts'
import { stemCenterHoleDetail } from './cad-stem-center-hole.ts'
import { stemChamferDetail, stemSlotDetail, stemSquareDetail } from './cad-stem-machining.ts'
import { stemSurfaces } from './cad-stem-surfaces.ts'
import type { StemDetail, StemDetailContext, StemPoint } from './cad-stem-detail.ts'
import type { stemModel } from './cad-stem-model.ts'
import type { StemSquare, StemThread } from './cad-stem-features.ts'

type Model = ReturnType<typeof stemModel>
type Segment = StemDetailContext['segment']

/** 同版端视图及检验要求共用的方头注法。 */
export function squareLabel(square: StemSquare) {
  return `□${square.side}  转角 ${square.angleDegrees}°`
}

/** 识读内核会提取规格，原图还需核对完整的旋向注记。 */
export function threadCallout(thread: StemThread) {
  const spec = `M${thread.diameter}×${thread.pitch}-${thread.grade}`
  return { spec, label: spec + (thread.hand === 'left' ? ' 左旋' : ' 右旋') }
}

function describe(segment: Segment, outerGaps: 2 | 3) {
  const { thread, square, slot, centerHole, chamfer } = segment
  if (chamfer) return {
    kind: 'chamfer', name: '外圆倒角', original: chamfer.original,
    label: `${chamfer.size}×${chamfer.angleDegrees}°`, draw: stemChamferDetail,
  }
  if (centerHole) return {
    kind: 'centerHole', name: 'B 型中心孔', original: centerHole.original,
    label: `B${centerHole.diameter}/${centerHole.outerDiameter} 中心孔`,
    draw: (context: StemDetailContext) => stemCenterHoleDetail(context, outerGaps),
  }
  if (thread) return {
    kind: 'thread', name: thread.kind === 'internal' ? '内螺纹' : '外螺纹',
    original: thread.original, label: threadCallout(thread).label, draw: stemThreadDetail,
  }
  if (square) return {
    kind: 'square', name: '方头', original: square.original, label: squareLabel(square), draw: stemSquareDetail,
  }
  if (slot) return {
    kind: 'slot', name: '轴向长圆键槽', original: slot.original, label: '正面  槽长按两端外缘计', draw: stemSlotDetail,
  }
}

function detailBounds({ detail, dimensions }: StemDetail) {
  const boxes = [...detail, ...dimensions.map(item => ({ ...item, type: 'linear_dimension' }))].map((item) => {
    if ('insert' in item) {
      const [x, y] = item.insert
      return [x, y, x + item.text.length * item.height, y + item.height] as const
    }
    const bounds = entityBounds(item)
    if (!bounds) throw new Error('无法确定阀杆详图范围。')
    return bounds
  })
  const left = Math.min(...boxes.map(item => item[0]))
  const bottom = Math.min(...boxes.map(item => item[1]))
  const right = Math.max(...boxes.map(item => item[2]))
  const top = Math.max(...boxes.map(item => item[3]))
  return { left, bottom, width: right - left, height: top - bottom }
}

function planViews({ segments, maxRadius, gap }: Model, outerGaps: 2 | 3) {
  return segments.flatMap((segment, index) => {
    const feature = describe(segment, outerGaps)
    if (!feature) return []
    const left = index === 0
    const context = { segment, left, cx: 0, cy: 0, maxRadius, gap }
    const shape = feature.draw(context)
    const bounds = detailBounds(shape)
    const end = feature.kind === 'slot' ? '' : left ? '左端' : '右端'
    const title = segment.name + ' · ' + end + feature.name
    const notes = [title, feature.label, ...shape.notes]
    const width = Math.max(bounds.width, ...notes.map(line => line.length * gap * 0.3))
    return [{
      ...feature, context, bounds, notes, width, title, index,
      height: bounds.height + notes.length * gap * 0.55,
      id: `stem-detail-${index + 1}-${feature.kind}`,
    }]
  })
}

type Plan = ReturnType<typeof planViews>[number]

function slotRadius(id: string, path: string, detail: StemDetail['detail'], context: StemDetailContext) {
  const arc = detail.find(item => item.id === 'right-arc-plan')
  if (arc?.type !== 'arc') throw new Error('键槽详图缺少右端圆弧。')
  const { center, radius } = arc
  const { gap, segment } = context
  const dx = radius * 0.6 + gap * 0.8
  // Leave room below the shaft for the full rotated reference, including fractional radii.
  const dy = segment.radius + gap * (0.75 + String(radius).length * 0.1)
  const ratio = radius / Math.hypot(dx, dy)
  const point: StemPoint = [center[0] + dx * ratio, center[1] - dy * ratio]
  const base: StemPoint = [center[0] + dx, center[1] - dy]
  return {
    type: 'radius_dimension' as const, id: id + '-radius-dimension', layer: 'DIMENSIONS',
    source: path + '.width', targetId: id + '-' + arc.id, center, expected: radius, reference: true,
    point, base, height: gap / 4,
  }
}

function placeView(plan: Plan, x: number, y: number) {
  const { bounds, context, title, id, kind, original, notes, width } = plan
  const { gap, segment } = context
  const cx = x + (width - bounds.width) / 2 - bounds.left
  const cy = y - bounds.bottom
  const { main, detail, dimensions, profileTop } = plan.draw({ ...context, cx, cy })
  const path = segment.path + '.' + kind
  const viewId = id + '-view'
  const source = { path, original: original ?? null, status: '待核对原始要求' }
  const elements = [
    ...main.map(item => ({ ...item, source: { ...source, viewId: 'longitudinal-profile' }, id: id + '-main-' + item.id })),
    ...detail.map(item => ({ ...item, source: { ...source, viewId }, id: id + '-' + item.id })),
    ...notes.map((text, i) => ({
      type: 'text' as const, layer: 'NOTES', text, height: i ? gap / 4 : gap * 0.3, source: { ...source, viewId },
      id: id + '-note-' + String(i), insert: [x, y + plan.height + gap * (0.6 - i * 0.55)],
    })),
  ]
  const linear = dimensions.map(item => ({
    type: 'linear_dimension' as const, layer: 'DIMENSIONS', source: path + '.' + item.parameter,
    id: id + '-' + item.parameter + '-dimension', start: item.start, end: item.end,
    base: item.base, angle: item.angle, expected: item.nominal,
  }))
  const measurements = segment.slot ? [...linear, slotRadius(id, path, detail, context)] : linear
  const values = dimensions.map(item => ({
    parameter: item.parameter, name: item.name, nominal: item.nominal, unit: 'mm',
    dimensionId: id + '-' + item.parameter + '-dimension',
  }))
  if (segment.thread) values.push({
    parameter: 'pitch', name: '螺距', nominal: segment.thread.pitch, unit: 'mm', dimensionId: id + '-note-1',
  })
  if (segment.square) values.push({
    parameter: 'angleDegrees', name: '方头转角', nominal: segment.square.angleDegrees, unit: '°', dimensionId: id + '-note-1',
  })
  if (segment.chamfer) values.push({
    parameter: 'angleDegrees', name: '倒角角度', nominal: segment.chamfer.angleDegrees, unit: '°', dimensionId: id + '-note-1',
  })
  if (segment.slot) values.push({
    parameter: 'radius', name: '槽端半径', nominal: segment.slot.width / 2, unit: 'mm', dimensionId: id + '-radius-dimension',
  })
  const baseIds = ['stem-profile', ...elements.map(item => item.id)]
  const featureId = segment.thread ? id + '-' + segment.thread.kind : id
  const primary = detail.find(item => item.type !== 'hatch')
  if (!primary) throw new Error('阀杆加工详图缺少实体。')
  // 改倒角尺寸时，角度的检验依据仍为原角度，避免把整条注法都标成改动。
  const requirementTitle = segment.chamfer ? title : `${title} ${plan.label}`
  const requirements = values.map(value => ({
    id: 'req-' + featureId + '-' + value.parameter,
    statement: value.parameter === 'radius' && segment.slot
      ? `${segment.name} · 槽端半径由槽宽 ${segment.slot.width} mm 折半得出`
      : `${requirementTitle} · ${value.name} ${value.nominal} ${value.unit}`,
    source: { ...source, path: path + '.' + (value.parameter === 'radius' ? 'width' : value.parameter) },
    scope: value.parameter === 'radius' ? 'reference' : 'required',
    entities: baseIds.includes(value.dimensionId) ? baseIds : [...baseIds, value.dimensionId],
  }))
  return {
    index: plan.index, id: featureId, kind, title, viewId, segment, source, profileTop, values, requirements,
    entityId: id + '-' + primary.id, mainIds: elements.slice(0, main.length).map(item => item.id),
    detailIds: [...elements.slice(main.length), ...measurements].map(item => item.id),
    entities: [...elements, ...measurements],
  }
}

/** Lay out each row from actual geometry, reserving space for text and short-dimension arrows. */
export function stemDetailViews(model: Model, outerGaps: 2 | 3 = 3) {
  const plans = planViews(model, outerGaps)
  const { totalLength, maxRadius, gap } = model
  const rows: Plan[][] = []
  let used = 0
  for (const plan of plans) {
    if (!rows.length || used + plan.width > totalLength + 15 * gap) {
      rows.push([])
      used = 0
    }
    rows.at(-1)?.push(plan)
    used += plan.width + 2 * gap
  }
  let bottom = maxRadius + gap * 3 + stemSurfaces(model).clearance + model.datumClearance
  return rows.flatMap((row) => {
    const rowWidth = row.reduce((sum, plan) => sum + plan.width, (row.length - 1) * 2 * gap)
    let x = (totalLength - rowWidth) / 2
    const height = Math.max(...row.map(plan => plan.height))
    const views = row.map((plan) => {
      const view = placeView(plan, x, bottom + height - plan.height)
      x += plan.width + 2 * gap
      return view
    })
    bottom += height + 3.5 * gap
    return views
  })
}

/** Use the machined end profiles for edges, extension lines and inspection indices. */
export function stemProjection(model: Model) {
  const views = stemDetailViews(model)
  if (!views.length) return { ...model, views }
  const byIndex = new Map(views.map(view => [view.index, view]))
  const top: StemPoint[] = []
  const starts = model.segments.map((segment, index) => {
    const start = top.length
    const { radius, end } = segment
    const points = byIndex.get(index)?.profileTop
    if (points) top.push(...points)
    else top.push([segment.start, radius], [end, radius])
    return start
  })
  const profile = [...top, ...top.toReversed().map(([x, y]): StemPoint => [x, -y])]
  const edgePair = (edge: number) => [edge, profile.length - 2 - edge]
  const edgeStart = (index: number) => {
    const start = starts[index]
    if (start === undefined) throw new Error('找不到阀杆轴段对应的轮廓边。')
    return start
  }
  const leftCutEdges = (byIndex.get(0)?.profileTop?.length ?? 2) - 2
  const segments = model.segments.map((item, i) => ({
    ...item, edgeIndices: edgePair(edgeStart(i) + (i === 0 ? leftCutEdges : 0)),
  }))
  const shoulders = model.shoulders.map((item, i) => ({ ...item, edgeIndices: edgePair(edgeStart(i + 1) - 1) }))
  const left = top[0]
  const right = top.at(-1)
  if (!left || !right) throw new Error('阀杆轮廓缺少端面。')
  const dimensions = model.dimensions.map((item) => {
    if (item.parameter === 'diameter') return item
    const start = item.start[0] === 0 ? [0, -left[1]] as StemPoint : item.start
    const end = item.end[0] === model.totalLength ? [model.totalLength, -right[1]] as StemPoint : item.end
    return { ...item, start, end }
  })
  return { ...model, views, profile, segments, shoulders, dimensions }
}
