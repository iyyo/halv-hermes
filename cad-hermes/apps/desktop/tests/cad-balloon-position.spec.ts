/** S03 固定模型坐标，核对气泡场景和冻结 SVG 使用同一处位置度框。 */
import { expect, it } from 'vitest'
import { balloonCandidates } from '../src/cad-balloon-candidates.ts'
import { contains } from '../src/cad-balloon-collision.ts'
import type { BalloonPoint } from '../src/cad-balloon-contract.ts'
import { layoutBalloons } from '../src/cad-balloon-layout.ts'
import { balloonRender } from '../src/cad-balloon-render.ts'
import { balloonScene } from '../src/cad-balloon-scene.ts'
import type { InspectionSheet } from '../src/cad-inspection-contract.ts'
import { reportSvg } from '../src/cad-report-svg.ts'

const drawingId = '60514974-86f0-422c-b8a5-f41451cfdbf0'
const dimensionId = 'position-dimension'
const id = drawingId + '/position.tolerance'
const holeId = 'hole-0-of-1'
const source = 'flange.recipe.position.tolerance'
const frame = {
  type: 'feature_control_frame', id: dimensionId, layer: 'DIMENSIONS', source, insert: [20, 15], height: 10,
  cells: [{ symbol: 'position', width: 10 }, { value: 'Ø0.1', width: 20 }, { datum: 'BC', width: 16 }, { datum: 'A', width: 10 }],
}
const leader = {
  type: 'leader', id: 'position-leader', layer: 'DIMENSIONS', source, annotationId: dimensionId,
  targetId: holeId, point: [0, 0], base: [0, 20], height: 5,
}
const face = {
  type: 'datum_feature', id: 'position-datum-A', layer: 'DIMENSIONS', source, datum: 'A',
  targetId: 'body', edgeIndex: 0, point: [-50, -25], base: [-50, -45], height: 5,
}
const axis = {
  type: 'datum_feature', id: 'position-datum-BC', layer: 'DIMENSIONS', source, datum: 'BC',
  targetId: 'position-extension-BC', point: [-40, 10], base: [-65, 10], height: 5,
}
const drawing = {
  version: 1, units: 'mm', drawing_id: drawingId, sheet: { bounds: [-100, -70, 110, 70] },
  entities: [
    leader, frame, face, axis,
    { type: 'circle', layer: 'HOLES', id: holeId, center: [0, -10], radius: 10 },
    { type: 'polyline', layer: 'SECTION', id: 'body', points: [[-70, -25], [-30, -25], [-30, -15]] },
    { type: 'line', layer: 'DIMENSIONS', id: axis.targetId, source, start: [-40, -5], end: [-40, 25] },
    { type: 'text', layer: 'NOTES', id: 'position-group-note', source, text: 'G1  1 孔', insert: [20, 31], height: 4 },
  ],
}

function data(anchor?: BalloonPoint) {
  const sheet: InspectionSheet = {
    drawingId, versionId: drawingId, part: 'flange', ruleVersion: 'flange-section/1',
    characteristics: [{
      id, dimensionId, featureId: 'holes', name: 'G1 孔组位置度', statement: 'G1 孔组位置度 Ø0.1 mm · BC 内孔轴线 · A 基体正面',
      nominal: 0.1, unit: 'mm', reference: false, designation: null, lowerLimit: null, upperLimit: null,
      toleranceSource: null, views: ['端视图', 'A-A 全剖'], review: '待工程复核',
      source: { path: source, original: null, status: '待核对原始要求' },
      positions: [{ id: id + '/' + holeId, instanceId: holeId, holeId, center: [0, -10], label: '通孔 1' }],
      readback: anchor ? { handle: 'AA', value: 0.1, anchor } : null,
    }],
  }
  return { sheet, scene: balloonScene(drawing, sheet), parentId: null }
}

