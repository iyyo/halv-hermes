/** 模型空间中的标注、文字中心与引线避让范围，坐标和角度均保持 CAD 方向。 */
import type { BalloonBox, BalloonPoint, BalloonScene } from './cad-balloon-contract.ts'
import { frameAnnotation } from './cad-balloon-frame.ts'
import { axis, edgeFraction, textObstacle, textSize, textWidth } from './cad-balloon-text.ts'
import type { DrawingEntity as Entity } from './cad-drawing-entity.ts'
import { surfaceGeometry } from './cad-surface-geometry.ts'

export { textObstacle }

type Dimension = Extract<Entity, { type: 'linear_dimension' }>
type AngularDimension = Extract<Entity, { type: 'angular_dimension' }>
type RadiusDimension = Extract<Entity, { type: 'radius_dimension' }>
type Frame = Extract<Entity, { type: 'feature_control_frame' }>
type Label = BalloonScene['texts'][number]

function move([x, y]: BalloonPoint, [u, v]: BalloonPoint, along: number, across = 0): BalloonPoint {
  return [x + u * along - v * across, y + v * along + u * across]
}

/**
 * @param item 原图 TEXT 的左下插入点及字高。
 * @returns 与原文基线平行、可居中绘制的注释。
 */
export function noteLabel(item: Extract<Entity, { type: 'text' }>): Label {
  const { height, rotation: angle = 0 } = item
  const text = item.text.replaceAll('⌀', 'Ø')
  const at = move(item.insert, axis(angle), textWidth(text, height) / 2, height / 2)
  return { text, height, angle, at }
}

// 斜向标注按短边分段包围，避免一条斜线将整幅视图划为禁区。
function lineObstacles(a: BalloonPoint, b: BalloonPoint, size: number, padding: number): BalloonBox[] {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const span = Math.min(Math.abs(dx), Math.abs(dy))
  const count = Math.max(1, Math.min(64, Math.ceil(span / size)))
  const boxes: BalloonBox[] = []
  for (let i = 0; i < count; i++) {
    const x = a[0] + dx * i / count
    const y = a[1] + dy * i / count
    boxes.push({
      left: Math.min(x, x + dx / count) - padding, right: Math.max(x, x + dx / count) + padding,
      bottom: Math.min(y, y + dy / count) - padding, top: Math.max(y, y + dy / count) + padding,
    })
  }
  return boxes
}

function dimensionStrokes(height: number, scale: number) {
  const obstacles: BalloonBox[] = []
  const commands: string[] = []
  function line(a: BalloonPoint, b: BalloonPoint) {
    commands.push('M' + a.join(' ') + ' L' + b.join(' '))
    // 斜界线的整字高包围框会误包相邻孔心。短边按半字高细分，轴向仍只需一段。
    obstacles.push(...lineObstacles(a, b, height / 2, scale * 0.18))
  }
  function arrowhead(tip: BalloonPoint, direction: BalloonPoint, depth: number, halfWidth = Math.abs(depth) * 0.18) {
    const arrow = Math.abs(depth)
    const left = move(tip, direction, depth, halfWidth)
    const right = move(tip, direction, depth, -halfWidth)
    commands.push('M' + tip.join(' ') + ' L' + left.join(' ') + ' L' + right.join(' ') + ' Z')
    obstacles.push(...lineObstacles(tip, move(tip, direction, depth), height, arrow * 0.2))
  }
  return { commands, obstacles, line, arrowhead }
}

function readableAngle(angle: number) {
  const degrees = ((angle % 180 + 270) % 180) - 90
  return degrees === -90 ? 90 : degrees
}

/**
 * @param frame 无基准平面度的两格形位框，插入点为左下角。
 * @param anchor DWG 回读的数值格中心，缺省时按格宽定位。
 * @returns 与出图器一致的外框、分隔线、平行四边形和公差文字。
 */
export function flatnessAnnotation(frame: Frame, anchor?: BalloonPoint) {
  if (frame.cells[0].symbol !== 'flatness') throw new Error('请核对无基准平面度公差框。')
  return frameAnnotation(frame, anchor)
}

/**
 * @param item 已校验的基准标识，point 为三角形底边中点，base 为字母框中心。
 * @returns 与 CAD 相同的空心三角、引线、标识框、字母和避让区。
 */
