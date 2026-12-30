/** D03 工序范围按特性选择，按组或逐孔继承已保存的编号。 */
import { expect, it } from 'vitest'
import { balloonCandidates, balloonScopeItems } from '../src/cad-balloon-candidates.ts'
import {
  balloonPlan, type BalloonMode, type BalloonPlan, type BalloonPoint, type BalloonSource,
} from '../src/cad-balloon-contract.ts'
import { flangeInstanceId } from '../src/cad-flange.ts'
import type { InspectionItem } from '../src/cad-inspection-contract.ts'

const drawingId = '9e598f61-8956-4733-803e-9518fe03b5a8'
const nextId = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
const centers: BalloonPoint[] = [[40, 0], [0, 40], [-40, 0], [0, -40]]

function item(field: string, name: string, dimensionId: string, nominal: number, perHole = false): InspectionItem {
  const id = drawingId + '/' + field
  const positions = centers.map((center, index) => {
    const holeId = flangeInstanceId(index, centers.length)
    return { id: id + '/' + holeId, instanceId: holeId, holeId, label: '盲孔 ' + String(index + 1), center }
  })
  return {
    id, name, dimensionId, featureId: perHole ? 'holes' : 'body', nominal, statement: name + String(nominal),
    reference: false, unit: 'mm', designation: null, lowerLimit: null, upperLimit: null, toleranceSource: null,
    source: { path: 'flange.recipe.' + field, original: null, status: '待核对原始要求' }, review: '待工程复核',
    views: ['端视图'], readback: null,
    positions: perHole ? positions : [{ id: id + '/group', label: name, instanceId: null }],
  }
}

const outer = item('outerDiameter', '外径', 'outer-dimension', 120)
const pitch = item('pitchDiameter', '分度圆', 'pitch-dimension', 80)
const diameter = item('holeDiameter', '孔径', 'hole-dimension', 8, true)
const depth = item('blindHole.depth', '圆柱深度', 'blind-depth-dimension', 10, true)
const tip = item('blindHole.tipDepth', '钻尖深度', 'blind-tip-depth-dimension', 2, true)
const reference = { ...item('length', '参考长度', 'length-dimension', 20), reference: true }
const end = { ...depth, positions: depth.positions.slice(0, 2) }
const section: InspectionItem = {
  ...depth, positions: depth.positions.slice(1), views: ['A-A 剖视图'], readback: { handle: 'D1', value: 10, anchor: [16, -25] },
}
const all = [outer, pitch, diameter, depth, tip]

function source(characteristics = [outer, reference, pitch, diameter, end, tip, section, section]): BalloonSource {
  return {
    parentId: null, sheet: { drawingId, versionId: drawingId, part: 'flange', ruleVersion: 'flange-section/1', characteristics },
    scene: {
      box: { left: -100, right: 100, bottom: -120, top: 100 }, radius: 4,
      paths: [], texts: [], obstacles: [], anchors: { 'blind-depth-dimension': [12, -20] },
    },
  }
}

function saved(mode: BalloonMode, itemIds: string[], previous?: BalloonPlan, initialOrder?: readonly string[]) {
  const { candidates, retired, issues } = balloonCandidates(source(), mode, previous, itemIds, initialOrder)
  expect(issues).toEqual([])
  const active = candidates.map(({ key, number, signature }) => ({
    key, number, signature, center: [number, -30], locked: true, retired: false,
  }))
  return balloonPlan.parse({
    jobId: drawingId, revision: (previous?.revision ?? 0) + 1, operation: '钻孔 · 二次装夹', mode, itemIds,
    rows: [...active, ...retired],
  })
}

it('范围清单按图合并视图，排除参考项并保留全部去重测点和回读位置', () => {
  const input = source()
  const items = balloonScopeItems(input.sheet)
  expect(items.map(row => row.id)).toEqual(all.map(row => row.id))
  expect(items[3]).toEqual({ ...section, views: ['端视图', 'A-A 剖视图'], positions: depth.positions })
  expect(end.positions).toHaveLength(2)
  expect(section.positions).toHaveLength(3)
  const selected = [' ' + tip.id + ' ', depth.id] as const
  const result = balloonCandidates(input, 'group', undefined, selected)
  expect(result.issues).toEqual([])
  expect(result.candidates.map(row => [row.number, row.item.id, row.positions])).toEqual([
    [1, depth.id, depth.positions], [2, tip.id, tip.positions],
  ])
  expect(result.candidates[0]?.anchor).toEqual(section.readback?.anchor)
})

