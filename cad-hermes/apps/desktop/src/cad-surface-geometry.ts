/** 粗糙度符号的模型空间几何，供图框校验和气泡图共用。 */
type Point = [number, number]

interface SurfaceInput {
  point: readonly [number, number]
  base: readonly [number, number]
  height: number
  parameter: 'Ra' | 'Rz'
  value: number
  removal?: 'unspecified' | 'required' | 'prohibited'
}

interface SurfaceGeometry {
  lines: [Point, Point][]
  circle?: { center: Point; radius: number }
  text: string
  insert: Point
  anchor: Point
}

/**
 * @param item 已校验的轮廓落点、引线折点、字高与粗糙度要求。
 * @returns 右引出符号的线段、可选圆、原文、左下插入点及估算文字中心。
 */
export function surfaceGeometry(item: SurfaceInput): SurfaceGeometry {
  const { height: h, parameter, value, removal } = item
  const point: Point = [...item.point]
  const base: Point = [...item.base]
  const dx = base[0] - point[0]
  const dy = base[1] - point[1]
  const length = Math.hypot(dx, dy)
  if (!length) throw new Error('粗糙度引线折点须与箭头落点分开。')
  const u = dx / length
  const v = dy / length
  const arrowX = point[0] + 0.8 * h * u
  const arrowY = point[1] + 0.8 * h * v
  const halfWidth = 0.15 * h
  const arrowLeft: Point = [arrowX - halfWidth * v, arrowY + halfWidth * u]
  const arrowRight: Point = [arrowX + halfWidth * v, arrowY - halfWidth * u]
  const text = parameter + ' ' + value.toFixed(6).replace(/0+$/u, '').replace(/\.$/u, '')
  const tip: Point = [base[0] + 2 * h, base[1]]
  const span = h / Math.sqrt(3)
  const left: Point = [tip[0] - span, tip[1] + h]
  const right: Point = [tip[0] + 2 * span, tip[1] + 2 * h]
  const lines: [Point, Point][] = [
    [point, base], [base, tip],
    [point, arrowLeft], [point, arrowRight], [arrowLeft, arrowRight],
    [tip, left], [tip, right],
    [right, [right[0] + (text.length * 0.8 + 0.8) * h, right[1]]],
  ]
  const insert: Point = [right[0] + 0.4 * h, right[1] + 0.5 * h]
  const anchor: Point = [insert[0] + text.length * 0.4 * h, insert[1] + h / 2]
  const geometry: SurfaceGeometry = { lines, text, insert, anchor }
  if (removal === 'required') lines.push([left, [tip[0] + span, left[1]]])
  if (removal === 'prohibited') {
    geometry.circle = { center: [tip[0], tip[1] + 0.6 * h], radius: 0.3 * h }
  }
  return geometry
}