export function datumAnnotation(item: Extract<Entity, { type: 'datum_feature' }>) {
  const { point, base, height, datum } = item
  const dx = base[0] - point[0]
  const dy = base[1] - point[1]
  const length = Math.hypot(dx, dy)
  const direction: BalloonPoint = [dx / length, dy / length]
  const a = move(point, direction, 0, -0.6 * height)
  const b = move(point, direction, 0, 0.6 * height)
  const apex = move(point, direction, height)
  const half = (datum.length + 1) * height / 2
  const reach = Math.abs(dx) > Math.abs(dy) ? half : height
  const [left, right] = [base[0] - half, base[0] + half]
  const [bottom, top] = [base[1] - height, base[1] + height]
  const { commands, obstacles, line } = dimensionStrokes(height, height / 2.5)
  commands.push(`M${a.join(' ')} L${b.join(' ')} L${apex.join(' ')} Z`)
  obstacles.push({
    left: Math.min(a[0], b[0], apex[0]), right: Math.max(a[0], b[0], apex[0]),
    bottom: Math.min(a[1], b[1], apex[1]), top: Math.max(a[1], b[1], apex[1]),
  })
  line(apex, move(base, direction, -reach))
  commands.push(`M${left} ${bottom} L${right} ${bottom} L${right} ${top} L${left} ${top} Z`)
  const label: Label = {
    text: datum, height, at: base, angle: 0, bounds: { left, right, bottom, top },
  }
  return { d: commands.join(' '), label, obstacles, lineAnchor: undefined }
}

/**
 * @param leader 已校验受控轮廓、箭头和折点的形位引线。
 * @param frame 引线关联的形位框。
 * @returns 从轮廓到框左侧中点的两段引线、箭头及分段避让区。
 */
export function frameLeaderGeometry(leader: Extract<Entity, { type: 'leader' }>, frame: Frame) {
  const { point, base, height } = leader
  const dx = base[0] - point[0]
  const dy = base[1] - point[1]
  const length = Math.hypot(dx, dy)
  const { commands, obstacles, line, arrowhead } = dimensionStrokes(height, height / 2.5)
  line(point, base)
  line(base, [frame.insert[0], frame.insert[1] + frame.height / 2])
  arrowhead(point, [dx / length, dy / length], height * 0.8, height * 0.15)
  return { d: commands.join(' '), obstacles }
}

/**
 * @param item 已关联目标轮廓的粗糙度标注。
 * @param anchor 当前图版的回读文字中心，缺省时使用图面估算值。
 * @returns 符号线段、可选的禁止去除材料圆、文字及各自的避让范围。
 */
export function surfaceAnnotation(item: Extract<Entity, { type: 'surface_finish' }>, anchor: BalloonPoint | undefined) {
  const { height } = item
  const surface = surfaceGeometry(item)
  const { commands, obstacles, line } = dimensionStrokes(height, height / 2.5)
  for (const [start, end] of surface.lines) line(start, end)
  const label: Label = { text: surface.text, height, angle: 0, at: anchor ?? surface.anchor }
  label.bounds = textObstacle(label, surface.text.length * 0.8 * height)
  return { d: commands.join(' '), label, obstacles, circle: surface.circle, lineAnchor: undefined }
}

/**
 * @param item 已核对目标圆或圆弧的外引半径标注。
 * @param anchor DWG 实际文字中心，缺省时采用清单的 base。
 * @returns 单箭头外引线、可正读的半径文字和避让范围。
 */
