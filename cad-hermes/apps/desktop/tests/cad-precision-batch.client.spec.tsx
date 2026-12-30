// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { projectionId, type PrecisionReview } from '../src/cad-precision-contract.ts'
import { CadPrecisionReview } from '../src/client/cad-precision-review.tsx'
import { choose, fill } from './cad-flange-group-controls.fixture.ts'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const sessionId = 'inspection-batch'
const jobId = 'a'.repeat(64)
type Match = NonNullable<PrecisionReview['viewMatches']>[number]
const side: Match['projections'][number] = {
  insertPath: ['20'], viewName: '侧视图', edgeHandles: ['91', '92'], axis: 'x',
}
function circle(circleHandle: string, insertPath = ['10'], diameter = 8): Match {
  return { circleHandle, insertPath, diameter, viewName: '端视图', projections: [side] }
}

const reviewed = [
  circle('AA'), circle('AB'), circle('AC'), circle('AD', ['10', '11']),
  circle('AE', ['10'], 8.000000000000002), // 显示为 Ø8，原始直径不同
]
const review: PrecisionReview = {
  jobId, name: '法兰.dwg', revision: 1, units: 'mm', rows: [], decisions: [],
  inspectionEvidence: { links: [], paired: false, incomplete: false },
  titleEvidence: { dwg: [
    { field: 'number', value: 'FV', handle: '1' }, { field: 'revision', value: '02', handle: '2' },
  ], pdf: [] },
  viewMatches: [...reviewed, circle('AF')],
  viewDecisions: reviewed.map(match => ({ id: projectionId(match, side), status: 'same' })),
}
const item = { id: '10/AA', name: '定位孔', lower: -0.1, upper: 0, basis: '图纸 A' }
const second = { ...item, id: '10/AB' }
const third = { ...item, id: '10/AC' }
const request = { action: 'precision-item-save', sessionId, jobId, revision: 1, id: item.id, item }
const add = '确认并加入检验表'
const addTwo = '确认并加入检验表（2 项）'
const addThree = '确认并加入检验表（3 项）'

async function open(source = review) {
  vi.stubGlobal('dshDesktop', { cadDrawing })
  cadDrawing.mockResolvedValueOnce([source])
  render(<CadPrecisionReview sessionId={sessionId} />)
  await screen.findByRole('button', { name: '外图检验特性' })
  click('外图检验特性')
}

function enterItem() {
  fireEvent.change(screen.getByLabelText('特性名称'), { target: { value: item.name } })
  fireEvent.change(screen.getByLabelText('公差依据'), { target: { value: item.basis } })
  fill('下偏差', String(item.lower))
  fill('上偏差', String(item.upper))
}

function target(id: string) {
  return screen.getByRole('checkbox', { name: '同时加入 ' + id })
}

function selectCircle(id: string) {
  return choose('选择源圆', 'Ø8 · 端视图 · ' + id)
}

it('仅列出同完整路径、原始直径相同且已核对的其他孔，勾选后一次提交并逐孔显示编号', async () => {
  await open()
  expect(screen.getAllByRole('checkbox', { name: /^同时加入 /u })).toHaveLength(2)
  expect(target(second.id)).toBeInstanceOf(HTMLInputElement)
  expect(target(second.id)).toHaveProperty('type', 'checkbox')
  expect(target(second.id)).toHaveProperty('checked', false)
  expect(target(third.id)).toHaveProperty('checked', false)
  enterItem()
  expect(button(add)).toHaveProperty('disabled', false)
  fireEvent.click(target(second.id))
  expect(target(second.id)).toHaveProperty('checked', true)
  cadDrawing.mockResolvedValueOnce({
    ...review, revision: 2, inspectionItems: [item, second], inspectionNumbers: { '10/AA': 7, '10/AB': 8 },
  })
  click(addTwo)
  await screen.findByText('7 · 定位孔 · 10/AA')
  expect(button('8 · 定位孔 · 10/AB')).toBeTruthy()
  expect(cadDrawing).toHaveBeenCalledTimes(2)
  expect(cadDrawing).toHaveBeenLastCalledWith({ ...request, additionalIds: [second.id] })
  expect(screen.queryByRole('checkbox', { name: /^同时加入 /u })).toBeNull()
  await selectCircle(third.id)
  expect(screen.queryByRole('checkbox', { name: /^同时加入 /u })).toBeNull()
})

it('全选只作用于当前可选孔，单独取消后呈部分选中，放弃修改清空勾选', async () => {
  await open()
  enterItem()
  const all = screen.getByRole('checkbox', { name: '全选同径孔' })
  fireEvent.click(all)
  expect(button(addThree)).toHaveProperty('disabled', false)
  expect(target(second.id)).toHaveProperty('checked', true)
  fireEvent.click(target(third.id))
  expect(all).toHaveProperty('indeterminate', true)
  expect(button(addTwo)).toHaveProperty('disabled', false)
  click('放弃修改')
  expect(all).toHaveProperty('indeterminate', false)
  expect(target(second.id)).toHaveProperty('checked', false)
  expect(button(add)).toHaveProperty('disabled', true)
})

it('取消勾选后按单孔新增，请求省略 additionalIds', async () => {
  await open()
  enterItem()
  fireEvent.click(target(second.id))
  expect(button(addTwo)).toHaveProperty('disabled', false)
  fireEvent.click(target(second.id))
  cadDrawing.mockResolvedValueOnce({ ...review, revision: 2, inspectionItems: [item] })
  click(add)
  await screen.findByText('1 · 定位孔 · 10/AA')
  expect(cadDrawing.mock.calls.at(-1)).toStrictEqual([request])
})

