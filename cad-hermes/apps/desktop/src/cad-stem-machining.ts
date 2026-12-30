/** 阀杆方头、端部倒角和正面轴向长圆键槽的主投影与加工详图。 */
import type { StemDetailContext, StemDetail } from './cad-stem-detail.ts'

type Point = [number, number]
type Entity = StemDetail['detail'][number]
type Slot = NonNullable<StemDetailContext['segment']['slot']>
type Project = (distance: number, height: number) => Point

function line(id: string, layer: 'OUTLINE' | 'HIDDEN' | 'CENTER' | 'NOTES', start: Point, end: Point): Entity {
  return { id, type: 'line', layer, start, end }
}

/**
 * 外圆 45° 倒角沿轴向和径向等量切除，段长仍量至端面。
 * @param ctx 首段或末段及其剖视图中心。
 * @returns 主视轮廓、倒角交线、局部剖面和轴向尺寸。
 */
export function stemChamferDetail(ctx: StemDetailContext): StemDetail {
  const { segment, left, cx, cy, gap } = ctx
  const { chamfer, radius, start, end } = segment
  if (!chamfer) throw new Error('倒角详图缺少加工参数。')
  const { size } = chamfer
  const direction = left ? 1 : -1
  const face = left ? start : end
  const land = Math.round((face + direction * size) * 1000) / 1000
  const faceRadius = Math.round((radius - size) * 2000) / 2000
  const span = Math.min(segment.length, size + gap)
  const at: Project = (x, y) => [cx + direction * (x - span / 2), cy + y]
  const step = Math.min(gap / 6, radius / 4, (span - size) / 3)
  const stop = span - step
  const points = [
    at(0, -faceRadius), at(size, -radius), at(stop, -radius), at(stop, -2 * step),
    at(stop - step, -step / 2), at(span, step / 2), at(stop, 2 * step), at(stop, radius),
    at(size, radius), at(0, faceRadius),
  ]
  if (!left) points.reverse()
  return {
    main: [line('rim', 'OUTLINE', [land, -radius], [land, radius])],
    profileTop: left
      ? [[start, faceRadius], [land, radius], [end, radius]]
      : [[start, radius], [land, radius], [end, faceRadius]],
    detail: [
      { id: 'material', type: 'hatch', layer: 'HATCH', points },
      { id: 'section', type: 'polyline', layer: 'SECTION', points, closed: true },
      line('axis', 'CENTER', at(-gap / 3, 0), at(span + gap / 3, 0)),
    ],
    dimensions: [{
      parameter: 'size', name: '倒角尺寸', nominal: size, angle: 0,
      start: at(0, faceRadius), end: at(size, radius), base: at(size / 2, radius + gap),
    }],
    notes: [],
  }
}

// 局部轴向图只截取加工段和一小段余料，折断线始终落在未加工的圆轴上。
function axialView(ctx: StemDetailContext, reach: number, headHeight?: number) {
  const { segment, left, cx, cy, gap } = ctx
  const { radius } = segment
  const square = headHeight !== undefined
  const direction = square && !left ? -1 : 1
  const viewSide = square ? -direction : 1
  const clearance = square ? 2 * gap : 3 * gap
  const span = Math.min(segment.length, reach + gap)
  const viewX = cx + viewSide * (span + clearance) / 2
  const axisX = cx - viewSide * (radius + clearance / 2)
  const at: Project = (x, y) => [axisX + direction * (x - span / 2), cy + y]
  const step = Math.min(gap / 6, radius / 4, (span - reach) / 3)
  const stop = span - step
  const points = [
    at(0, headHeight ?? radius),
    ...(square ? [at(reach, headHeight), at(reach, radius)] : []),
    at(stop, radius), at(stop, 2 * step), at(stop - step, step / 2), at(span, -step / 2),
    at(stop, -2 * step), at(stop, -radius),
    ...(square ? [at(reach, -radius), at(reach, -headHeight)] : []),
    at(0, -(headHeight ?? radius)),
  ]
  const extension = radius + gap / 4
  const detail: Entity[] = [
    { id: 'profile', type: 'polyline', layer: 'OUTLINE', points, closed: true },
    line('axis', 'CENTER', at(-gap / 4, 0), at(span + gap / 4, 0)),
    line('axis-x', 'CENTER', [viewX - extension, cy], [viewX + extension, cy]),
    line('axis-y', 'CENTER', [viewX, cy - extension], [viewX, cy + extension]),
  ]
  return { at, viewX, detail }
}

