import { expect, it } from 'vitest'
import { conflict, obstacleIssue, route } from '../src/cad-balloon-collision.ts'
import type { BalloonBox, BalloonPoint } from '../src/cad-balloon-contract.ts'
import { dimensionGeometry, radiusDimensionGeometry } from '../src/cad-balloon-geometry.ts'
import { leadersCross } from '../src/cad-balloon-leader-geometry.ts'

function checkLeaders(a: BalloonPoint, b: BalloonPoint, c: BalloonPoint, d: BalloonPoint, conflict: boolean) {
  expect(leadersCross(a, b, c, d)).toBe(conflict)
  expect(leadersCross(c, d, a, b)).toBe(conflict)
}

it('小数斜引线反向覆盖约 6.12 mm，缩放或平移到大坐标后仍识别重叠', () => {
  for (const [scale, offset] of [[1, 0], [0.000001, 0], [1, 90_000_000], [1000, -20_000_000]] as const) {
    const point = (x: number, y: number): BalloonPoint => [offset + scale * x, scale * y - offset]
    const a = point(0.1, 0.1)
    const b = point(24.1, 4.9)
    const c = point(6.1, 1.3)
    const d = point(-9.9, -1.9)
    checkLeaders(a, b, c, d, true)
    checkLeaders(b, a, d, c, true)
    checkLeaders(a, b, c, point(12.1, 2.5), true)
    checkLeaders(a, b, point(6.1, 1.300001), point(-9.9, -1.899999), false)
  }
})

it('图块旋转后几乎水平或竖直的共线引线仍可检出，保留相邻平行线间隙', () => {
  for (const degrees of [79, 169, 259, 349]) {
    const angle = degrees * Math.PI / 180
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    const point = (x: number, y: number): BalloonPoint => [0.01 * (cos * x - sin * y), 0.01 * (sin * x + cos * y)]
    const a = point(0.1, 0.1)
    const b = point(24.1, 4.9)
    checkLeaders(a, b, point(6.1, 1.3), point(-9.9, -1.9), true)
    checkLeaders(a, b, point(6.1, 1.300001), point(-9.9, -1.899999), false)
  }
})

it('共锚点允许扇出和反向分离，同向覆盖、完全重合均冲突', () => {
  const start: BalloonPoint = [0.1, 0.1]
  const end: BalloonPoint = [24.1, 4.9]
  checkLeaders(start, end, [...start], [6.1, 1.3], true)
  checkLeaders(start, end, [...start], [...end], true)
  checkLeaders(start, end, [...start], [-9.9, -1.9], false)
  checkLeaders(start, end, [...start], [6.1, 1.300001], false)
  checkLeaders(start, end, [...start], [-4.7, 24.1], false)
  checkLeaders([0, 0], [0, -10], [0, 0], [0, -30], true)
  checkLeaders([0, 0], [0, -10], [0, 0], [0, 30], false)
})

it('不同锚点检查实际有限线段，区分穿越、端点触碰、延长线相交及零长引线', () => {
  checkLeaders([-4, -4], [4, 4], [-4, 4], [4, -4], true)
  checkLeaders([0.1, 0.1], [24.1, 4.9], [6.1, 1.3], [6.1, -8], true)
  checkLeaders([0, 0], [10, 0], [10, 0], [15, 0], true)
  checkLeaders([0, 0], [10, 0], [10.000001, 0], [15, 0], false)
  checkLeaders([0, 0], [10, 10], [6, 7], [6, 15], false)
  checkLeaders([0, 0], [0, 0], [-10, 0], [10, 0], false)
})

function leader(start: BalloonPoint, center: BalloonPoint, radius: number) {
  return route({
    key: 'hole', number: 1, signature: 'hole', center, locked: true, retired: false, issue: null,
  }, start, center, radius)
}

