/** B104/S03 形位框、引线、气泡和导出共用毫米坐标。 */
import { expect, it } from 'vitest'
import { balloonCandidates } from '../src/cad-balloon-candidates.ts'
import { contains } from '../src/cad-balloon-collision.ts'
import type { BalloonPoint } from '../src/cad-balloon-contract.ts'
import { layoutBalloons } from '../src/cad-balloon-layout.ts'
import { balloonRender } from '../src/cad-balloon-render.ts'
import { balloonScene } from '../src/cad-balloon-scene.ts'
import type { InspectionSheet } from '../src/cad-inspection-contract.ts'
import { reportSvg } from '../src/cad-report-svg.ts'

const drawingId = '69e39471-ba45-4748-9f28-83d82ca403d7'
const id = drawingId + '/flatness.back'
const dimensionId = 'flatness-dimension'
const frame = {
  type: 'feature_control_frame', id: dimensionId, layer: 'DIMENSIONS', insert: [20, 15], height: 10,
  cells: [{ symbol: 'flatness', width: 10 }, { value: '0.02', width: 20 }],
}
const leader = {
  type: 'leader', id: 'flatness-leader', layer: 'DIMENSIONS', annotationId: dimensionId,
  targetId: 'body-edge', point: [0, 0], base: [0, 20], height: 5,
}
const edge = { type: 'line', id: leader.targetId, layer: 'SECTION', start: [-40, 0], end: [40, 0] }
const drawing = {
  version: 1, units: 'mm', drawing_id: drawingId, sheet: { bounds: [-80, -60, 100, 60] },
  entities: [leader, edge, frame],
}

function source(anchor?: BalloonPoint) {
  const sheet: InspectionSheet = {
    drawingId, versionId: drawingId, part: 'flange', ruleVersion: 'flange-section/1',
    characteristics: [{
      id, dimensionId, featureId: 'body', name: '基体背面平面度', statement: '基体背面平面度 0.02 mm',
      nominal: 0.02, unit: 'mm', reference: false, designation: null, lowerLimit: null, upperLimit: null,
      toleranceSource: null, views: ['A-A 全剖'], review: '待工程复核',
      source: { path: 'flange.recipe.flatness.tolerance', original: null, status: '待核对原始要求' },
      positions: [{ id: id + '/group', instanceId: null, label: '基体背面平面度' }],
      readback: anchor ? { handle: 'F4', value: 0.02, anchor } : null,
    }],
  }
  return { sheet, scene: balloonScene(drawing, sheet), parentId: null }
}

it('按 annotationId 连接后置形位框，绘制平面度矢量符号、分隔线、数值和轮廓箭头', () => {
  const { scene } = source()
  const bounds = { left: 20, bottom: 15, right: 50, top: 25 }
  expect(scene.anchors).toEqual({ [dimensionId]: [40, 20] })
  expect(scene.texts).toEqual([{ text: '0.02', height: 4, angle: 0, at: [40, 20], bounds }])
  expect(scene.paths.filter(path => path.layer === 'DIMENSIONS').map(path => path.d)).toEqual([
    'M0 0 L0 20 M0 20 L20 20 M0 0 L-0.75 4 L0.75 4 Z',
    'M20 15 L50 15 L50 25 L20 25 Z M30 15 L30 25 M21.4 18.2 L26.8 18.2 L28.6 21.8 L23.2 21.8 Z',
  ])
  expect(scene.obstacles).toContainEqual(bounds)
  const protectedPoints: BalloonPoint[] = [[0, 0], [-0.75, 4], [0.75, 4], [0, 10], [10, 20], [20, 20], [25, 20], [49, 24]]
  for (const point of protectedPoints) expect(scene.obstacles.some(box => contains(box, point))).toBe(true)
  expect(scene.obstacles.some(box => contains(box, [10, 10]))).toBe(false)
})

it('回读数值格中心优先，气泡连线在框边截止，SVG 保留两格形位框和原引线', () => {
  const anchor: BalloonPoint = [40.0000001, 20]
  const data = source(anchor)
  const { scene } = data
  const { candidates } = balloonCandidates(data, 'hole')
  expect(candidates).toHaveLength(1)
  expect(candidates[0]?.anchor).toEqual(anchor)
  expect(scene.anchors[dimensionId]).toEqual(anchor)
  expect(scene.texts[0]?.at).toEqual(anchor)
  const [mark] = layoutBalloons(scene, candidates, [], true)
  if (!mark) throw new Error('缺少平面度气泡')
  const center: BalloonPoint = [anchor[0], 40]
  const locked = { ...mark, center, locked: true }
  const marks = layoutBalloons(scene, candidates, [locked], false)
  expect(marks[0]?.issue).toBeNull()
  expect(balloonRender(scene, candidates).geometry(locked, center)).toMatchObject({ tip: [anchor[0], 25], dotRadius: 0 })
  const svg = reportSvg(data, candidates, marks, {
    jobId: drawingId, operation: '精加工', mode: 'hole', revision: 1, batch: 'B01', piece: '001',
    id: '735ca42a-a034-45ca-b8eb-084556190952', requestId: '2dce9fc5-7ff9-47bb-ad03-721cd2ef43ae',
    createdAt: '2026-12-29T12:00:00Z', pointCount: 1, measuredCount: 0,
  })
  for (const path of scene.paths) expect(svg).toContain(`<path d="${path.d}"`)
  expect(svg).toContain('transform="translate(40.0000001 -20) rotate(0)" font-size="4">0.02</text>')
  expect(svg).toContain(`data-number="01" data-item-id="${id}"`)
  expect(svg).toContain('x2="40.0000001" y2="-25"')
})

it('拖动复核拒绝压住框格、箭头、引线或从数值格穿过符号格', () => {
  const data = source()
  const { candidates } = balloonCandidates(data, 'group')
  const [mark] = layoutBalloons(data.scene, candidates, [], true)
  if (!mark) throw new Error('缺少平面度气泡')
  const review = (center: BalloonPoint) =>
    layoutBalloons(data.scene, candidates, [{ ...mark, center, locked: true }], false)[0]?.issue
  expect(review([25, 20])).toBe('气泡遮挡尺寸或文字')
  expect(review([48, 20])).toBe('气泡遮挡尺寸或文字')
  expect(review([0, 4])).toBe('气泡遮挡尺寸或文字')
  expect(review([10, 20])).toBe('气泡遮挡尺寸或文字')
  expect(review([10, 29])).toBe('引线穿过尺寸或文字')
  expect(review([40, 40])).toBeNull()
})

it('拒绝悬空引线、错误的基准格和含标记的公差值', () => {
  const { sheet } = source()
  expect(() => balloonScene({ ...drawing, entities: [leader, edge] }, sheet)).toThrow('图元清单无效')
  const datum = { ...frame, cells: [...frame.cells, { datum: 'A', width: 10 }] }
  expect(() => balloonScene({ ...drawing, entities: [datum] }, sheet)).toThrow('无基准平面度')
  const markup = { ...frame, cells: [frame.cells[0], { value: '<svg>', width: 20 }] }
  expect(() => balloonScene({ ...drawing, entities: [markup] }, sheet)).toThrow('单行纯文本')
})
