// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import { projectionId, type PrecisionReview } from '../src/cad-precision-contract.ts'
import { CadPrecisionReview } from '../src/client/cad-precision-review.tsx'
import { choose, fill } from './cad-flange-group-controls.fixture.ts'
import { button, click } from './cad-flange-workspace.fixture.ts'
import { cadDrawing, first, jobId, preview, review, sessionId } from './cad-precision-sheet-preview.fixture.ts'

type Match = NonNullable<PrecisionReview['viewMatches']>[number]
const side: Match['projections'][number] = {
  insertPath: ['A0'], viewName: '侧视图', edgeHandles: ['91', '92'], axis: 'x',
}
const source: Match = { insertPath: ['98'], circleHandle: '96', diameter: 8, viewName: '端视图', projections: [side] }
const other = { ...source, circleHandle: '97', diameter: 10 }
const saved: PrecisionReview = {
  ...review, viewMatches: [other, source],
  viewDecisions: [other, source].map(match => ({ id: projectionId(match, side), status: 'same' })),
  inspectionItems: review.inspectionItems?.slice(0, 1),
  inspectionEvidence: { links: [], paired: false, incomplete: false },
  titleEvidence: { dwg: [
    { field: 'number', value: 'FV', handle: '1' }, { field: 'revision', value: '02', handle: '2' },
  ], pdf: [] },
}
const sheet = { ...preview, targets: [first] }
const editor = '外图检验特性'
const show = '预览气泡图'
const request = { action: 'precision-sheet-preview', jobId, sessionId, revision: saved.revision }

async function open(drawing: PrecisionReview, label = show) {
  cadDrawing.mockResolvedValueOnce([drawing])
  render(<CadPrecisionReview sessionId={sessionId} />)
  return screen.findByRole('button', { name: label })
}

function hintFor(trigger: HTMLElement) {
  const id = trigger.getAttribute('aria-describedby')
  return id && document.getElementById(id)?.textContent
}

it('从折叠的原图审阅直接预览并定位首个已保存的源圆，失败可重试', async () => {
  const trigger = await open(saved)
  expect(button(editor).getAttribute('aria-expanded')).toBe('false')
  expect(trigger).toHaveProperty('disabled', false)
  expect(cadDrawing).toHaveBeenCalledOnce()
  cadDrawing.mockRejectedValueOnce(new Error('private path')).mockResolvedValueOnce(sheet)
  click(show)
  expect((await screen.findByRole('alert')).textContent).toContain('气泡预览失败')
  expect(cadDrawing).toHaveBeenLastCalledWith(request)
  expect(button(editor).getAttribute('aria-expanded')).toBe('true')
  expect(button('收起气泡图').getAttribute('aria-expanded')).toBe('true')
  click('重试')
  expect(await screen.findByText('气泡 7 · 定位孔 · 98/96')).toBeTruthy()
  expect(screen.getByRole('combobox', { name: '选择源圆' }).textContent).toContain('98/96')
  click(editor)
  expect(button(show).getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByRole('img', { name: '检验气泡图' })).toBeNull()
})

it('DXF 只有尺寸记录时解释缺少的视图，禁用预览且不展示空表单', async () => {
  const rows = [{ id: 'D', handle: 'D', view: '端视图', unit: 'mm', status: '冲突', options: [] }]
  const trigger = await open({ ...saved, name: '阀盖.dxf', rows, viewMatches: [], inspectionItems: [] })
  expect(trigger).toHaveProperty('disabled', true)
  expect(hintFor(trigger)).toContain('源圆和对应投影')
  expect(screen.queryByRole('button', { name: editor })).toBeNull()
  click(show)
  expect(cadDrawing).toHaveBeenCalledOnce()
})

it('已核对的圆在保存成功回执后才能预览，失败时保留已填内容', async () => {
  const trigger = await open({ ...saved, inspectionItems: [], viewMatches: [source], revision: 3 })
  expect(hintFor(trigger)).toContain('确认并加入检验表')
  click(editor)
  fireEvent.change(screen.getByLabelText('特性名称'), { target: { value: '定位孔' } })
  fill('下偏差', '-0.1')
  fill('上偏差', '0')
  fireEvent.change(screen.getByLabelText('公差依据'), { target: { value: '图纸' } })
  cadDrawing.mockRejectedValueOnce(new Error('private path'))
  click('确认并加入检验表')
  expect((await screen.findByRole('alert')).textContent).toContain('已保留输入')
  expect(trigger).toHaveProperty('disabled', true)
  const pending = Promise.withResolvers<PrecisionReview>()
  cadDrawing.mockReturnValueOnce(pending.promise)
  click('确认并加入检验表')
  expect(trigger).toHaveProperty('disabled', true)
  await act(async () => { pending.resolve(saved); await pending.promise })
  expect(trigger).toHaveProperty('disabled', false)
  expect(hintFor(trigger)).toBeNull()
  expect(cadDrawing).toHaveBeenCalledTimes(3)
})

it('有未保存输入时仍可预览已保存的行，切回源圆保留草稿并阻止导出', async () => {
  await open(saved)
  click(editor)
  fireEvent.change(screen.getByLabelText('特性名称'), { target: { value: '孔位草稿' } })
  click(editor)
  expect(hintFor(button(show))).toContain('仅预览已保存')
  cadDrawing.mockResolvedValueOnce(sheet)
  click(show)
  await screen.findByRole('img', { name: '检验气泡图' })
  expect(cadDrawing).toHaveBeenLastCalledWith(request)
  expect(button('导出 Excel 检验表')).toHaveProperty('disabled', true)
  click('收起气泡图')
  await choose('选择源圆', 'Ø10 · 端视图 · 98/97')
  expect(screen.getByLabelText('特性名称')).toHaveProperty('value', '孔位草稿')
})

it.each([
  { reason: '请先核对该圆的全部投影和详图', update: { viewDecisions: saved.viewDecisions?.slice(0, 1) } },
  { reason: '找不到源圆，请重新读图', update: { viewMatches: [other] } },
])('刷新后已保存的源圆失效时关闭预览并解释原因 · $reason', async ({ reason, update }) => {
  await open(saved)
  cadDrawing.mockResolvedValueOnce(sheet)
  click(show)
  await screen.findByRole('img', { name: '检验气泡图' })
  cadDrawing.mockResolvedValueOnce([{ ...saved, ...update, revision: 5 }])
  click('刷新')
  const disabled = await screen.findByRole('button', { name: show })
  expect(disabled).toHaveProperty('disabled', true)
  expect(hintFor(disabled)).toContain('98/96')
  expect(hintFor(disabled)).toContain(reason)
  expect(screen.queryByRole('img', { name: '检验气泡图' })).toBeNull()
  expect(button('导出气泡图与检验表')).toHaveProperty('disabled', true)
  expect(button('导出 Excel 检验表')).toHaveProperty('disabled', true)
  cadDrawing.mockResolvedValueOnce([{ ...saved, revision: 6 }])
  click('刷新')
  await waitFor(() => { expect(button(show)).toHaveProperty('disabled', false) })
  expect(cadDrawing).toHaveBeenCalledTimes(4)
})

it('英文环境在核对投影前显示对应源圆及下一步', async () => {
  document.documentElement.lang = 'en'
  const trigger = await open({ ...saved, inspectionItems: [], viewDecisions: [] }, 'Preview balloons')
  expect(trigger).toHaveProperty('disabled', true)
  expect(hintFor(trigger)).toContain('98/97')
  expect(hintFor(trigger)).toContain('Review all projections and details')
})
