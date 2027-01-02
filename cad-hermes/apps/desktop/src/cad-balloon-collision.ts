/** 模型空间中的气泡引线、圆盘和标注保护区碰撞检查。 */
import type { BalloonBox, BalloonMark, BalloonPoint, BalloonScene } from './cad-balloon-contract.ts'
import { leaderHitsBox, leadersCross } from './cad-balloon-leader-geometry.ts'

/** 一条活动气泡引线及其试排几何。 */
export type Route = {
  start: BalloonPoint
  center: BalloonPoint
  bounds: BalloonBox
  mark: BalloonMark
  compact?: Route
  autoHole?: boolean
}

/**
 * @param box 模型空间矩形。
 * @param point 待核坐标。
 * @returns 坐标在矩形内或边上时为真。
 */
export function contains(box: BalloonBox, [x, y]: BalloonPoint) {
  return x >= box.left && x <= box.right && y >= box.bottom && y <= box.top
}

/**
 * @param a 第一个矩形。
 * @param b 第二个矩形。
 * @returns 两框接触或相交时为真。
 */
export function overlaps(a: BalloonBox, b: BalloonBox) {
  return a.left <= b.right && a.right >= b.left && a.bottom <= b.top && a.top >= b.bottom
}

/**
 * 构造引线、气泡圆及其联合包围框。
 * @param mark 对应的活动气泡。
 * @param start 引线锚点。
 * @param center 引出位置。
 * @param radius 气泡半径。
 * @param line 可用的尺寸线投影。
 * @returns 实际落点及试排几何。
 */
export function route(mark: BalloonMark, start: BalloonPoint, center: BalloonPoint, radius: number, line?: BalloonPoint): Route {
  // On the far side of the dimension, terminate on its line instead of crossing it to reach the text.
  if (line && (center[0] - line[0]) * (line[0] - start[0]) + (center[1] - line[1]) * (line[1] - start[1]) > 0) {
    start = line
  }
  // 每条路径仅计算一次圆盘边界的舍入余量，避免预筛丢掉相切的对象。
  const padX = Number.EPSILON * (Math.abs(center[0]) + radius)
  const padY = Number.EPSILON * (Math.abs(center[1]) + radius)
  const bounds = {
    left: Math.min(start[0], center[0] - radius - padX), right: Math.max(start[0], center[0] + radius + padX),
    bottom: Math.min(start[1], center[1] - radius - padY), top: Math.max(start[1], center[1] + radius + padY),
  }
  return { start, center, bounds, mark }
}

function withinRadius(dx: number, dy: number, radius: number, scaleX: number, scaleY: number) {
  const limit = radius * radius
  const excess = dx * dx + dy * dy - limit
  if (excess <= 0) return true
  // 距离平方的一阶误差按各轴实际距离加权，单轴大坐标不会放大垂直方向的容差。
  return excess <= Number.EPSILON * (4 * limit + Math.abs(dx) * scaleX + Math.abs(dy) * scaleY)
}

/**
 * @param path 引线路径。
 * @param point 圆心。
 * @param radius 净距。
 * @returns 引线碰到圆盘时为真。
 */
export function hitsCircle({ start, center }: Pick<Route, 'start' | 'center'>, point: BalloonPoint, radius: number) {
  const [x, y] = point
  const dx = center[0] - start[0]
  const dy = center[1] - start[1]
  const px = x - start[0]
  const py = y - start[1]
  const lengthSquared = dx * dx + dy * dy
  const projection = px * dx + py * dy
  if (projection <= 0) return covers(start, point, radius)
  if (projection >= lengthSquared) return covers(center, point, radius)
  // 在锚点局部坐标内求最近距离，计入投影乘除的舍入误差。
  const t = projection / lengthSquared
  return withinRadius(px - t * dx, py - t * dy, radius,
    2 * Math.abs(x) + 8 * Math.abs(px), 2 * Math.abs(y) + 8 * Math.abs(py))
}

/**
 * 引线取到圆心，伸入自身圆内的部分已由圆的碰撞检查覆盖。
 * @param a 当前路径。
 * @param b 已排路径。
 * @param radius 气泡半径。
 * @returns 两者的碰撞原因，无冲突时为空。
 */
export function conflict(a: Route, b: Route, radius: number) {
  if (!overlaps(a.bounds, b.bounds)) return null
  if (covers(a.center, b.center, 2 * radius)) return '气泡相互重叠'
  if (hitsCircle(a, b.center, radius) || hitsCircle(b, a.center, radius)) return '引线穿过其他气泡'
  if (leadersCross(a.start, a.center, b.start, b.center)) return '引线交叉'
  return null
}

function axisDistance(value: number, low: number, high: number) {
  return Math.max(low - value, 0, value - high)
}

/**
 * @param point 待核点。
 * @param box 矩形包围框。
 * @returns 点到矩形的距离平方。
 */
export function boxDistanceSquared([x, y]: BalloonPoint, box: BalloonBox) {
  const dx = axisDistance(x, box.left, box.right)
  const dy = axisDistance(y, box.bottom, box.top)
  return dx * dx + dy * dy
}

/**
 * @param path 试排路径。
 * @param obstacles 尺寸与文字保护区。
 * @param radius 气泡半径。
 * @returns 碰撞原因，无冲突时为空。
 */
export function obstacleIssue(path: Route, obstacles: BalloonBox[], radius: number) {
  const [x, y] = path.center
  for (const box of obstacles) {
    if (!overlaps(path.bounds, box)) continue
    const dx = axisDistance(x, box.left, box.right)
    const dy = axisDistance(y, box.bottom, box.top)
    if (withinRadius(dx, dy, radius, 2 * Math.abs(x), 2 * Math.abs(y))) return '气泡遮挡尺寸或文字'
    if (!contains(box, path.start) && leaderHitsBox(path.start, path.center, box)) return '引线穿过尺寸或文字'
  }
  return null
}

/**
 * @param point 气泡中心。
 * @param scene 图框和实际气泡半径。
 * @returns 气泡严格位于图框内时为真。
 */
export function insideFrame([x, y]: BalloonPoint, { box, radius }: BalloonScene) {
  return x - radius > box.left && x + radius < box.right && y - radius > box.bottom && y + radius < box.top
}

/**
 * @param center 圆心。
 * @param point 待核点。
 * @param radius 圆半径。
 * @returns 圆盘覆盖给定点时为真。
 */
export function covers(center: BalloonPoint, point: BalloonPoint, radius: number) {
  return withinRadius(center[0] - point[0], center[1] - point[1], radius,
    Math.abs(center[0]) + Math.abs(point[0]), Math.abs(center[1]) + Math.abs(point[1]))
}

/**
 * 复核锁定或已有位置，冲突时同时标出双方。
 * @param path 当前引线与气泡。
 * @param scene 图面及标注保护区。
 * @param placed 已放置路径。
 */
export function review(path: Route, scene: BalloonScene, placed: Route[]) {
  const { start, center, mark } = path
  if (!insideFrame(center, scene)) mark.issue ??= '气泡碰到或超出图框'
  if (covers(center, start, scene.radius)) mark.issue ??= '气泡遮挡引线锚点'
  mark.issue ??= obstacleIssue(path, scene.obstacles, scene.radius)
  for (const other of placed) {
    const issue = conflict(path, other, scene.radius)
    if (issue) {
      mark.issue ??= issue
      other.mark.issue ??= issue
    }
  }
}