it.each([
  { items: all, count: 14 },
  { items: [outer, pitch, diameter, depth], count: 10 },
  { items: [depth], count: 4 },
])('独立工序首次逐孔只给所选特性连续编号，共 $count 号', ({ items, count }) => {
  const { candidates, retired, issues } = balloonCandidates(source(), 'hole', undefined, items.map(row => row.id))
  expect(issues).toEqual([])
  expect(retired).toEqual([])
  expect(candidates.map(row => row.number)).toEqual(Array.from({ length: count }, (_, index) => index + 1))
  expect(candidates.every(row => row.change === 'initial')).toBe(true)
  expect(candidates.flatMap(row => row.positions)).toEqual(items.flatMap(row => row.positions))
  expect(candidates.filter(row => row.item.id === depth.id).map(row => row.anchor)).toEqual(centers)
})

it('同孔多个测点一起展开，未选中的跨视图冲突不影响本工序', () => {
  const extra = depth.positions.map(point => ({ ...point, id: point.id + '/second' }))
  const input = source([diameter, { ...diameter, nominal: 12 }, end, section, { ...depth, positions: extra }])
  const result = balloonCandidates(input, 'hole', undefined, [depth.id])
  expect(result.issues).toEqual([])
  expect(result.candidates.map(row => row.positions)).toEqual(depth.positions.map((point, index) => [point, extra[index]]))
  expect(balloonCandidates(input, 'hole', undefined, [diameter.id]).issues.join()).toContain('跨视图')
})

it('首次按勾选顺序分配组号，范围仍按图序，重读仅凭已存编号还原', () => {
  const scope = [outer.id, depth.id, tip.id]
  const order = [tip.id, outer.id, depth.id] as const
  const plan = saved('group', scope, undefined, order)
  expect(plan.itemIds).toEqual([outer.id, depth.id, tip.id])
  const loaded = balloonCandidates(source(), 'group', plan, plan.itemIds)
  expect(loaded.issues).toEqual([])
  expect(loaded.candidates.map(row => [row.item.id, row.number, row.change])).toEqual([
    [tip.id, 1, 'same'], [outer.id, 2, 'same'], [depth.id, 3, 'same'],
  ])
})

it('全图首次逐孔按勾选顺序展开，跨视图孔深合并后仍按图纸孔序连号', () => {
  const order = [depth, outer, tip, pitch, diameter]
  const empty: BalloonPlan = { jobId: drawingId, revision: 0, operation: '钻孔', rows: [], mode: 'hole' }
  const result = balloonCandidates(source(), 'hole', empty, undefined, order.map(row => ' ' + row.id))
  expect(result.issues).toEqual([])
  expect(result.candidates.map(row => row.number)).toEqual(Array.from({ length: 14 }, (_, index) => index + 1))
  expect(result.candidates.flatMap(row => row.positions)).toEqual(order.flatMap(row => row.positions))
})

it.each([
  { reason: '空列表', order: [] },
  { reason: '空白', order: [depth.id, ' '] },
  { reason: '漏项', order: [depth.id] },
  { reason: '多项', order: [tip.id, depth.id, outer.id] },
  { reason: '范围外替换', order: [depth.id, outer.id] },
  { reason: '重复', order: [depth.id, ' ' + depth.id] },
  { reason: '参考项', order: [depth.id, reference.id] },
])('首次编号顺序含$reason 时拒绝分配', ({ order }) => {
  const result = balloonCandidates(source(), 'group', undefined, [depth.id, tip.id], order)
  expect(result.issues.join()).toContain('首次编号顺序')
  expect(result.candidates).toEqual([])
})