export function radiusDimensionGeometry(item: RadiusDimension, anchor: BalloonPoint | undefined) {
  const { center, point, base, height, expected, reference } = item
  const at = anchor ?? base
  const radius = 'R' + expected.toFixed(8).replace(/0+$/u, '').replace(/\.$/u, '')
  const text = reference ? '(' + radius + ')' : radius
  const angle = Math.atan2(point[1] - center[1], point[0] - center[0]) * 180 / Math.PI
  const label: Label = { at, text, height, angle: readableAngle(angle) }
  const radial = axis(angle)
  const { commands, obstacles, line, arrowhead } = dimensionStrokes(height, height / 2.5)
  const arrow = height * 0.8
  const gap = height * 0.32
  arrowhead(point, radial, arrow)

  // 回读文字可能偏离原射线。保留径向箭头，在文字局部坐标内将引线截到留隙边缘。
  const tail = move(point, radial, arrow)
  const dx = tail[0] - at[0]
  const dy = tail[1] - at[1]
  const fraction = edgeFraction(dx, dy, radial, textWidth(text, height) / 2 + gap, height / 2 + gap)
  if (fraction < 1) line(tail, [at[0] + dx * fraction, at[1] + dy * fraction])
  return { d: commands.join(' '), label, obstacles, lineAnchor: undefined }
}

type Placement = {
  scale: number
  stem: boolean
  details: boolean
  text: string
  anchor: BalloonPoint | undefined
}

// 旧图无回读时沿用 cad_stem.py 和 cad_section.py 对窄尺寸与轴径的偏移。
function dimensionCenter(item: Dimension, placement: Placement, middle: BalloonPoint, direction: BalloonPoint,
  length: number, height: number): BalloonPoint {
  const { scale, text, stem, details } = placement
  const id = item.id ?? ''
  const width = text.length * height
  const gap = scale * (stem ? 0.8 : 1)
  const clearance = gap + height / 2
  let along = 0
  if (stem) {
    const space = width + 2 * gap
    if (id.startsWith('stem-detail-') && space > length) {
      const [u, v] = direction
      const dx = middle[0] - (item.start[0] + item.end[0]) / 2
      const dy = middle[1] - (item.start[1] + item.end[1]) / 2
      const side = dy * u - dx * v < 0 ? -1 : 1
      return move(middle, direction, 0, side * (clearance + 1.5 * scale))
    }
    if (details && id.startsWith('segment-') && id.endsWith('-diameter') && space <= length / 2) {
      along = length / 4
    }
  }
  const raised = id === 'raised-face-height-dimension'
  const depth = id === 'counterbore-depth-dimension' || id === 'blind-depth-dimension' || id === 'blind-tip-depth-dimension'
  if ((raised || depth) && width > length) {
    const surface = raised ? item.end[1] : item.start[1]
    const sign = surface < middle[1] ? -1 : 1
    const offset = clearance + 2 * scale
    return [middle[0] + (raised ? -offset : offset), surface + sign * (width / 2 + gap)]
  }
  if (id === 'hole-dimension' && width > length) {
    return move(middle, direction, 0, clearance + 2 * scale)
  }
  return move(middle, direction, along, clearance)
}

/**
 * @param item 通过出图校验的线性尺寸。
 * @param placement 图纸比例、尺寸文字和可选的 DWG 实际文字中心。
 * @returns 投影后的尺寸线、两端箭头、界线及其避让区和文字。
 */
export function dimensionGeometry(item: Dimension, placement: Placement) {
  const { scale, stem, text, anchor } = placement
  const height = scale * (stem ? 2.5 : 4)
  const direction = axis(item.angle)
  const [u, v] = direction
  const distance = ([x, y]: BalloonPoint) => (x - item.base[0]) * u + (y - item.base[1]) * v
  const start = distance(item.start)
  const end = distance(item.end)
  const length = Math.abs(end - start)
  const middle = move(item.base, direction, (start + end) / 2)
  const at = anchor ?? dimensionCenter(item, placement, middle, direction, length, height)
  const label: Label = { at, text, height, angle: readableAngle(item.angle) }
  const arrow = scale * (stem ? 2 : 3)
  const outside = length < 2 * arrow
  const { commands, obstacles, line, arrowhead } = dimensionStrokes(height, scale)
  function endpoint(origin: BalloonPoint, position: number, sign: number) {
    const tip = move(item.base, direction, position)
    const offset = (tip[1] - origin[1]) * u - (tip[0] - origin[0]) * v
    const side = Math.sign(offset)
    if (Math.abs(offset) > scale) {
      const extension = scale * (stem ? 1.5 : 2)
      line(move(origin, direction, 0, side * scale), move(tip, direction, 0, side * extension))
    }
    const depth = sign * arrow * (outside ? -1 : 1)
    arrowhead(tip, direction, depth)
    if (outside) return move(tip, direction, depth * 1.5)
    return tip
  }
  const sign = start < end ? 1 : -1
  const from = endpoint(item.start, start, sign)
  const to = endpoint(item.end, end, -sign)
  const along = distance(at)
  const across = (at[1] - item.base[1]) * u - (at[0] - item.base[0]) * v
  const { halfWidth, halfHeight } = textSize(label)
  // 回读文字压在尺寸线上时，图面和避让框都在文字两侧断开，断口不作为引线落点。
  const first = sign * distance(from)
  const last = sign * distance(to)
  const before = sign * along - halfWidth
  const after = sign * along + halfWidth
  const inline = Math.abs(across) <= halfHeight && before < last && after > first
  if (inline) {
    if (before > first) line(from, move(item.base, direction, sign * before))
    if (after < last) line(move(item.base, direction, sign * after), to)
  } else line(from, to)
  // 外置箭头朝尺寸区间外延伸，区间内只需避开箭尖保护范围。
  const inset = outside ? arrow * 0.2 : arrow
  const lineAnchor = !inline && Math.min(start, end) + inset < along && along < Math.max(start, end) - inset
    ? move(item.base, direction, along) : undefined
  return { d: commands.join(' '), label, obstacles, lineAnchor }
}

