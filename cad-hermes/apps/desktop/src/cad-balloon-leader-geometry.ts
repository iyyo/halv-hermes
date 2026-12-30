/** 自建图气泡引线的线段判交，排布和复核均使用模型坐标。 */
import type { BalloonBox, BalloonPoint } from './cad-balloon-contract.ts'

function side(a: BalloonPoint, b: BalloonPoint, p: BalloonPoint) {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const px = p[0] - a[0]
  const py = p[1] - a[1]
  const cross = dx * py - dy * px
  // 大坐标取差会带入各轴的舍入误差。旋转后接近水平或竖直时，短分量仍有整条向量量级的尾差。
  const scaleX = Math.max(Math.abs(a[0]), Math.abs(b[0]), Math.abs(p[0]))
  const scaleY = Math.max(Math.abs(a[1]), Math.abs(b[1]), Math.abs(p[1]))
  const error = Number.EPSILON * (
    scaleX * (Math.abs(dy) + Math.abs(py)) + scaleY * (Math.abs(dx) + Math.abs(px)) +
    4 * (Math.abs(dx) + Math.abs(dy)) * (Math.abs(px) + Math.abs(py))
  )
  return Math.abs(cross) <= error ? 0 : Math.sign(cross)
}

/**
 * @param a 引线锚点。
 * @param b 气泡圆心。
 * @param box 标注保护框或预留孔心。
 * @returns 引线段与矩形相交或接触时为真。
 */
export function leaderHitsBox(a: BalloonPoint, b: BalloonPoint, box: BalloonBox) {
  if (Math.max(a[0], b[0]) < box.left || Math.min(a[0], b[0]) > box.right ||
      Math.max(a[1], b[1]) < box.bottom || Math.min(a[1], b[1]) > box.top) return false
  // 沿法向 (-dy, dx) 投影，对角点给出区间两端。接触点在段内，两端共用引线的舍入界。
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const error = Number.EPSILON * (
    Math.abs(dx) * (Math.abs(a[1]) + Math.abs(b[1])) +
    Math.abs(dy) * (Math.abs(a[0]) + Math.abs(b[0])) + 8 * Math.abs(dx * dy)
  )
  const low = dx * ((dx > 0 ? box.bottom : box.top) - a[1]) - dy * ((dy > 0 ? box.right : box.left) - a[0])
  if (low > error) return false
  const high = dx * ((dx > 0 ? box.top : box.bottom) - a[1]) - dy * ((dy > 0 ? box.left : box.right) - a[0])
  return high >= -error
}

/**
 * @param a 第一条引线的实际锚点。
 * @param b 第一颗气泡的圆心。
 * @param c 第二条引线的实际锚点。
 * @param d 第二颗气泡的圆心。
 * @returns 两条非零引线交叉、接触或共线重叠时为真。允许仅在共同锚点相接。
 */
export function leadersCross(a: BalloonPoint, b: BalloonPoint, c: BalloonPoint, d: BalloonPoint): boolean {
  if ((a[0] === b[0] && a[1] === b[1]) || (c[0] === d[0] && c[1] === d[1])) return false
  if (a[0] === c[0] && a[1] === c[1]) {
    const dot = (b[0] - a[0]) * (d[0] - c[0]) + (b[1] - a[1]) * (d[1] - c[1])
    return dot > 0 && side(a, b, d) === 0
  }
  if (Math.max(a[0], b[0]) < Math.min(c[0], d[0]) || Math.max(c[0], d[0]) < Math.min(a[0], b[0]) ||
      Math.max(a[1], b[1]) < Math.min(c[1], d[1]) || Math.max(c[1], d[1]) < Math.min(a[1], b[1])) return false
  return side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0
}