function slotEdges(slot: Slot, [x, y]: Point, suffix = ''): Entity[] {
  const radius = slot.width / 2
  const left = x + radius
  const right = x + slot.totalLength - radius
  return [
    line('top' + suffix, 'OUTLINE', [left, y + radius], [right, y + radius]),
    line('bottom' + suffix, 'OUTLINE', [left, y - radius], [right, y - radius]),
    { id: 'left-arc' + suffix, type: 'arc', layer: 'OUTLINE', center: [left, y], radius, start_angle: 90, end_angle: 270 },
    { id: 'right-arc' + suffix, type: 'arc', layer: 'OUTLINE', center: [right, y], radius, start_angle: 270, end_angle: 90 },
  ]
}

// 沿 +X 看，正面在右侧。槽口与外圆相交，深度基准仍是未切削外圆的切面。
function slotSection(slot: Slot, x: number, y: number, radius: number): Entity[] {
  const half = slot.width / 2
  const mouth = x + Math.sqrt(radius * radius - half * half)
  const floor = x + radius - slot.depth
  const top: Point = [mouth, y + half]
  const bottom: Point = [mouth, y - half]
  const upperCorner: Point = [floor, y + half]
  const lowerCorner: Point = [floor, y - half]
  const angle = Math.asin(half / radius)
  const degrees = angle * 180 / Math.PI
  // HATCH 只接受最多 128 个直边顶点。仅填充边界内接采样，剖面外轮廓保留真实圆弧。
  const chords = 124
  const rim = Array.from({ length: chords - 1 }, (_, index): Point => {
    const a = angle + (2 * Math.PI - 2 * angle) * (index + 1) / chords
    return [x + radius * Math.cos(a), y + radius * Math.sin(a)]
  })
  return [
    { id: 'material', type: 'hatch', layer: 'HATCH', points: [top, ...rim, bottom, lowerCorner, upperCorner] },
    { id: 'rim', type: 'arc', layer: 'SECTION', center: [x, y], radius, start_angle: degrees, end_angle: 360 - degrees },
    { id: 'recess', type: 'polyline', layer: 'SECTION', closed: false, points: [top, upperCorner, lowerCorner, bottom] },
  ]
}

/**
 * 从段左端及槽的两端外缘定位键槽，横剖经过直槽段。
 * @param ctx 已校验的轴段和局部详图中心。
 * @returns 主视槽轮廓、轴向详图、横剖和四个可编辑尺寸。
 */
export function stemSlotDetail(ctx: StemDetailContext): StemDetail {
  const { segment, cy, gap } = ctx
  const { slot, radius } = segment
  if (!slot) return { main: [], detail: [], dimensions: [], notes: [] }
  const { width, totalLength, offset, depth } = slot
  const reach = offset + totalLength
  const { at, viewX, detail } = axialView(ctx, reach)
  const tangent = reach - width / 2
  const surface = viewX + radius
  detail.push(...slotEdges(slot, at(offset, 0), '-plan'), ...slotSection(slot, viewX, cy, radius))
  return {
    main: slotEdges(slot, [segment.start + offset, 0]),
    detail,
    dimensions: [{
      parameter: 'width', name: '槽宽', nominal: width, angle: 90,
      start: at(tangent, -width / 2), end: at(tangent, width / 2), base: at(reach + 2 * gap, 0),
    }, {
      parameter: 'totalLength', name: '槽总长', nominal: totalLength, angle: 0,
      start: at(offset, 0), end: at(reach, 0), base: at(offset, radius + gap),
    }, {
      parameter: 'offset', name: '槽左边距', nominal: offset, angle: 0,
      start: at(0, -radius), end: at(offset, 0), base: at(0, -radius - gap),
    }, {
      parameter: 'depth', name: '槽深', nominal: depth, angle: 0,
      start: [surface - depth, cy + width / 2], end: [surface, cy], base: [surface, cy + radius + gap],
    }],
    notes: ['横剖沿 +X 看，槽深从外圆量至槽底。'],
  }
}