/**
 * @param item 已校验的三点角度，base 确定半径，起止射线确定逆时针小弧。
 * @param anchor DWG 回读的文字中心，缺省时沿角平分线向弧外偏移。
 * @returns 尺寸弧、径向界线、切向箭头、文字及引线避让范围。
 */
export function angularDimensionGeometry(item: AngularDimension, anchor: BalloonPoint | undefined) {
  const { center, start, end, base, height, expected } = item
  const distance = ([x, y]: BalloonPoint) => Math.hypot(x - center[0], y - center[1])
  const direction = ([x, y]: BalloonPoint) => Math.atan2(y - center[1], x - center[0]) * 180 / Math.PI
  const radius = distance(base)
  const first = direction(start)
  const middle = first + expected / 2
  const scale = height / 4
  const arrow = 3 * scale
  const length = radius * expected * Math.PI / 180
  const outside = length < 2 * arrow
  const { commands, obstacles, line, arrowhead } = dimensionStrokes(height, scale)
  function endpoint(origin: BalloonPoint, sign: number) {
    const radial = axis(direction(origin))
    const tip = move(center, radial, radius)
    const offset = radius - distance(origin)
    if (Math.abs(offset) > scale) {
      const gap = Math.sign(offset) * scale
      line(move(origin, radial, gap), move(tip, radial, 2 * gap))
    }
    const tangent: BalloonPoint = [-radial[1], radial[0]]
    const depth = sign * arrow * (outside ? -1 : 1)
    arrowhead(tip, tangent, depth)
    if (outside) line(tip, move(tip, tangent, depth * 1.5))
    return tip
  }
  const from = endpoint(start, 1)
  const to = endpoint(end, -1)
  commands.push(`M${from.join(' ')} A${radius} ${radius} 0 0 1 ${to.join(' ')}`)

  // 用每段弓高扩展弦的包围框，保护弧顶并留出弧内的引线通道。
  const count = Math.min(128, Math.ceil(Math.max(expected / 15, length / height)))
  const step = expected / count
  const padding = scale * 0.18 + radius * (1 - Math.cos(step * Math.PI / 360))
  let previous = from
  for (let i = 1; i <= count; i++) {
    const next = i === count ? to : move(center, axis(first + i * step), radius)
    obstacles.push(...lineObstacles(previous, next, length / count, padding))
    previous = next
  }
  // Without a DWG anchor use the writer's half-height gap plus half the text height.
  const at = anchor ?? move(center, axis(middle), radius + height)
  const label: Label = { at, text: String(expected) + '°', height, angle: readableAngle(middle + 90) }
  const projected = anchor ? direction(anchor) : middle
  const offset = (projected - first + 360) % 360
  const clearance = Math.min(offset, expected - offset) * Math.PI / 180 * radius
  const lineAnchor = clearance > arrow ? move(center, axis(projected), radius) : undefined
  return { d: commands.join(' '), label, obstacles, lineAnchor }
}