it('已有本版、父版或停用编号时拒绝重新指定首次顺序', () => {
  const scope = [depth.id, tip.id]
  const plan = saved('group', scope)
  const next = source()
  next.parentId = drawingId
  next.sheet.versionId = nextId
  const retired = { ...plan, rows: plan.rows.map(row => ({ ...row, retired: true })) }
  for (const [input, prior] of [[source(), plan], [next, plan], [next, retired]] as const) {
    const result = balloonCandidates(input, 'group', prior, scope, [tip.id, depth.id])
    expect(result.issues.join()).toContain('已有历史编号')
    expect(result.candidates).toEqual([])
    expect(result.retired).toEqual([])
  }
})

it.each(['group', 'hole'] as const)('%s 同版移出范围冻结原号和位置，新增项另取号，恢复原号复验', (mode) => {
  const original = saved(mode, [diameter.id, depth.id])
  const count = mode === 'group' ? 1 : 4
  const narrowed = saved(mode, [depth.id, tip.id], original)
  const removed = original.rows.slice(0, count)
  expect(narrowed.rows.filter(row => row.retired)).toEqual(removed.map(row => ({ ...row, retired: true })))
  expect(narrowed.rows.slice(0, count)).toEqual(original.rows.slice(count))
  expect(narrowed.rows.slice(count, count * 2).map(row => row.number)).toEqual(removed.map(row => row.number + count * 2))
  const restored = balloonCandidates(source(), mode, narrowed, [diameter.id, depth.id, tip.id])
  expect(restored.issues).toEqual([])
  expect(restored.retired).toEqual([])
  expect(restored.candidates.slice(0, count).map(row => [row.key, row.number, row.change]))
    .toEqual(removed.map(row => [row.key, row.number, 'recheck']))
  expect(restored.candidates.slice(count).every(row => row.change === 'same')).toBe(true)
  expect(original.rows.every(row => !row.retired)).toBe(true)
})

it('省略范围或传 undefined 都按全图补号，已存范围只提供历史编号', () => {
  const previous = saved('group', [depth.id])
  const input = source()
  const full = balloonCandidates(input, 'group', previous)
  expect(balloonCandidates(input, 'group', previous, undefined)).toEqual(full)
  expect(full.issues).toEqual([])
  expect(full.candidates.map(row => [row.number, row.item.id, row.change])).toEqual([
    [1, depth.id, 'same'], [2, outer.id, 'new'], [3, pitch.id, 'new'], [4, diameter.id, 'new'], [5, tip.id, 'new'],
  ])
})

it('直接父版改孔深、删钻尖、新增工序特性，按孔分别继承、复验、停用及补号', () => {
  const parent = saved('hole', [diameter.id, depth.id, tip.id])
  const next = source([outer, diameter, { ...depth, nominal: 12, statement: '圆柱深度12' }])
  next.sheet.versionId = nextId
  next.parentId = drawingId
  const { candidates, retired, issues } = balloonCandidates(next, 'hole', parent, [outer.id, diameter.id, depth.id])
  expect(issues).toEqual([])
  expect(candidates.slice(0, 8).map(row => [row.key, row.number, row.change]))
    .toEqual(parent.rows.slice(0, 8).map(row => [row.key, row.number, row.number <= 4 ? 'same' : 'recheck']))
  expect(candidates[8]).toMatchObject({ item: { id: outer.id }, number: 13, change: 'new' })
  expect(retired).toEqual(parent.rows.slice(8).map(row => ({ ...row, retired: true })))
})

it.each([
  { ids: [], reason: '范围' },
  { ids: [depth.id, '  '], reason: '首尾空格' },
  { ids: [depth.id, ' ' + depth.id], reason: '重复' },
  { ids: [depth.id, reference.id], reason: '参考项' },
  { ids: [depth.id, 'removed'], reason: '未知特性' },
  { ids: ['x'.repeat(513)], reason: '512' },
  { ids: Array.from({ length: 2049 }, (_, index) => String(index)), reason: '2048' },
])('非法工序范围报告 $reason，避免生成部分编号或误停用历史号', ({ ids, reason }) => {
  const result = balloonCandidates(source(), 'group', saved('group', [depth.id]), ids)
  expect(result.issues.join()).toContain(reason)
  expect(result.candidates).toEqual([])
  expect(result.retired).toEqual([])
})
