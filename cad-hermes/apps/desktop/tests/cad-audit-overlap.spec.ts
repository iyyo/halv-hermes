/** 单独核对审图清单中的直线、视图归属及重叠位置。 */
import { expect, it } from 'vitest'
import { auditOverlap } from '../src/cad-audit-overlap.ts'

type Entity = { type: string; id?: string; [field: string]: unknown }

function snapshot(entities: Entity[], views: unknown[] = [], layers = {}, positionViews = {}) {
  return {
    bytes: Buffer.alloc(0), readback: undefined, drawing: { entities, layers },
    sheet: {
      versionId: 'revision', inspection: { views }, positionViews,
      drawing: { drawing_id: 'drawing', entities: entities.map(({ id, type }) => ({ id, type })) },
    },
  }
}

function edge(id: string, start: number[], end: number[], layer = 'OUTLINE') {
  return { type: 'line', id, start, end, layer }
}

const left = edge('left', [0, 4], [12, 4])
const right = edge('right', [21, 4], [7, 4])

it('locates the shared span of two reversed edges on the named view', () => {
  const input = snapshot([right, left], [{ id: 'end-view', name: '端视图' }])
  const issues = auditOverlap(input)
  expect(issues).toHaveLength(1)
  const { detail, ...fields } = issues.at(0) ?? {}
  expect(detail).toContain('left 与 right')
  expect(fields).toEqual({
    category: 'review', title: '同层直线部分重叠',
    location: '端视图 · 图层 OUTLINE · 重叠段坐标 (7, 4) 至 (12, 4)',
  })
  expect(input.drawing.entities).toEqual([right, left])
})

it('reports containment on a vertical edge, including a shared endpoint', () => {
  const outer = edge('outer', [-1, 10], [-1, -5])
  for (const top of [6, 10]) {
    const inner = edge('inner', [-1, 0], [-1, top])
    const issues = auditOverlap(snapshot([inner, outer]))
    expect(issues).toHaveLength(1)
    expect(issues[0]?.detail).toContain('outer 与 inner 共线，前者包含后者')
    expect(issues[0]?.location).toContain(`(-1, 0) 至 (-1, ${top})`)
  }
})

it('uses the actual endpoints of the overlap on steep and shallow oblique lines', () => {
  const steep = edge('steep', [1, 3], [5, -9], 'SECTION')
  const shallow = edge('shallow', [0.1, 0.2], [0.7, 0.5])
  const issues = auditOverlap(snapshot([
    steep, edge('steep-2', [3, -3], [0, 6], 'SECTION'),
    shallow, edge('shallow-2', [1.1, 0.7], [0.3, 0.3]),
  ]))
  expect(issues.map(row => row.location)).toEqual([
    '图层 SECTION · 重叠段坐标 (3, -3) 至 (1, 3)',
    '图层 OUTLINE · 重叠段坐标 (0.3, 0.3) 至 (0.7, 0.5)',
  ])
})

it('leaves identical edges in either direction to the existing coincidence check', () => {
  const reversed = edge('reversed', left.end, left.start)
  expect(auditOverlap(snapshot([left, reversed, { ...left, id: 'copy' }]))).toEqual([])
  const outer = edge('outer', [-2, 4], [15, 4])
  expect(auditOverlap(snapshot([outer, left, reversed]))).toHaveLength(1)
})

it('keeps separate overlaps across a chain and skips zero-length and touching spans', () => {
  const bridge = edge('bridge', [5, 4], [15, 4])
  const tail = edge('tail', [12, 4], [20, 4])
  const issues = auditOverlap(snapshot([tail, left, bridge, edge('point', [6, 4], [6, 4])]))
  expect(issues.map(row => row.detail)).toEqual([
    expect.stringContaining('left 与 bridge'), expect.stringContaining('bridge 与 tail'),
  ])
})