it('同径孔入表后可独立更新和移除，两个请求都省略 additionalIds', async () => {
  await open({ ...review, inspectionItems: [item, second] })
  const changed = { ...second, name: '导向孔' }
  click('2 · 定位孔 · 10/AB')
  fireEvent.change(screen.getByLabelText('特性名称'), { target: { value: changed.name } })
  cadDrawing.mockResolvedValueOnce({ ...review, revision: 2, inspectionItems: [item, changed] })
  click('更新检验特性')
  await screen.findByText('2 · 导向孔 · 10/AB')
  expect(cadDrawing.mock.calls.at(-1)).toStrictEqual([{ ...request, id: second.id, item: changed }])
  cadDrawing.mockResolvedValueOnce({ ...review, revision: 3, inspectionItems: [item] })
  click('移出检验表')
  await screen.findByText('已保存检验特性 · 1')
  expect(cadDrawing.mock.calls.at(-1)).toStrictEqual([{ ...request, revision: 2, id: second.id, item: null }])
  expect(button('1 · 定位孔 · 10/AA')).toBeTruthy()
})

it('切换源圆、切回原圆和刷新到新版本均重置勾选', async () => {
  await open()
  fireEvent.click(target(second.id))
  expect(target(second.id)).toHaveProperty('checked', true)
  await selectCircle(third.id)
  expect(target(second.id)).toHaveProperty('checked', false)
  await selectCircle(item.id)
  expect(target(second.id)).toHaveProperty('checked', false)
  fireEvent.click(target(second.id))
  expect(target(second.id)).toHaveProperty('checked', true)
  cadDrawing.mockResolvedValueOnce([{ ...review, revision: 2, inspectionItems: [third] }])
  click('刷新')
  await screen.findByText('1 · 定位孔 · 10/AC')
  await waitFor(() => { expect(target(second.id)).toHaveProperty('checked', false) })
  expect(button(add)).toBeTruthy()
})

it('排除其他未保存草稿和已存项，已存或未核对的源圆不显示批量选择', async () => {
  await open({ ...review, inspectionItems: [third] })
  expect(target(second.id)).toBeTruthy()
  expect(screen.queryByRole('checkbox', { name: '同时加入 10/AC' })).toBeNull()
  await selectCircle(second.id)
  fireEvent.change(screen.getByLabelText('特性名称'), { target: { value: '待核孔' } })
  await selectCircle(item.id)
  expect(screen.queryByRole('checkbox', { name: /^同时加入 /u })).toBeNull()
  await selectCircle(second.id)
  expect(screen.getByLabelText('特性名称')).toHaveProperty('value', '待核孔')
  click('放弃修改')
  await selectCircle(item.id)
  expect(target(second.id)).toHaveProperty('checked', false)
  await selectCircle(third.id)
  expect(screen.queryByRole('checkbox', { name: /^同时加入 /u })).toBeNull()
  await selectCircle('10/AF')
  expect(screen.queryByRole('checkbox', { name: /^同时加入 /u })).toBeNull()
  expect(button(add)).toHaveProperty('disabled', true)
})

it.each([
  { reason: '缺主项', rows: [second, third] },
  { reason: '缺首个附加项', rows: [item, third] },
  { reason: '缺末项', rows: [item, second] },
  { reason: '附加项重复', rows: [item, second, second, third] },
  { reason: '附加项偏差不符', rows: [item, second, { ...third, lower: -0.2 }] },
])('回执$reason 时保留表单和全部勾选，可按原版本重试', async ({ rows }) => {
  await open()
  enterItem()
  fireEvent.click(target(second.id))
  fireEvent.click(target(third.id))
  cadDrawing.mockResolvedValueOnce({ ...review, revision: 2, inspectionItems: rows })
  click(addThree)
  expect((await screen.findByRole('alert')).textContent).toContain('已保留输入')
  expect(screen.getByText('已保存检验特性 · 0')).toBeTruthy()
  expect(screen.getByLabelText('特性名称')).toHaveProperty('value', item.name)
  expect(screen.getByLabelText('下偏差')).toHaveProperty('value', '-0.1')
  expect(target(second.id)).toHaveProperty('checked', true)
  expect(target(third.id)).toHaveProperty('checked', true)
  cadDrawing.mockResolvedValueOnce({ ...review, revision: 2, inspectionItems: [item, second, third] })
  click(addThree)
  await screen.findByText('已保存检验特性 · 3')
  expect(cadDrawing).toHaveBeenLastCalledWith({ ...request, additionalIds: [second.id, third.id] })
  expect(screen.queryByRole('alert')).toBeNull()
})

it('保存请求失败时保留所选目标和输入', async () => {
  await open()
  enterItem()
  fireEvent.click(target(second.id))
  cadDrawing.mockRejectedValueOnce(new Error('save failed'))
  click(addTwo)
  expect((await screen.findByRole('alert')).textContent).toContain('已保留输入')
  expect(target(second.id)).toHaveProperty('checked', true)
  expect(target(third.id)).toHaveProperty('checked', false)
  expect(screen.getByLabelText('公差依据')).toHaveProperty('value', item.basis)
  expect(button(addTwo)).toHaveProperty('disabled', false)
})
