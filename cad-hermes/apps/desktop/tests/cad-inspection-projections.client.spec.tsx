// @vitest-environment jsdom
import { useState } from 'react'
import { render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { InspectionItem, InspectionPosition, InspectionSheet } from '../src/cad-inspection-contract.ts'
import { InspectionFields } from '../src/client/cad-inspection-fields.tsx'
import { choose } from './cad-flange-group-controls.fixture.ts'
import { click, workspaceApi } from './cad-flange-workspace.fixture.ts'

workspaceApi()

function hole(id: string, cut: 'axis' | 'offset' | 'missed'): InspectionPosition {
  const projections: NonNullable<InspectionPosition['projections']> = [
    { viewId: 'end', name: '端视图', kind: 'end', entityIds: [id + '-circle'] },
  ]
  if (cut !== 'missed') {
    projections.push({ viewId: 'section', name: 'A-A 全剖', kind: cut, entityIds: [id + '-edge', id + '-hatch'] })
  }
  projections.push({ viewId: 'g1-detail', name: 'G1 沉孔孔轴详图', kind: 'detail', entityIds: ['g1-profile'] })
  return { id: 'depth/' + id, instanceId: id, holeId: id, label: '沉孔 ' + id, projections, sectionMissed: cut === 'missed' }
}

const first = hole('1', 'axis')
const item: InspectionItem = {
  id: 'depth', featureId: 'counterbores', dimensionId: 'depth-dimension',
  name: '沉孔深度', statement: '沉孔深度 5 mm', unit: 'mm', nominal: 5, reference: false,
  designation: null, lowerLimit: null, upperLimit: null, toleranceSource: null, review: '待工程复核',
  source: { path: 'flange.recipe.counterbore.depth', original: null, status: '待核对' },
  views: ['端视图', 'A-A 全剖'], readback: { handle: 'AF', value: 5, anchor: [0, 0] },
  positions: [first, hole('2', 'offset'), hole('3', 'missed')],
}
const sheet: InspectionSheet = {
  part: 'flange', drawingId: 'flange', versionId: 'v1', ruleVersion: 'flange-section/1', characteristics: [item],
}
const onItem = vi.fn()

function Targets() {
  const [id, setId] = useState(first.id)
  return <InspectionFields sheet={sheet} item={item} position={item.positions.find(point => point.id === id)}
    onItem={onItem} onPosition={setId} />
}

function detail(label: string) {
  return screen.getByText(label, { selector: 'dt' }).nextElementSibling?.textContent
}

it('切换测点同步显示过轴、偏切和未剖到，来源图元与回读句柄分别展示', async () => {
  render(<Targets />)
  expect(detail('测点视图')).toBe('端视图、A-A 过轴、共用详图')
  click('来源依据')
  expect(screen.queryByText('视图', { selector: 'dt' })).toBeNull()
  expect(detail('端视图 · 图元 ID')).toBe('1-circle')
  expect(detail('A-A 全剖 · 图元 ID')).toBe('1-edge、1-hatch')
  expect(detail('句柄')).toBe('AF')

  await choose('测点', '沉孔 2')
  expect(detail('测点视图')).toBe('端视图、A-A 偏切、共用详图')
  expect(detail('端视图 · 图元 ID')).toBe('2-circle')
  expect(detail('A-A 全剖 · 图元 ID')).toBe('2-edge、2-hatch')
  expect(screen.queryByText('1-circle')).toBeNull()

  await choose('测点', '沉孔 3')
  expect(detail('测点视图')).toBe('端视图、A-A 未剖到、共用详图')
  expect(detail('端视图 · 图元 ID')).toBe('3-circle')
  expect(screen.queryByText('A-A 全剖 · 图元 ID')).toBeNull()
  expect(detail('G1 沉孔孔轴详图 · 图元 ID')).toBe('g1-profile')
  expect(detail('句柄')).toBe('AF')
})

it('只有端视图时不推断未剖到，旧清单和阀杆沿用特性视图', () => {
  const position = { ...first, projections: first.projections?.filter(view => view.kind === 'end') }
  const props = { sheet, item, position, onItem, onPosition: vi.fn() }
  const view = render(<InspectionFields {...props} />)
  expect(detail('测点视图')).toBe('端视图')
  click('来源依据')
  view.rerender(<InspectionFields {...props} position={{ id: first.id, instanceId: '1', label: first.label }} />)
  expect(screen.queryByText('测点视图')).toBeNull()
  expect(detail('视图')).toBe('端视图、A-A 全剖')

  const stem = { ...item, views: ['主视图'] }
  view.rerender(<InspectionFields {...props} sheet={{ ...sheet, part: 'stem', characteristics: [stem] }} item={stem} />)
  expect(screen.queryByText('测点视图')).toBeNull()
  expect(detail('视图')).toBe('主视图')
})
