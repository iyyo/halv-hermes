import { expect, it } from 'vitest'
import {
  balloonMark, type BalloonCandidate, type BalloonLine, type BalloonPoint, type BalloonScene,
} from '../src/cad-balloon-contract.ts'
import { layoutBalloons } from '../src/cad-balloon-layout.ts'

const scene: BalloonScene = {
  box: { left: -100, bottom: -100, right: 100, top: 100 }, radius: 5,
  obstacles: [], paths: [], texts: [], anchors: {},
}

function candidate(number: number, anchor: BalloonPoint | null): BalloonCandidate {
  const key = 'hole-' + String(number)
  const positions = [{ id: key, instanceId: key, label: '通孔 ' + String(number), holeId: key }]
  const item = {
    id: key, featureId: 'holes', name: '孔径', statement: '4×Ø18', unit: 'mm', nominal: 18,
    reference: false, designation: null, lowerLimit: null, upperLimit: null,
    source: { path: 'flange.holeDiameter', original: null, status: '已确认' },
    review: '待复核', toleranceSource: null, views: ['端视'], dimensionId: 'hole-diameter',
    readback: null, positions,
  }
  return { key, number, signature: 'current', item, positions, anchor, change: 'initial' }
}

function line(number: number, center: BalloonPoint | null, locked = true): BalloonLine {
  return { key: 'hole-' + String(number), number, signature: 'prior', center, locked, retired: false }
}

it('逐孔模式下四个孔各有三项共用落点，扇出引线可重新复核，入参和顺序稳定', () => {
  const anchors: BalloonPoint[] = [[75, 0], [0, 75], [-75, 0], [0, -75]]
  const items = anchors.flatMap((point, index) => [1, 2, 3].map(n => candidate(3 * index + n, point)))
  const original = structuredClone({ scene, items })
  const marks = layoutBalloons(scene, items, [], true)
  expect(marks.map(row => row.key)).toEqual(items.map(row => row.key))
  expect(marks.every(row => row.center && !row.issue && !row.locked)).toBe(true)
  expect(marks.map(row => balloonMark.parse(row))).toEqual(marks)
  for (const [index, row] of marks.entries()) {
    if (!row.center) throw new Error('缺少气泡中心')
    for (const { center } of marks.slice(index + 1)) {
      if (!center) throw new Error('缺少气泡中心')
      expect(Math.hypot(row.center[0] - center[0], row.center[1] - center[1])).toBeGreaterThan(2 * scene.radius)
    }
  }
  expect(layoutBalloons(scene, items, marks, false)).toEqual(marks)
  expect(layoutBalloons(scene, items, [], true)).toEqual(marks)
  expect({ scene, items }).toEqual(original)
})

it('逐孔三泡避开孔圈、沉孔及法兰外形，引线可穿过模型，同孔圆心至少相距两个直径', () => {
  const circles = [
    { x: 75, r: 9 }, { x: 75, r: 15 }, { x: 0, r: 40 }, { x: 0, r: 50 }, { x: 0, r: 100 },
  ]
  const outlines = circles.flatMap(({ x, r }) => Array.from({ length: 180 }, (_, index) => {
    const a = index * Math.PI / 90
    const b = (index + 1) * Math.PI / 90
    const xs = [x + r * Math.cos(a), x + r * Math.cos(b)]
    const ys = [r * Math.sin(a), r * Math.sin(b)]
    return { left: Math.min(...xs), right: Math.max(...xs), bottom: Math.min(...ys), top: Math.max(...ys) }
  }))
  const drawing = { ...scene, box: { left: -175, bottom: -291, right: 154, top: 171 }, radius: 6.8, outlines }
  const items = [3, 9, 13].map(number => candidate(number, [75, 0]))
  const marks = layoutBalloons(drawing, items, [], true)
  const centers: BalloonPoint[] = []
  for (const { center, issue } of marks) {
    expect(issue).toBeNull()
    if (!center) throw new Error('缺少逐孔气泡')
    const [x, y] = center
    expect(Math.hypot(x - 75, y)).toBeGreaterThan(15 + drawing.radius)
    for (const circle of circles) {
      expect(Math.abs(Math.hypot(x - circle.x, y) - circle.r)).toBeGreaterThan(drawing.radius)
    }
    for (const [u, v] of centers) {
      expect(Math.hypot(x - u, y - v)).toBeGreaterThanOrEqual(4 * drawing.radius - 1e-9)
    }
    centers.push(center)
  }
  expect(centers).toHaveLength(3)
  expect(layoutBalloons(drawing, items, marks, false)).toEqual(marks)
})

