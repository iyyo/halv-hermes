// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { projectionId, type PrecisionReview } from '../src/cad-precision-contract.ts'
import { CadPrecisionReview } from '../src/client/cad-precision-review.tsx'
import type { RestoreReviewApi } from '../src/client/cad-restore-review-types.ts'
import { choose, fill } from './cad-flange-group-controls.fixture.ts'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const sessionId = 'inspection'
const jobId = 'a'.repeat(64)
type Match = NonNullable<PrecisionReview['viewMatches']>[number]
const side: Match['projections'][number] = {
  insertPath: ['A0'], viewName: '侧视图', edgeHandles: ['91', '92'], axis: 'x',
}
const circle: Match = {
  insertPath: ['98'], circleHandle: '96', diameter: 8, viewName: '端视图', projections: [side],
}
const second = { ...circle, circleHandle: '97', diameter: 10 }
const review: PrecisionReview = {
  jobId, name: '法兰.dwg', revision: 1, units: 'mm', decisions: [], rows: [],
  inspectionEvidence: { links: [], paired: false, incomplete: false },
  titleEvidence: { dwg: [
    { field: 'number', value: 'FV', handle: '1' }, { field: 'revision', value: '02', handle: '2' },
  ], pdf: [] },
  viewMatches: [circle, second],
  viewDecisions: [circle, second].map(match => ({ id: projectionId(match, side), status: 'same' })),
}
const item = { id: '98/96', name: '定位孔', lower: -0.1, upper: 0, basis: '图纸 A' }
const saved = { ...review, revision: 2, inspectionItems: [item] }
const section = '外图检验特性'
const add = '确认并加入检验表'
const update = '更新检验特性'
const remove = '移出检验表'
const exportSheet = '导出气泡图与检验表'
const exportExcel = '导出 Excel 检验表'
const subscribe = vi.fn<NonNullable<RestoreReviewApi['cadDrawingSubscribe']>>()

async function open(...reviews: PrecisionReview[]) {
  subscribe.mockReset().mockReturnValue(vi.fn())
  vi.stubGlobal('dshDesktop', { cadDrawing, cadDrawingSubscribe: subscribe })
  cadDrawing.mockResolvedValueOnce(reviews)
  const view = render(<CadPrecisionReview sessionId={sessionId} />)
  await screen.findByRole('button', { name: section })
  click(section)
  return view
}

function input(name: string, value: string) {
  fireEvent.change(screen.getByLabelText(name), { target: { value } })
}

it('旧记录提示重新读图，刷新后按源圆显示阻断原因', async () => {
  await open({ ...review, inspectionEvidence: undefined })
  expect(screen.getByText(/读图依据不完整，请重新读图/u)).toBeTruthy()
  expect(button(add)).toHaveProperty('disabled', true)
  cadDrawing.mockResolvedValueOnce([{ ...review, revision: 2, viewDecisions: [] }])
  click('刷新')
  expect(await screen.findByText(/请先核对该圆的全部投影和详图/u)).toBeTruthy()
  expect(button(add)).toHaveProperty('disabled', true)
})

it('偏差填齐后校验极限尺寸，错误回执保留草稿，重试后可移除', async () => {
  await open(review)
  input('特性名称', ' 定位孔 ')
  fill('下偏差', '-8')
  expect(screen.queryByRole('alert')).toBeNull()
  input('公差依据', item.basis)
  fill('上偏差', '0')
  for (const lower of ['-8', '0', '1', '-1000001']) {
    fill('下偏差', lower)
    expect(screen.getByRole('alert').textContent).toContain('下偏差')
    expect(button(add)).toHaveProperty('disabled', true)
  }
  fill('下偏差', '-0.1')
  cadDrawing.mockResolvedValueOnce({ ...saved, inspectionItems: [{ ...item, lower: -0.2 }] })
  click(add)
  expect((await screen.findByRole('alert')).textContent).toContain('已保留输入')
  expect(screen.getByLabelText('下偏差')).toHaveProperty('value', '-0.1')
  cadDrawing.mockResolvedValueOnce(saved)
  click(add)
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'precision-item-save', sessionId, jobId, revision: 1, id: item.id, item })
  expect(await screen.findByText('1 · 定位孔 · 98/96')).toBeTruthy()
  expect(screen.getByText('下偏差 -0.1 · 上偏差 0 mm')).toBeTruthy()
  expect(button(update)).toHaveProperty('disabled', true)
  expect(screen.queryByRole('button', { name: add })).toBeNull()
  expect(screen.queryByRole('button', { name: '放弃修改' })).toBeNull()
  cadDrawing.mockResolvedValueOnce({ ...review, revision: 3 })
  click(remove)
  expect(cadDrawing).toHaveBeenLastCalledWith({
    action: 'precision-item-save', sessionId, jobId, revision: 2, id: item.id, item: null,
  })
  expect(await screen.findByText('已保存检验特性 · 0')).toBeTruthy()
  expect(button(add)).toHaveProperty('disabled', true)
  expect(button(exportSheet)).toHaveProperty('disabled', true)
  expect(button(exportExcel)).toHaveProperty('disabled', true)
})

