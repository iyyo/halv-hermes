/** 模型空间自动排布的候选方向与法兰端视外圈。 */
import type { BalloonBox, BalloonPoint, BalloonScene } from './cad-balloon-contract.ts'
import { overlaps, type Route } from './cad-balloon-collision.ts'

const angles = [0, 4, -4, 8, -8, 12, 2, -2, 6, -6, 10, -10, 1, -1, 3, -3, 5, -5, 7, -7, 9, -9, 11, -11]

/**
 * @param start 引线起点。
 * @param scene 使用排布半径的图面。
 * @param obstacles 标注和保留落点。
 * @param placed 已放置的气泡和引线。
 * @returns 最长引线加气泡间距以内的局部障碍。
 */
export function surroundings([x, y]: BalloonPoint, scene: BalloonScene, obstacles: BalloonBox[], placed: Route[]) {
  const maxLeader = 15 * scene.radius
  const spacing = scene.radius * 2.45
  const reach = maxLeader + spacing
  const range = { left: x - reach, right: x + reach, bottom: y - reach, top: y + reach }
  const nearby = obstacles.filter(zone => overlaps(zone, range))
  const neighbors = placed.filter(path => overlaps(path.bounds, range))
  const outlines = scene.outlines?.filter(zone => overlaps(zone, range)) ?? []
  return { maxLeader, spacing, nearby, neighbors, outlines }
}

/**
 * @param outward 首选引出方向，弧度。
 * @param hole 逐孔引线优先沿径向扇出，尺寸引线需要补试窄通道。
 * @returns 按试排优先级排列的单位向量。
 */
export function directions(outward: number, hole: boolean) {
  const vectors: BalloonPoint[] = angles.map((step) => {
    const angle = outward + step * Math.PI / 12
    return [Math.cos(angle), Math.sin(angle)]
  })
  // 短尺寸的两条界线可能只留出很窄的水平或垂直通道。
  vectors.push([1, 0], [-1, 0], [0, 1], [0, -1])
  for (let step = 1; step < 24; step++) {
    if (step % 6 === 0) continue
    const angle = step * Math.PI / 12
    vectors.push([Math.cos(angle), Math.sin(angle)])
  }
  // 短沉孔深度只有狭窄的水平或竖直出口，正交引线擦到相邻气泡时再偏转 1.5°。
  if (!hole) {
    for (let axis = 0; axis < 4; axis++) {
      for (const sign of [-1, 1]) {
        const angle = axis * Math.PI / 2 + sign * Math.PI / 120
        vectors.push([Math.cos(angle), Math.sin(angle)])
      }
    }
  }
  return vectors
}

/**
 * @param start 孔心。
 * @param flange 端视外圆。
 * @param radius 气泡半径。
 * @returns 交替试排两圈的圆心，避免第一圈耗尽试排次数。
 */
export function* exterior(start: BalloonPoint, flange: NonNullable<BalloonScene['flange']>, radius: number): Generator<BalloonPoint> {
  const [x, y] = flange.center
  const angle = Math.atan2(start[1] - y, start[0] - x)
  for (let i = 0; i <= 32; i++) {
    const shift = Math.ceil(i / 2) * (i % 2 ? 1 : -1) * 0.675 * radius
    for (const offset of [1.7, 4.35, 1.2]) {
      const distance = flange.radius + radius * offset
      if (Math.abs(shift) > distance * Math.PI / 3) continue
      const bearing = angle + shift / distance
      yield [x + distance * Math.cos(bearing), y + distance * Math.sin(bearing)]
    }
  }
}

/**
 * @param start 孔心。
 * @param inward 指向端视圆心的角度，弧度。
 * @param radius 气泡半径。
 * @returns 在相邻引线的窄缝之间补试远近不同的圆心，按径向向两侧展开。
 */
export function* gaps(start: BalloonPoint, inward: number, radius: number): Generator<BalloonPoint> {
  for (let i = 0; i < 72; i++) {
    const angle = inward + Math.ceil(i / 2) * (i % 2 ? 1 : -1) * Math.PI / 72
    const u = Math.cos(angle) * radius
    const v = Math.sin(angle) * radius
    for (const distance of [3, -3, 4.5, -4.5, 5.5, -5.5, 7, -7, 10.5, -10.5, 13, -13, 2.25, -2.25, 1.4, -1.4]) {
      yield [start[0] + distance * u, start[1] + distance * v]
    }
  }
}