it('气泡边缘压轴段时自动让开，拖动锁定或保留已有中心可覆盖模型', () => {
  const drawing = { ...scene, outlines: [{ left: 16, right: 16, bottom: -40, top: 40 }] }
  const items = [candidate(1, [0, 0])]
  const prior = line(1, [12.5, 0], false)
  expect(layoutBalloons(drawing, items, [prior], false)[0]).toMatchObject({ center: prior.center, issue: null })
  const [auto] = layoutBalloons(drawing, items, [prior], true)
  if (!auto?.center) throw new Error('缺少重排位置')
  expect(auto.issue).toBeNull()
  expect(Math.abs(auto.center[0] - 16)).toBeGreaterThan(drawing.radius)
  const locked = { ...prior, locked: true }
  expect(layoutBalloons(drawing, items, [locked], true)[0]).toMatchObject({ center: prior.center, locked: true, issue: null })
})

it('阀杆槽宽标注能从狭窄界线间引出，越过长圆槽两侧轮廓再放气泡', () => {
  const drawing = { ...scene, obstacles: [
    { left: -21, bottom: 3.8, right: 4, top: 4.2 }, { left: -21, bottom: -4.2, right: 4, top: -3.8 },
    { left: 3.8, bottom: -4, right: 4.2, top: 4 },
  ], outlines: [
    { left: -52, bottom: 4, right: -14, top: 4 }, { left: -52, bottom: -4, right: -14, top: -4 },
    { left: -52, bottom: -4, right: -52, top: 4 },
  ] }
  const [mark] = layoutBalloons(drawing, [candidate(10, [0, 0])], [], true)
  expect(mark?.issue).toBeNull()
  expect(mark?.center?.[0]).toBeLessThan(-52 - scene.radius)
})

it('外形占满画布时仍可排布，尺寸文字占满时保留待调整项', () => {
  const items = [candidate(1, [0, 0])]
  const drawing = { ...scene, outlines: [scene.box] }
  const marks = layoutBalloons(drawing, items, [], true)
  expect(marks[0]?.center).toBeTruthy()
  expect(marks[0]?.issue).toBeNull()
  expect(layoutBalloons(drawing, items, marks, false)).toEqual(marks)
  const blocked = { ...drawing, obstacles: [scene.box] }
  expect(layoutBalloons(blocked, items, [], true)[0]).toMatchObject({ center: null, issue: '未能自动排开，请手动调整' })
})

it('新项先让出已有中心和锚点，保留锁定、恢复停用关联、按本版取号，跳过无关旧行', () => {
  const items = [candidate(1, [0, 0]), candidate(2, [30, 0]), candidate(3, [-30, 0]), candidate(4, [0, 40])]
  const existing = [
    line(4, null, false), line(9, [0, 40]), { ...line(3, [-60, 0]), number: 8, retired: true },
    line(2, [12.5, 0], false),
  ]
  const before = structuredClone(existing)
  const marks = layoutBalloons(scene, items, existing, false)
  expect(marks).toHaveLength(4)
  expect(marks.every(row => row.center && !row.issue)).toBe(true)
  expect(marks[0]?.center).not.toEqual([12.5, 0])
  expect(marks[1]).toMatchObject({ center: [12.5, 0], locked: false })
  expect(marks[2]).toEqual({ ...line(3, [-60, 0]), signature: 'current', issue: null })
  expect(existing).toEqual(before)
})

it('拖动时标记双方，自动重排仅移动未锁定项并清除已消除的冲突', () => {
  const items = [candidate(1, [-30, 0]), candidate(2, [30, 0])]
  const moved = [line(2, [4, 0], false), line(1, [0, 0])]
  const conflict = layoutBalloons(scene, items, moved, false)
  expect(conflict.map(row => row.issue)).toEqual(['气泡相互重叠', '气泡相互重叠'])
  const arranged = layoutBalloons(scene, items, conflict, true)
  expect(arranged[0]).toMatchObject({ center: [0, 0], locked: true, issue: null })
  expect(arranged[1]?.center).not.toEqual([4, 0])
  expect(arranged[1]?.center).toBeTruthy()
  expect(arranged[1]?.issue).toBeNull()
  expect(conflict[1]?.issue).toBe('气泡相互重叠')
})