it.each([
  { scale: 1, offset: 0 },
  { scale: 0.000001, offset: 0 },
  { scale: 1, offset: 90_000_000 },
])('斜引线擦过标注框角点或预留孔心时判冲突，保留微小净距（比例 $scale，平移 $offset）', ({ scale, offset }) => {
  const point = (x: number, y: number): BalloonPoint => [offset + scale * x, scale * y - offset]
  const path = leader(point(0.1, 0.1), point(24.1, 4.9), scale)
  const reverse = leader(path.center, path.start, scale)
  const [left, top] = point(6.1, 1.3)
  const [right, bottom] = point(7.1, 0.3)
  const box = { left, top, right, bottom }
  const anchor = { left, top, right: left, bottom: top }
  for (const area of [box, anchor]) {
    expect(obstacleIssue(path, [area], scale)).toBe('引线穿过尺寸或文字')
    expect(obstacleIssue(reverse, [area], scale)).toBe('引线穿过尺寸或文字')
    const gap = scale * 0.000001
    const clear = { ...area, top: top - gap, bottom: area.bottom - gap }
    expect(obstacleIssue(path, [clear], scale)).toBeNull()
    expect(obstacleIssue(reverse, [clear], scale)).toBeNull()
  }
})

it('长引线近水平时仍区分角点相切与垂直方向的真实净距', () => {
  const path = leader([0, 1], [90_000_000, 0], 1)
  const box = { left: 45_000_000, right: 45_000_001, bottom: 0.5, top: 0.6 }
  expect(obstacleIssue(path, [box], 1)).toBe('引线穿过尺寸或文字')
  expect(obstacleIssue(path, [{ ...box, bottom: 0.5 + 1e-10 }], 1)).toBeNull()
})

it('引线与另一气泡斜向相切时双方报穿泡，沿法向移开后仍有净距', () => {
  const path = leader([0, 0], [16, 12], 1)
  const tangent = leader([9, 13], [11.4, 9.8], 1)
  expect(conflict(path, tangent, 1)).toBe('引线穿过其他气泡')
  expect(conflict(tangent, path, 1)).toBe('引线穿过其他气泡')
  const clear = leader([9, 13], [11.4 - 6e-10, 9.8 + 8e-10], 1)
  expect(conflict(path, clear, 1)).toBeNull()
  expect(conflict(path, leader([0, 0], [-16, -12], 1), 1)).toBeNull()
})

it('相切的圆盘与保护框通过包围框预筛，远离原点的另一坐标轴不吞掉净距', () => {
  const path = leader([90_000_000, -2], [90_000_000, 0.7], 0.1)
  const box = { left: 89_999_999, right: 90_000_001, bottom: 0.8, top: 1 }
  expect(obstacleIssue(path, [box], 0.1)).toBe('气泡遮挡尺寸或文字')
  expect(obstacleIssue(path, [{ ...box, bottom: 0.8 + 1e-10 }], 0.1)).toBeNull()
  const other = leader([90_000_000, 2], [90_000_000, 0.9], 0.1)
  expect(conflict(path, other, 0.1)).toBe('气泡相互重叠')
})

function protectedAt(boxes: BalloonBox[], [x, y]: BalloonPoint) {
  return boxes.some(box => box.left <= x && x <= box.right && box.bottom <= y && y <= box.top)
}

function dimension(start: BalloonPoint, end: BalloonPoint, anchor: BalloonPoint, angle = 0) {
  const base: BalloonPoint = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2]
  return dimensionGeometry({ type: 'linear_dimension', start, end, base, angle },
    { scale: 1, text: '100', stem: false, details: false, anchor })
}

it('回读文字落在水平尺寸线上时，尺寸线和线段障碍在文字两侧同步断开', () => {
  const { d, obstacles, lineAnchor } = dimension([0, 0], [100, 0], [50, 0])
  expect(d).toContain('M0 0 L45.3 0 M54.7 0 L100 0')
  expect(lineAnchor).toBeUndefined()
  expect(protectedAt(obstacles, [50, 0])).toBe(false)
  expect(protectedAt(obstacles, [45, 0])).toBe(true)
  expect(protectedAt(obstacles, [55, 0])).toBe(true)
})

it('反向竖直尺寸与斜尺寸沿各自的文字基线留隙', () => {
  const vertical = dimension([2, 100], [2, 0], [3, 50], 90)
  expect(vertical.d).toContain('M2 100 L2 54.7 M2 45.3 L2 0')
  expect(vertical.lineAnchor).toBeUndefined()
  const diagonal = dimension([80, 80], [0, 0], [40, 40], 45)
  expect(protectedAt(diagonal.obstacles, [40, 40])).toBe(false)
  expect(protectedAt(diagonal.obstacles, [44, 44])).toBe(true)
  expect(protectedAt(diagonal.obstacles, [36, 36])).toBe(true)
  expect(protectedAt(diagonal.obstacles, [40, 50])).toBe(false)
})

