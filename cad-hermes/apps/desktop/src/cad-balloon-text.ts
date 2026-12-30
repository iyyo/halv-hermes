/** 画布与宿主共用的模型空间文字几何，只依赖气泡图数据类型。 */
import type { BalloonBox, BalloonPoint, BalloonScene } from './cad-balloon-contract.ts'

type Label = BalloonScene['texts'][number]

/**
 * @param angle CAD 逆时针角度。
 * @returns 基线单位向量，正交方向消去三角函数尾差。
 */
export function axis(angle: number): BalloonPoint {
  const radians = (angle % 360) * Math.PI / 180
  const x = Math.cos(radians)
  const y = Math.sin(radians)
  return [Math.abs(x) < 1e-14 ? 0 : x, Math.abs(y) < 1e-14 ? 0 : y]
}

/**
 * @param text 单行标注。
 * @param height 模型空间字高。
 * @returns 沿文字基线估算的字形总宽度。
 */
export function textWidth(text: string, height: number) {
  let units = 0
  for (const character of text) {
    if (character === ' ') units += 0.35
    else if (character.charCodeAt(0) < 128) units += 0.65
    else units += 1
  }
  return units * height
}

/**
 * @param label 以文字中心定位的标注。
 * @param width 已知的图面文字宽度，缺省时按字形估算。
 * @returns 含留隙的局部文字框半宽、半高。
 */
export function textSize({ text, height }: Label, width = textWidth(text, height)) {
  return { halfWidth: width / 2 + height * 0.2, halfHeight: height * 0.65 }
}

function textProjection(label: Label, width?: number) {
  const { at: [x, y], angle } = label
  const direction = axis(angle)
  const [u, v] = direction
  const { halfWidth, halfHeight } = textSize(label, width)
  const dx = Math.abs(u) * halfWidth + Math.abs(v) * halfHeight
  const dy = Math.abs(v) * halfWidth + Math.abs(u) * halfHeight
  const bounds = { left: x - dx, right: x + dx, bottom: y - dy, top: y + dy }
  return { bounds, direction, halfWidth, halfHeight }
}

/**
 * @param label 以文字中心定位的注释或尺寸。
 * @param width 已知的图面文字宽度，缺省时按字形估算。
 * @returns 含字形留隙的旋转文字外接框。
 */
export function textObstacle(label: Label, width?: number): BalloonBox {
  return textProjection(label, width).bounds
}

/**
 * @param dx 从文字中心到引线另一端的水平分量。
 * @param dy 从文字中心到引线另一端的垂直分量。
 * @param direction 文字基线单位向量。
 * @param halfWidth 沿基线的半宽。
 * @param halfHeight 沿法线的半高。
 * @returns 线段在文字框内的比例，两端均在框内时取 1。
 */
export function edgeFraction(dx: number, dy: number, direction: BalloonPoint, halfWidth: number, halfHeight: number) {
  const [u, v] = direction
  const along = Math.abs(dx * u + dy * v) / halfWidth
  const across = Math.abs(dy * u - dx * v) / halfHeight
  return 1 / Math.max(1, along, across)
}

/**
 * @param label 已保存文字中心与保护框的标注。
 * @param center 当前气泡圆心。
 * @returns 从文字中心到气泡圆心的线段在文字框内所占的比例。
 */
export function textExitFraction(label: Label, center: BalloonPoint) {
  const { at: [x, y], bounds, angle } = label
  if (!bounds) return 0
  const dx = center[0] - x
  const dy = center[1] - y
  if (angle % 90 !== 0) {
    // 只有由当前字形推导的外接框才能还原到文字的局部坐标。
    const { bounds: box, direction, halfWidth, halfHeight } = textProjection(label)
    if (box.left === bounds.left && box.right === bounds.right && box.top === bounds.top && box.bottom === bounds.bottom) {
      return edgeFraction(dx, dy, direction, halfWidth, halfHeight)
    }
  }
  // 独立指定的边界可能偏心，按引线方向选边。平行于某轴时由另一轴裁切。
  const tx = dx === 0 ? 1 : ((dx > 0 ? bounds.right : bounds.left) - x) / dx
  const ty = dy === 0 ? 1 : ((dy > 0 ? bounds.top : bounds.bottom) - y) / dy
  return Math.max(0, Math.min(1, tx, ty))
}