it('尺寸线外侧引出时止于自身尺寸线，重读保留落点，其他尺寸仍需避让', () => {
  const drawing: BalloonScene = {
    ...scene, anchors: { 'hole-diameter': [0, 0] }, lineAnchors: { 'hole-diameter': [3, 0] },
    obstacles: [{ left: 2.9, right: 3.1, top: 5, bottom: -5 }, { left: 28, right: 29, top: 5, bottom: -5 }],
  }
  const items = [candidate(1, [0, 0])]
  const marks = layoutBalloons(drawing, items, [], true)
  expect(marks[0]).toMatchObject({ leader: [3, 0], issue: null })
  expect(layoutBalloons(drawing, items, marks, false)).toEqual(marks)
  expect(layoutBalloons(drawing, items, [line(1, [40, 0])], false)[0]?.issue).toContain('引线穿过')
  const hole = [candidate(1, [0, 1])]
  expect(layoutBalloons(drawing, hole, [line(1, [18, 0])], false)[0]?.issue).toContain('引线穿过')
})

it('锁定气泡挡住新孔落点时，阻挡者及同点待排项均可定位', () => {
  const items = [candidate(1, [0, 0]), candidate(2, [0, 0]), candidate(3, [30, 0])]
  const marks = layoutBalloons(scene, items, [line(3, [2, 0])], true)
  expect(marks.map(row => row.issue)).toEqual(['引线锚点被其他气泡遮挡', '引线锚点被其他气泡遮挡', '气泡遮挡其他引线锚点'])
  expect(marks.map(row => row.center)).toEqual([null, null, [2, 0]])
})

it('引线可以离开自身文字，气泡和引线分别避让其他文字及尺寸线', () => {
  const drawing = { ...scene, obstacles: [
    { left: -9, right: 9, bottom: -2, top: 2 },
    { left: 11, right: 13, bottom: -10, top: 10 },
  ] }
  const items = [candidate(1, [0, 0])]
  const review = (point: BalloonPoint) => layoutBalloons(drawing, items, [line(1, point)], true)[0]?.issue
  expect(review([0, 14])).toBeNull()
  expect(review([0, 6])).toContain('气泡遮挡')
  expect(review([17, 0])).toContain('气泡遮挡')
  expect(review([40, 25])).toContain('引线穿过')
  expect(review([40, 50])).toBeNull()
  const marks = layoutBalloons(drawing, items, [], true)
  expect(marks[0]?.issue).toBeNull()
  expect(marks[0]?.center).not.toEqual([12.5, 0])
  expect(layoutBalloons(drawing, items, marks, false)).toEqual(marks)
})

it('法兰沉孔深度文字位于两条尺寸界线之间，可沿水平窄通道向左引出', () => {
  const drawing: BalloonScene = {
    ...scene, radius: 6.796333333333333,
    box: { left: -174.785, bottom: -291.365, right: 154.285, top: 170.785 },
    obstacles: [
      { left: 90.82, bottom: -224.18, right: 124.18, top: -223.82 },
      { left: 90.82, bottom: -218.18, right: 124.18, top: -217.82 },
      { left: 121.82, bottom: -224.18, right: 122.18, top: -217.82 },
      { left: 116.4, bottom: -223.1, right: 121.6, top: -218.9 },
    ],
  }
  const items = [candidate(7, [119, -221])]
  const marks = layoutBalloons(drawing, items, [], true)
  expect(marks[0]?.issue).toBeNull()
  expect(marks[0]?.center?.[0]).toBeLessThan(85)
  expect(marks[0]?.center?.[1]).toBe(-221)
  expect(layoutBalloons(drawing, items, marks, false)).toEqual(marks)
})

