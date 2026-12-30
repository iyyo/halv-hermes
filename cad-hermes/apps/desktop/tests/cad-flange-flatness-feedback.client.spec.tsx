// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { InspectionSheet } from '../src/cad-inspection-contract.ts'
import { holesOf } from '../src/client/cad-flange-sketch.tsx'
import { FlangeWorkspace } from '../src/client/cad-flange-workspace.tsx'
import { button, click, first, jobId, recipe, ticketId, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const part = { ...recipe, thickness: 20, flatness: { face: 'front' as const, tolerance: 0.02 } }
const parent = { ...first, jobId: ticketId }
const current = { ...first, flange: { drawingId: jobId, parentId: parent.jobId, recipe: part } }
const holes = holesOf(part)
const holeId = jobId + '/holeDiameter'
const flatnessId = jobId + '/flatness.front'
const common = {
  unit: 'mm', reference: false, designation: null, lowerLimit: null, upperLimit: null,
  review: '待工程复核', toleranceSource: null, readback: null,
}
const sheet: InspectionSheet = {
  drawingId: jobId, versionId: jobId, part: 'flange', ruleVersion: 'flange-section/1',
  characteristics: [{
    ...common, id: holeId, featureId: 'holes', dimensionId: 'hole-dimension', views: ['端视图'],
    name: '通孔直径', statement: '通孔直径 18 mm', nominal: 18,
    source: { path: 'flange.recipe.holeDiameter', original: null, status: '待核对原始要求' },
    positions: holes.map(({ id, label }) => ({ id: holeId + '/' + id, instanceId: id, holeId: id, label })),
  }, {
    ...common, id: flatnessId, featureId: 'body', dimensionId: 'flatness-dimension', views: ['A-A 全剖'],
    name: '基体正面平面度', statement: '基体正面平面度 0.02 mm', nominal: 0.02,
    source: { path: 'flange.recipe.flatness.tolerance', original: null, status: '待核对原始要求' },
    positions: [{ id: flatnessId + '/group', instanceId: null, label: '基体正面平面度' }],
  }],
}

async function open(compare = false) {
  cadDrawing.mockResolvedValue({ drawingId: jobId, rating: null })
  const versions = compare ? [parent, current] : [current]
  render(<FlangeWorkspace api={{ cadDrawing }} sessionId="demo" initial={current} versions={versions} />)
  click('查看图纸')
  fireEvent.click(await screen.findByRole('button', { name: '通孔 2' }))
  if (compare) click('对比原版')
  cadDrawing.mockResolvedValueOnce(sheet)
  fireEvent.click(screen.getByRole('tab', { name: '检验特性' }))
  await screen.findByText('通孔直径 18 mm')
}

it('平面度收起孔反馈，窄窗收起详情后重新选孔可直接反馈', async () => {
  await open()
  click('下一项')
  expect(screen.getByText('法兰基体')).toBeDefined()
  expect(screen.queryByText('反馈此孔')).toBeNull()
  expect(screen.queryByText('框选反馈')).toBeNull()
  expect(button('通孔 2').getAttribute('aria-pressed')).toBe('false')
  expect(button('修改平面度')).toBeDefined()
  click('收起详情')
  expect(screen.getByRole('dialog').getAttribute('data-details')).toBe('false')
  expect(screen.queryByText('有问题')).toBeNull()
  expect(screen.queryByText('反馈')).toBeNull()
  expect(button('符合要求')).toBeDefined()
  click('通孔 3')
  expect(screen.getByRole('dialog').getAttribute('data-details')).toBe('true')
  expect(screen.getByRole('combobox', { name: '测点' }).textContent).toContain('通孔 3')
  expect(button('反馈此孔')).toBeDefined()
  expect(button('框选反馈')).toBeDefined()
  expect(button('反馈')).toBeDefined()
  click('有问题')
  await screen.findByText('第 1 版 · 通孔 3')
})

it('对比时平面度取消两版孔和映射行的选中标记，点击同一行恢复新版孔反馈', async () => {
  await open(true)
  const mapping = '原通孔 2 → 通孔 2'
  click('下一项')
  for (const label of ['原版通孔 2', '通孔 2', mapping]) {
    expect(button(label).getAttribute('aria-pressed')).toBe('false')
  }
  expect(button('原版反馈')).toBeDefined()
  click(mapping)
  expect(button('通孔 2').getAttribute('aria-pressed')).toBe('true')
  click('反馈此孔')
  await screen.findByText('第 2 版 · 通孔 2')
})

it('平面度仍可定位历史工单，恢复原孔草稿并按原孔提交', async () => {
  await open()
  click('反馈此孔')
  fireEvent.change(await screen.findByLabelText('问题说明'), { target: { value: '第二孔草稿' } })
  click('暂存并返回')
  await screen.findByRole('button', { name: '继续反馈' })
  click('下一项')
  expect(screen.queryByText('继续反馈')).toBeNull()
  const ticket = {
    id: ticketId, drawingId: jobId, featureId: holes[0]!.id, category: '孔位',
    region: { viewId: 'end-view', page: 1, x: .25, y: .1, width: .5, height: .3 },
    state: 'REVIEW', description: '第一孔偏移', createdAt: '2026-12-27T08:00:00', revision: 1,
  }
  cadDrawing.mockResolvedValueOnce({ rows: [ticket], total: 1 }).mockResolvedValueOnce({ ticket, events: [] })
  click('反馈记录')
  fireEvent.click(await screen.findByText(ticket.description))
  fireEvent.click(await screen.findByRole('button', { name: '定位通孔 1及选区' }))
  await screen.findByRole('button', { name: '反馈此孔' })
  expect(button('通孔 1').getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByLabelText('反馈选区')).toBeDefined()
  click('特征详情')
  click('下一项')
  expect(screen.queryByLabelText('反馈选区')).toBeNull()
  click('通孔 2')
  click('继续反馈')
  await screen.findByDisplayValue('第二孔草稿')
  cadDrawing.mockResolvedValueOnce({ ticket: ticketId })
  click('提交反馈')
  await screen.findByText(/已提交 · 工单号/u)
  const requestId: unknown = expect.any(String)
  expect(cadDrawing).toHaveBeenLastCalledWith({
    action: 'drawing-feedback', sessionId: 'demo', jobId, featureId: holes[1]!.id,
    description: '第二孔草稿', category: '孔位', requestId,
  })
})