it('按格宽绘制十字圆和分隔线，基准格按明示顺序，基准三角与字母框沿轮廓法线连接', () => {
  const { scene } = data()
  expect(scene.anchors).toEqual({ [dimensionId]: [40, 20] })
  expect(scene.texts.map(row => row.text)).toEqual(['Ø0.1', 'BC', 'A', 'A', 'BC', 'G1  1 孔'])
  expect(scene.texts.slice(0, 5)).toMatchObject([
    { at: [40, 20], height: 4, bounds: { left: 20, right: 76, bottom: 15, top: 25 } },
    { at: [58, 20], height: 5.2, bounds: { left: 50, right: 66 } },
    { at: [71, 20], height: 5.2, bounds: { left: 66, right: 76 } },
    { at: face.base, height: 5 }, { at: axis.base, height: 5 },
  ])
  expect(scene.paths.slice(0, 4).map(row => row.d)).toEqual([
    'M0 0 L0 20 M0 20 L20 20 M0 0 L-0.75 4 L0.75 4 Z',
    'M20 15 L76 15 L76 25 L20 25 Z M30 15 L30 25 M50 15 L50 25 M66 15 L66 25 ' +
      'M27.5 20 A2.5 2.5 0 0 1 22.5 20 A2.5 2.5 0 0 1 27.5 20 Z M21.2 20 L28.8 20 M25 16.2 L25 23.8',
    'M-53 -25 L-47 -25 L-50 -30 Z M-50 -30 L-50 -40 M-55 -50 L-45 -50 L-45 -40 L-55 -40 Z',
    'M-40 13 L-40 7 L-45 10 Z M-45 10 L-57.5 10 M-72.5 5 L-57.5 5 L-57.5 15 L-72.5 15 Z',
  ])
  const points: BalloonPoint[] = [[-53, -25], [-50, -35], [-40, 24], [-45, 10], [-55, 10], [-72, 14], [0.75, 4]]
  for (const point of points) expect(scene.obstacles.some(box => contains(box, point))).toBe(true)
})

it('回读优先，按组引线收在数值格边缘，冻结 SVG 与预览的图元、标号和字母一致', () => {
  const anchor: BalloonPoint = [40.0000001, 20]
  const input = data(anchor)
  const { scene } = input
  const { candidates } = balloonCandidates(input, 'group')
  expect(candidates).toMatchObject([{ anchor, positions: [{ holeId }] }])
  expect(scene.anchors[dimensionId]).toEqual(anchor)
  expect(scene.texts[0]?.at).toEqual(anchor)
  const [mark] = layoutBalloons(scene, candidates, [], true)
  if (!mark) throw new Error('缺少位置度气泡')
  expect(mark.issue).toBeNull()
  const center: BalloonPoint = [anchor[0], 0]
  const locked = { ...mark, center, locked: true }
  const marks = layoutBalloons(scene, candidates, [locked], false)
  expect(marks[0]?.issue).toBeNull()
  expect(balloonRender(scene, candidates).geometry(locked, center)).toMatchObject({ tip: [anchor[0], 15], dotRadius: 0 })
  const svg = reportSvg(input, candidates, marks, {
    jobId: drawingId, operation: '精加工', mode: 'group', revision: 1, batch: 'B01', piece: '001',
    id: '735ca42a-a034-45ca-b8eb-084556190952', requestId: '2dce9fc5-7ff9-47bb-ad03-721cd2ef43ae',
    createdAt: '2026-12-29T12:00:00Z', pointCount: 1, measuredCount: 0,
  })
  for (const { d } of scene.paths) expect(svg).toContain(`<path d="${d}"`)
  expect(svg).toContain('transform="translate(40.0000001 -20) rotate(0)" font-size="4">Ø0.1</text>')
  expect(svg.match(/>BC<\/text>/gu)).toHaveLength(2)
  expect(svg).toContain(`data-number="01" data-item-id="${id}"`)
  expect(svg).toContain('x2="40.0000001" y2="-15"')
})

it('拖动复核保护基准格、符号格、箭头、组别文字、基准三角及延长线', () => {
  const input = data()
  const { candidates } = balloonCandidates(input, 'group')
  const [mark] = layoutBalloons(input.scene, candidates, [], true)
  if (!mark) throw new Error('缺少位置度气泡')
  const issue = (center: BalloonPoint) =>
    layoutBalloons(input.scene, candidates, [{ ...mark, center, locked: true }], false)[0]?.issue
  for (const x of [10, 90]) expect(issue([x, 28])).toBe('引线穿过尺寸或文字')
  const targets: BalloonPoint[] = [[58, 20], [26, 33], [0, 2], [-40, 22], [-50, -27], [-50, -36], [-65, 10]]
  for (const target of targets) expect(issue(target)).toBeTruthy()
  expect(issue([40, 46])).toBeNull()
})

it('拒绝缺失基准、底边悬空的三角和偏离受控圆的箭头', () => {
  const { sheet } = data()
  const scene = (entities: unknown[]) => balloonScene({ ...drawing, entities }, sheet)
  expect(() => scene(drawing.entities.filter(item => item.type !== 'datum_feature'))).toThrow('基准标识')
  expect(() => scene(drawing.entities.filter(item => item !== face))).toThrow('图元清单无效')
  for (const item of [{ ...axis, point: [-40, 24], base: [-65, 24] }, { ...leader, point: [0, 1] }]) {
    expect(() => scene(drawing.entities.map(row => row.id === item.id ? item : row))).toThrow('图元清单无效')
  }
})