it('32 孔法兰的斜分度圆界线覆盖线迹，留出相邻孔心到界线的 1.825 mm 间隙', () => {
  const angle = Math.PI / 8
  const u = Math.cos(angle)
  const v = Math.sin(angle)
  const { obstacles } = dimensionGeometry({
    type: 'linear_dimension', start: [-95 * u, -95 * v], end: [95 * u, 95 * v],
    base: [-141.6 * v, 141.6 * u], angle: 22.5,
  }, { scale: 1.2, text: 'PCD Ø190', stem: false, details: false, anchor: undefined })
  const pitch = 2 * Math.PI / 32
  const along = 95 * Math.sin(pitch)
  expect(protectedAt(obstacles, [95 * u - along * v, 95 * v + along * u])).toBe(true)
  expect(protectedAt(obstacles, [95 * Math.cos(angle + pitch), 95 * Math.sin(angle + pitch)])).toBe(false)
})

it('偏离尺寸线的文字保留投影落点，越过端点的文字只截取实际交叠部分', () => {
  const raised = dimension([0, 0], [100, 0], [50, 3])
  expect(raised.d).toContain('M0 0 L100 0')
  expect(raised.lineAnchor).toEqual([50, 0])
  expect(protectedAt(raised.obstacles, [50, 0])).toBe(true)
  const partial = dimension([0, 0], [100, 0], [98, 0])
  expect(partial.d).toMatch(/ Z M0 0 L93\.3 0$/u)
  expect(partial.lineAnchor).toBeUndefined()
  const beyond = dimension([100, 0], [0, 0], [-10, 0])
  expect(beyond.d).toMatch(/ Z M100 0 L0 0$/u)
  expect(beyond.lineAnchor).toBeUndefined()
})

it('窄尺寸的外置箭头保留两侧延伸线，不把断口连回文字中心', () => {
  const { d, obstacles, lineAnchor } = dimension([0, 0], [4, 0], [2, 0])
  expect(d.match(/ Z/gu)).toHaveLength(2)
  expect(d).toContain('M-4.5 0 L')
  expect(d).toMatch(/ L8\.5 0$/u)
  expect(lineAnchor).toBeUndefined()
  expect(protectedAt(obstacles, [2, 0])).toBe(false)
})

it('背面沉孔深度的箭头朝外，允许连接两箭尖之间的原生尺寸线', () => {
  const depth: Parameters<typeof dimensionGeometry>[0] = {
    type: 'linear_dimension', id: 'counterbore-depth-dimension', angle: 90,
    start: [101, -240], end: [101, -246], base: [146.4, -240],
  }
  const placement = { scale: 1.2, stem: false, details: false, text: '6', anchor: undefined }
  const { label, lineAnchor } = dimensionGeometry(depth, placement)
  expect(label.at).toEqual([142.8, -243])
  expect(lineAnchor).toEqual([146.4, -243])
  expect(dimensionGeometry(depth, { ...placement, anchor: [142.8, -240.5] }).lineAnchor).toBeUndefined()
})

it('偏心半径文字由短边截断引线，箭尾已经在框内时省去反向线段', () => {
  const item: Parameters<typeof radiusDimensionGeometry>[0] = {
    type: 'radius_dimension', id: 'radius', layer: 'DIMENSIONS', targetId: 'round',
    center: [0, 0], point: [5, 0], base: [15, 0], height: 2.5, expected: 5, reference: false,
  }
  const { d, obstacles } = radiusDimensionGeometry(item, [13, 8])
  expect(d).toContain(' Z M7 0 L')
  const tip = d.split(' L').at(-1)?.split(' ').map(Number)
  expect(tip?.[0]).toBeCloseTo(13 - 6 * 2.05 / 8)
  expect(tip?.[1]).toBeCloseTo(8 - 2.05)
  expect(protectedAt(obstacles, [10, 4])).toBe(true)
  expect(protectedAt(obstacles, [13, 8])).toBe(false)
  const inside = radiusDimensionGeometry(item, [7, 0])
  expect(inside.d).toMatch(/ Z$/u)
  expect(inside.obstacles).toHaveLength(1)
})