it('已保存特性仅在实际修改后可更新，清单按源圆显示永久号、直径及带符号偏差', async () => {
  const other = { ...item, id: '98/97', name: '导向孔', lower: 0.1, upper: 0.2 }
  const sheet = { ...saved, inspectionItems: [other, item], inspectionNumbers: { '98/96': 7, '98/97': 3 } }
  await open(sheet)
  const first = screen.getByText('3 · 导向孔 · 98/97').parentElement
  expect(first?.textContent).toContain('Ø10 mm')
  expect(first?.textContent).toContain('下偏差 +0.1 · 上偏差 +0.2 mm')
  expect(screen.getByText('7 · 定位孔 · 98/96').parentElement?.textContent).toContain('Ø8 mm')
  expect(button(update)).toHaveProperty('disabled', true)
  fill('上偏差', '0.3')
  expect(button(update)).toHaveProperty('disabled', false)
  fill('上偏差', '0')
  expect(button(update)).toHaveProperty('disabled', true)
  expect(button(exportSheet)).toHaveProperty('disabled', false)
  const changed = { ...item, name: '销孔' }
  input('特性名称', changed.name)
  cadDrawing.mockResolvedValueOnce({ ...sheet, revision: 3, inspectionItems: [other, changed] })
  click(update)
  expect(cadDrawing).toHaveBeenLastCalledWith({
    action: 'precision-item-save', sessionId, jobId, revision: 2, id: item.id, item: changed,
  })
  expect(await screen.findByText('7 · 销孔 · 98/96')).toBeTruthy()
  expect(button(update)).toHaveProperty('disabled', true)
})

it('草稿按图纸与圆隔离，同图其他圆有修改也禁用导出，放弃后回显已保存值', async () => {
  const other = { ...saved, jobId: 'b'.repeat(64), name: '阀盖.dwg' }
  await open(saved, other)
  input('特性名称', '待核孔')
  cadDrawing.mockResolvedValueOnce([other, saved])
  click('刷新')
  await waitFor(() => { expect(button('刷新')).toHaveProperty('disabled', false) })
  expect(screen.getByLabelText('特性名称')).toHaveProperty('value', '待核孔')
  await choose('选择源圆', 'Ø10 · 端视图 · 98/97')
  expect(screen.getByLabelText('特性名称')).toHaveProperty('value', '')
  expect(button(exportSheet)).toHaveProperty('disabled', true)
  expect(button(exportExcel)).toHaveProperty('disabled', true)
  await choose('选择图纸', other.name)
  click(section)
  expect(screen.getByLabelText('特性名称')).toHaveProperty('value', item.name)
  expect(button(exportSheet)).toHaveProperty('disabled', false)
  await choose('选择图纸', saved.name)
  click(section)
  expect(screen.getByLabelText('特性名称')).toHaveProperty('value', '待核孔')
  click('放弃修改')
  expect(screen.getByLabelText('特性名称')).toHaveProperty('value', item.name)
  expect(button(exportSheet)).toHaveProperty('disabled', false)
})

it('未保存尺寸阻止加入和导出，移出特性保留尺寸输入', async () => {
  const rows = [{ id: 'D', handle: 'D', view: '端视图', unit: 'mm', status: '冲突', options: [] }]
  await open({ ...saved, rows })
  await choose('确认依据 D', '手动更正')
  fill('更正值 (mm)', '8.5')
  expect(screen.getByText(/先保存确认再加入/u)).toBeTruthy()
  expect(button(update)).toHaveProperty('disabled', true)
  expect(button(exportSheet)).toHaveProperty('disabled', true)
  expect(button(exportExcel)).toHaveProperty('disabled', true)
  cadDrawing.mockResolvedValueOnce({ ...review, rows, revision: 3 })
  click(remove)
  await screen.findByText('已保存检验特性 · 0')
  expect(screen.getByLabelText('更正值 (mm)')).toHaveProperty('value', '8.5')
})

it.each([
  { label: exportSheet, success: '已导出气泡图与检验表', options: {} },
  { label: exportExcel, success: '已导出 Excel 检验表', options: { format: 'xlsx' } },
])('$label 互斥，取消不报错，旧刷新结果无法覆盖新版本', async ({ label, success, options }) => {
  await open(saved)
  const pending = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(pending.promise)
  click(label)
  expect(button(exportSheet)).toHaveProperty('disabled', true)
  expect(button(exportExcel)).toHaveProperty('disabled', true)
  expect(button('刷新')).toHaveProperty('disabled', true)
  expect(button(remove)).toHaveProperty('disabled', true)
  expect(screen.getByRole('combobox', { name: '选择源圆' })).toHaveProperty('disabled', true)
  pending.resolve({ saved: false })
  await waitFor(() => { expect(button(exportSheet)).toHaveProperty('disabled', false) })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByText(success)).toBeNull()
  cadDrawing.mockResolvedValueOnce([review])
  act(() => { subscribe.mock.calls.at(-1)?.[0]({ sessionId, type: 'precision-updated' }) })
  await waitFor(() => { expect(button(exportSheet)).toHaveProperty('disabled', false) })
  cadDrawing.mockResolvedValueOnce({ saved: true })
  click(label)
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'precision-sheet-export', sessionId, jobId, revision: 2, ...options })
  expect(await screen.findByText(success)).toBeTruthy()
  cadDrawing.mockResolvedValueOnce([{ ...saved, revision: 3 }])
  click('刷新')
  await waitFor(() => { expect(screen.queryByText(success)).toBeNull() })
  cadDrawing.mockRejectedValueOnce(new Error('private path'))
  click(label)
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('导出失败')
  expect(alert.textContent).not.toContain('private path')
  expect(screen.queryByText(success)).toBeNull()
})
