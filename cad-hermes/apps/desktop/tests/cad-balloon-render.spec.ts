import { expect, it } from 'vitest'
import type { BalloonCandidate, BalloonMark, BalloonPoint, BalloonScene } from '../src/cad-balloon-contract.ts'
import { dimensionGeometry, textObstacle } from '../src/cad-balloon-geometry.ts'
import { balloonRadius, layoutBalloons } from '../src/cad-balloon-layout.ts'
import { balloonRender } from '../src/cad-balloon-render.ts'

const scene: BalloonScene = {
  box: { left: -150, bottom: -100, right: 150, top: 100 }, radius: 5,
  paths: [], obstacles: [], texts: [], anchors: {},
}
const label: BalloonScene['texts'][number] = { at: [0, 0], text: '100', height: 4, angle: 45 }
const bounds = { left: -2, right: 7, bottom: -1, top: 1 }

function candidate(number: number, anchor: BalloonPoint): BalloonCandidate {
  const key = 'hole-' + String(number)
  const positions = [{ id: key, instanceId: key, label: '通孔', holeId: key, center: anchor }]
  const item = {
    id: key, featureId: 'holes', name: '孔径', statement: 'Ø18', unit: 'mm', nominal: 18,
    reference: false, designation: null, lowerLimit: null, upperLimit: null,
    source: { path: 'flange.holeDiameter', original: null, status: '已确认' },
    review: '待复核', toleranceSource: null, views: ['端视'], dimensionId: 'hole-diameter',
    readback: null, positions,
  }
  return { key, number, signature: 'current', item, positions, anchor, change: 'initial' }
}

function mark({ key, number, signature }: BalloonCandidate, center: BalloonPoint): BalloonMark {
  return { key, number, signature, center, locked: true, retired: false, issue: null }
}

function render(texts: BalloonScene['texts'], center: BalloonPoint) {
  const item = candidate(1, label.at)
  return balloonRender({ ...scene, texts }, [item]).geometry(mark(item, center), center)
}

it('斜文字按局部基线和法线裁切引线，沿不同方向分别落到长边和短边', () => {
  const texts = [{ ...label, bounds: textObstacle(label) }]
  const normal = render(texts, [-10, 10])
  const along = render(texts, [10, 10])
  if (!normal.tip || !along.tip) throw new Error('缺少文字端点')
  expect(normal.tip[0]).toBeCloseTo(-2.6 / Math.SQRT2)
  expect(normal.tip[1]).toBeCloseTo(2.6 / Math.SQRT2)
  expect(along.tip[0]).toBeCloseTo(4.7 / Math.SQRT2)
  expect(along.tip[1]).toBeCloseTo(4.7 / Math.SQRT2)
  expect(normal.dotRadius).toBe(0)
  expect(render(texts, [1, 1]).tip).toEqual([1, 1])
})

it('偏心框按引线方向取边，同心多条注记的外缘不随顺序变化', () => {
  const long = { ...label, bounds }
  const short = { ...label, angle: 0, bounds: { ...bounds, left: -1, right: 1 } }
  expect(render([long, short], [20, 0]).tip).toEqual([7, 0])
  expect(render([short, long], [20, 0]).tip).toEqual([7, 0])
  expect(render([long, short], [-20, 0]).tip).toEqual([-2, 0])
  expect(render([long], [10, 10]).tip).toEqual([1, 1])
})

it('零宽框平行于引线时端点有限，旧版无框文字保留中心圆点', () => {
  const thin = { ...label, angle: 0, bounds: { ...bounds, left: 0, right: 0 } }
  expect(render([thin], [0, 10]).tip).toEqual([0, 1])
  expect(render([thin], [0, 0]).tip).toEqual([0, 0])
  expect(render([label], [0, 10])).toMatchObject({ tip: label.at, dotRadius: scene.radius * 0.12 })
})

it('已指定的尺寸线落点及逐孔圆心与文字重合时仍保留真实落点', () => {
  const dimension = candidate(1, [3, 5])
  const hole = { ...candidate(2, label.at), holeId: 'hole-2' }
  const { geometry } = balloonRender({ ...scene, texts: [{ ...label, bounds }] }, [dimension, hole])
  const center: BalloonPoint = [20, 0]
  const expected = { tip: label.at, dotRadius: scene.radius * 0.12 }
  expect(geometry({ ...mark(dimension, center), leader: label.at }, center)).toMatchObject(expected)
  expect(geometry(mark(hole, center), center)).toMatchObject(expected)
})

it('文字断口允许垂直引出，共线压住剩余尺寸线的引线提示冲突', () => {
  const item = candidate(1, label.at)
  const dimension = dimensionGeometry({
    type: 'linear_dimension', start: [-50, 0], end: [50, 0], base: [0, 0], angle: 0,
  }, { scale: 1, stem: false, details: false, text: label.text, anchor: label.at })
  const box = textObstacle(dimension.label)
  const drawing = {
    ...scene, texts: [{ ...dimension.label, bounds: box }], obstacles: [...dimension.obstacles, box],
  }
  const review = (center: BalloonPoint) => layoutBalloons(drawing, [item], [mark(item, center)], false)[0]
  expect(review([70, 0])?.issue).toContain('引线穿过')
  const center: BalloonPoint = [0, 30]
  const row = review(center)
  if (!row) throw new Error('缺少气泡')
  expect(row.issue).toBeNull()
  expect(balloonRender(drawing, [item]).geometry(row, center).tip?.[1]).toBeCloseTo(2.6)
})

it('密集逐孔排布共用同一个动态半径计算留边、圆点和三位编号字号', () => {
  const drawing: BalloonScene = { ...scene, flange: { center: [0, 0], radius: 50 } }
  const holes = Array.from({ length: 36 }, (_, index) => {
    const angle = index * Math.PI / 18
    const item = candidate(100 + index, [40 * Math.cos(angle), 40 * Math.sin(angle)])
    return { ...item, holeId: item.key }
  })
  const { radius, frame, byKey, geometry } = balloonRender(drawing, holes)
  expect(balloonRender(drawing, holes.slice(0, 22)).radius).toBe(drawing.radius)
  expect(radius).toBe(balloonRadius(drawing, holes))
  expect(radius).toBeLessThan(drawing.radius)
  expect(frame.left).toBeCloseTo(-150 - 1.3 * radius)
  expect(frame.top).toBeCloseTo(-100 - 1.3 * radius)
  expect(frame.width).toBeCloseTo(300 + 2.6 * radius)
  expect(frame.height).toBeCloseTo(200 + 2.6 * radius)
  const first = byKey.get('hole-100')
  if (!first) throw new Error('缺少逐孔候选')
  const center: BalloonPoint = [65, 0]
  const result = geometry(mark(first, center), center)
  expect(result.dotRadius).toBeCloseTo(radius * 0.12)
  expect(result.label).toBe('100')
  expect(result.fontSize).toBeCloseTo(radius * 2.65 / 3)
  expect(balloonRender(drawing, [candidate(1, label.at)]).radius).toBe(drawing.radius)
})