it('复核交叉、穿泡、共锚点同向重叠和反向分离，均保留原锁定位置', () => {
  const review = (a: BalloonPoint, b: BalloonPoint, c: BalloonPoint, d: BalloonPoint) => {
    const marks = layoutBalloons(scene, [candidate(1, a), candidate(2, c)], [line(1, b), line(2, d)], true)
    expect(marks.map(row => row.center)).toEqual([b, d])
    return marks.map(row => row.issue)
  }
  expect(review([-30, -30], [30, 30], [-30, 30], [30, -30])).toEqual(['引线交叉', '引线交叉'])
  expect(review([0.1, 0.1], [24.1, 4.9], [6.1, 1.3], [-9.9, -1.9])).toEqual(['引线交叉', '引线交叉'])
  expect(review([0.1, 0.1], [24.1, 4.9], [6.1, 1.300001], [-9.9, -1.899999])).toEqual([null, null])
  const through = ['引线穿过其他气泡', '引线穿过其他气泡']
  expect(review([-30, 0], [40, 0], [0, 30], [0, 4])).toEqual(through)
  expect(review([0, 0], [20, 0], [0, 0], [40, 0])).toEqual(through)
  expect(review([0, 0], [20, 0], [0, 0], [-20, 0])).toEqual([null, null])
  expect(review([-20, 0], [-60, 0], [20, 0], [60, 0])).toEqual([null, null])
})

it('缺少锚点、越框、遮挡落点、缺测点和重号均逐行提示', () => {
  const items = [
    candidate(1, null), candidate(2, [40, 0]), candidate(3, [0, 40]), candidate(4, [140, 0]),
    { ...candidate(5, [0, 10]), positions: [] }, candidate(6, [0, 80]), { ...candidate(7, [0, -80]), number: 6 },
  ]
  const existing = [line(1, [-20, -20]), line(2, [98, 0]), line(3, [0, 40])]
  const marks = layoutBalloons(scene, items, existing, true)
  expect(marks.slice(0, 3).map(row => row.center)).toEqual(existing.map(row => row.center))
  expect(marks.map(row => row.issue)).toEqual([
    '缺少引线锚点', '气泡碰到或超出图框', '气泡遮挡引线锚点', '引线锚点超出图框', '缺少关联测点', '气泡重号', '气泡重号',
  ])
  expect(layoutBalloons(scene, [candidate(1, null)], [], true)[0]?.center).toBeNull()
})

it('逐孔换位释放窄通道后，本次排布即补齐之前没有出口的气泡', () => {
  const drawing: BalloonScene = {
    ...scene, radius: 1, flange: { center: [0, 0], radius: 7.3 },
    box: { left: -50, right: 50, bottom: -50, top: 50 },
    obstacles: [
      { left: -50, right: 50, bottom: -1.15, top: -1.05 },
      { left: -50, right: 50, bottom: 1.85, top: 1.95 },
      { left: -50, right: 3.95, bottom: 1.05, top: 1.15 },
      { left: 4.05, right: 6.45, bottom: 1.05, top: 1.15 },
      { left: 6.55, right: 50, bottom: 1.05, top: 1.15 },
    ],
  }
  const items = [candidate(1, [1, 0]), candidate(2, [4, 1.6]), candidate(3, [6.5, 1.4])]
    .map(row => ({ ...row, holeId: row.key }))
  const marks = layoutBalloons(drawing, items, [], true)
  expect(marks.map(mark => mark.issue)).toEqual([null, null, null])
  expect(marks[1]?.center).toEqual([4, 0])
  expect(layoutBalloons(drawing, items, marks, false)).toEqual(marks)
})

it('画布不足时保留待调整行，密集共锚点试排有界，锁定行不动', () => {
  const small = { ...scene, box: { left: -4, right: 4, bottom: -4, top: 4 } }
  const items = Array.from({ length: 2048 }, (_, index) => candidate(index + 1, [0, 0]))
  expect(layoutBalloons(small, items.slice(0, 1), [], true)[0]).toMatchObject({
    center: null, issue: '未能自动排开，请手动调整',
  })
  const marks = layoutBalloons(scene, items, [line(2048, [40, -40])], true)
  expect(marks).toHaveLength(2048)
  expect(marks[2047]).toMatchObject({ center: [40, -40], locked: true, issue: null })
  expect(marks.some(row => !row.center)).toBe(true)
  expect(marks.every(row => row.center ? row.issue === null : Boolean(row.issue))).toBe(true)
})