function squareEdges(at: Project, length: number, height: number, near: number, suffix = ''): Entity[] {
  const edges = [line('shoulder' + suffix, 'OUTLINE', at(length, -height), at(length, height))]
  // 0° 时棱边与轮廓重合，45° 时前后棱重合，优先绘制可见棱。
  if (Math.abs(near) < height) {
    edges.push(line('front' + suffix, 'OUTLINE', at(0, near), at(length, near)))
    if (near !== 0) edges.push(line('back' + suffix, 'HIDDEN', at(0, -near), at(length, -near)))
  }
  return edges
}

/**
 * 从方头所在端观察，右端端视图相对沿 +X 观察的定义水平镜像。
 * @param ctx 已校验的端部轴段、左右端和局部详图中心。
 * @returns 共用同一转角的主视轮廓、棱线、端视图、铣方长度与真实对边尺寸。
 */
export function stemSquareDetail(ctx: StemDetailContext): StemDetail {
  const { segment, left, cy, gap } = ctx
  const { square, radius, start, end } = segment
  if (!square) return { main: [], detail: [], dimensions: [], notes: [] }
  const { length, side, angleDegrees } = square
  const half = side / 2
  const radians = angleDegrees * Math.PI / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  const height = half * (cos + sin)
  const near = angleDegrees === 45 ? 0 : half * (sin - cos)
  const sign = left ? 1 : -1
  const face = left ? start : end
  const mainPoint: Project = (distance, y) => [Math.round((face + sign * distance) * 1000) / 1000, y]
  const shoulder = mainPoint(length, 0)[0]
  const { at, viewX, detail } = axialView(ctx, length, height)
  const rotate: Project = (u, v) => [viewX + sign * (u * cos - v * sin), cy + u * sin + v * cos]
  const upperLeft = rotate(-half, half)
  const upperRight = rotate(half, half)
  detail.push(
    ...squareEdges(at, length, height, near, '-plan'),
    { id: 'stock', type: 'circle', layer: 'OUTLINE', center: [viewX, cy], radius },
    { id: 'face', type: 'polyline', layer: 'SECTION', closed: true,
      points: [rotate(-half, -half), rotate(half, -half), upperRight, upperLeft] },
  )
  if (angleDegrees > 0) {
    const extension = radius + gap * 0.75
    detail.push(
      line('datum', 'NOTES', [viewX + sign * (radius + gap / 4), cy], [viewX + sign * extension, cy]),
      line('normal', 'NOTES', rotate(half, 0), rotate(extension, 0)),
      { id: 'angle', type: 'arc', layer: 'NOTES', center: [viewX, cy], radius: radius + gap / 2,
        start_angle: left ? 0 : 180 - angleDegrees, end_angle: left ? angleDegrees : 180 },
    )
  }
  return {
    main: squareEdges(mainPoint, length, height, near),
    profileTop: left
      ? [[start, height], [shoulder, height], [shoulder, radius], [end, radius]]
      : [[start, radius], [shoulder, radius], [shoulder, height], [end, height]],
    detail,
    dimensions: [{
      parameter: 'side', name: '方头对边', nominal: side, angle: left || angleDegrees === 0 ? angleDegrees : 180 - angleDegrees,
      start: upperLeft, end: upperRight, base: rotate(half, radius + gap),
    }, {
      parameter: 'length', name: '方头长度', nominal: length, angle: 0,
      start: at(0, -height), end: at(length, -radius), base: at(length / 2, -radius - gap),
    }],
    notes: [left ? '沿 +X 看逆时针计角。' : '沿 +X 看逆时针计角，右端视图中为顺时针。'],
  }
}