it.each([
  edge('touch', [12, 4], [22, 4]),
  edge('separate', [12.000001, 4], [22, 4]),
  edge('roundoff', [12 - 1e-12, 4], [22, 4]),
  edge('parallel', [4, 4.000001], [9, 4.000001]),
  edge('tilted', [4, 4], [9, 4.000001]),
  edge('crossing', [9, 6], [8, 2]),
  edge('other-layer', [4, 4], [9, 4], 'SECTION'),
  edge('invalid', [4, 4], [Infinity, 4]),
  { ...right, id: 'dimension', type: 'linear_dimension' },
])('skips $id', (other) => {
  expect(auditOverlap(snapshot([left, other]))).toEqual([])
})

it('keeps the collinearity tolerance in drawing units on a long, offset diagonal', () => {
  const a = edge('diagonal', [-900000, -900000], [900000, 900000])
  const b = edge('neighbor', [200000, 200000.00001], [400000, 400000.00001])
  expect(auditOverlap(snapshot([a, b]))).toEqual([])
})

it('separates source views and resolves drawing membership from the inspection sheet', () => {
  const main = { ...left, source: { viewId: 'main', path: 'stem.segments' } }
  const detail = { ...right, source: { viewId: 'detail' } }
  const views = [{ id: 'main', name: '主视图' }, { id: 'detail', name: '方头详图', entityIds: ['right'] }]
  expect(auditOverlap(snapshot([main, detail]))).toEqual([])
  expect(auditOverlap(snapshot([main, right], views))).toEqual([])
  expect(auditOverlap(snapshot([left, right], views))).toEqual([])
  expect(auditOverlap(snapshot([{ ...left, viewId: 'detail' }, right], views))[0]?.location).toContain('方头详图')
  expect(auditOverlap(snapshot([main, { ...right, viewId: 'main' }], views))).toEqual([])
})

it('uses the saved position projections and skips ambiguous view membership', () => {
  const front = { viewId: 'front', name: '端视图', entityIds: ['left', 'right'] }
  const cut = { viewId: 'cut', name: '剖视图', entityIds: ['left'] }
  const input = (projections: unknown[]) => snapshot([left, right], [], {}, { hole: { projections } })
  expect(auditOverlap(input([front]))[0]?.location).toContain('端视图')
  expect(auditOverlap(input([front, cut]))).toEqual([])
})

it('skips unassigned edges when only the source metadata reveals multiple views', () => {
  const main = { ...edge('main-edge', [0, 8], [10, 8]), source: { viewId: 'main' } }
  const detail = { ...edge('detail-edge', [0, 9], [10, 9]), source: { viewId: 'detail' } }
  expect(auditOverlap(snapshot([left, right, main, detail]))).toEqual([])
})

it('ignores deliberate construction, dimension, axis and annotation lines', () => {
  for (const layer of ['CENTER', 'centerline', 'DIMENSIONS', 'CUT', 'NOTES', 'HATCH', '辅助线', 'CONSTRUCTION']) {
    expect(auditOverlap(snapshot([{ ...left, layer }, { ...right, layer }]))).toEqual([])
  }
  expect(auditOverlap(snapshot([left, right], [], { OUTLINE: { linetype: 'CENTER' } }))).toEqual([])
  expect(auditOverlap(snapshot([left, { ...right, source: { role: 'construction' } }]))).toEqual([])
})

it('uses original entity indexes and layer 0 for legacy lines without IDs or metadata', () => {
  const input = snapshot([
    { type: 'text' }, { type: 'line', start: [0, 0], end: [6, 0] },
    { type: 'line', start: [3, 0], end: [9, 0], layer: '0' },
  ])
  const issues = auditOverlap({ ...input, sheet: { ...input.sheet, inspection: undefined, positionViews: undefined } })
  expect(issues[0]?.detail).toContain('图元 2 与 图元 3')
  expect(issues[0]?.location).toContain('图层 0')
})
