// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { FlangeWorkspace } from '../src/client/cad-flange-workspace.tsx'
import { button, click, first, jobId, ticketId as ticket, workspaceApi } from './cad-flange-workspace.fixture.ts'

const nextId = '3f77c970-d33f-4a9b-b458-7e7212c39f3e'
const second = { ...first, jobId: nextId, flange: { ...first.flange, parentId: jobId } }
const cadDrawing = workspaceApi()
const props = { api: { cadDrawing }, sessionId: 'demo', versions: [first, second] }
const read = { action: 'rating-read', sessionId: 'demo', jobId }
const pass = { drawingId: jobId, rating: 'PASS' }
const issue = { drawingId: jobId, rating: 'ISSUE' }

async function workspace() {
  const view = render(<FlangeWorkspace {...props} initial={first} />)
  expect(cadDrawing).not.toHaveBeenCalled()
  click('查看图纸')
  await screen.findByRole('button', { name: '符合要求' })
  expect(cadDrawing).toHaveBeenCalledWith(read)
  return (initial: typeof first) => { view.rerender(<FlangeWorkspace {...props} initial={initial} />) }
}
async function pressed(name: string) {
  return screen.findByRole('button', { name, pressed: true })
}

it('reuses a failed change ID and withdraws the confirmed rating without filing a report', async () => {
  cadDrawing.mockResolvedValueOnce({ drawingId: jobId, rating: null }).mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(pass).mockResolvedValueOnce({ drawingId: jobId, rating: null })
  await workspace()
  await waitFor(() => { expect(button('符合要求').hasAttribute('disabled')).toBe(false) })
  click('符合要求')
  fireEvent.click(await screen.findByText('重试评价'))
  await pressed('符合要求')
  const requestId: unknown = expect.any(String)
  expect(cadDrawing.mock.calls[1]?.[0]).toEqual({
    ...read, action: 'rating-change', rating: 'PASS', requestId,
  })
  expect(cadDrawing.mock.calls[2]).toEqual(cadDrawing.mock.calls[1])
  click('撤回评价')
  await waitFor(() => { expect(screen.queryByText('撤回评价')).toBeNull() })
  expect(cadDrawing.mock.calls[3]?.[0]).toEqual({
    ...read, action: 'rating-change', rating: 'WITHDRAW', requestId,
  })
  expect(cadDrawing).toHaveBeenCalledTimes(4)
})

it.each(['反馈', '反馈此孔'])('preserves PASS after cancelling an empty issue and opening %s', async (entry) => {
  cadDrawing.mockResolvedValueOnce(pass).mockResolvedValueOnce({ ticket })
  await workspace()
  await pressed('符合要求')
  click('有问题')
  await screen.findByLabelText('问题说明')
  click('取消')
  await pressed('符合要求')
  expect(cadDrawing).toHaveBeenCalledTimes(1)
  click(entry)
  fireEvent.change(await screen.findByLabelText('问题说明'), { target: { value: '调整标注' } })
  expect(screen.queryByText(/将本版评价/u)).toBeNull()
  click('提交反馈')
  await screen.findByText(/已提交/u)
  expect(cadDrawing.mock.calls[1]?.[0]).toMatchObject({ action: 'drawing-feedback', jobId })
  expect(cadDrawing.mock.calls[1]?.[0]).not.toHaveProperty('rating')
  expect(cadDrawing).toHaveBeenCalledTimes(2)
  click('完成')
  await pressed('符合要求')
})

it('sends ISSUE with the confirmed region and refreshes only after a successful retry', async () => {
  cadDrawing.mockResolvedValueOnce(pass).mockResolvedValueOnce({ error: '网络中断' })
    .mockResolvedValueOnce({ ticket }).mockResolvedValueOnce(issue)
  await workspace()
  await pressed('符合要求')
  click('有问题')
  fireEvent.change(await screen.findByLabelText('问题说明'), { target: { value: '孔位有误' } })
  click('框选区域')
  const layer = await screen.findByRole('group', { name: '在图中拖动鼠标框选' })
  layer.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100)
  layer.setPointerCapture = vi.fn()
  fireEvent.pointerDown(layer, { button: 0, clientX: 50, clientY: 50 })
  fireEvent.pointerUp(layer, { clientX: 100, clientY: 100 })
  click('确认选区')
  await screen.findByText(/将本版评价/u)
  click('提交反馈')
  await screen.findByText(/待发送/u)
  expect(cadDrawing).toHaveBeenCalledTimes(2)
  expect(cadDrawing.mock.calls[1]?.[0]).toMatchObject({
    action: 'drawing-feedback', jobId, rating: 'ISSUE', description: '孔位有误',
    region: { viewId: 'end-view', page: 1, x: .5, y: .5, width: .5, height: .5 },
  })
  click('重试')
  await screen.findByText(/已提交/u)
  expect(cadDrawing.mock.calls[2]).toEqual(cadDrawing.mock.calls[1])
  expect(cadDrawing.mock.calls[3]?.[0]).toEqual(read)
  click('完成')
  await pressed('有问题')
})

it('ignores stale revision reads and keeps downloads usable during a failed rating request', async () => {
  let finish!: (value: unknown) => void
  cadDrawing.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    .mockResolvedValueOnce(undefined).mockResolvedValueOnce({ drawingId: nextId, rating: 'ISSUE' })
    .mockResolvedValueOnce(pass).mockResolvedValueOnce({ drawingId: nextId, rating: 'PASS' })
  const show = await workspace()
  click('下载 DWG')
  expect(cadDrawing).toHaveBeenCalledWith({ ...read, action: 'local-download', format: 'dwg' })
  show(second)
  await pressed('有问题')
  show(first)
  await pressed('符合要求')
  await act(async () => { finish(issue) })
  await pressed('符合要求')
  click('撤回评价')
  await screen.findByText(/评价回执不匹配/u)
  await pressed('符合要求')
  expect(button('下载 DWG').hasAttribute('disabled')).toBe(false)
})

it('keeps a late issue refresh on the submitted revision after the preview advances', async () => {
  let finish!: (value: unknown) => void
  cadDrawing.mockResolvedValueOnce(pass).mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    .mockResolvedValueOnce({ drawingId: nextId, rating: 'PASS' }).mockResolvedValueOnce(issue)
  const show = await workspace()
  await pressed('符合要求')
  click('有问题')
  fireEvent.change(await screen.findByLabelText('问题说明'), { target: { value: '第一版问题' } })
  click('提交反馈')
  show(second)
  await pressed('符合要求')
  await act(async () => { finish({ ticket }) })
  expect(cadDrawing.mock.calls[3]?.[0]).toEqual(read)
  expect(screen.queryByText(/已提交/u)).toBeNull()
  expect(button('有问题').getAttribute('aria-pressed')).toBe('false')
  await pressed('符合要求')
})

it('keeps the confirmed ISSUE visible during a failed refresh and permits local downloads', async () => {
  cadDrawing.mockResolvedValueOnce(pass).mockResolvedValueOnce({ ticket }).mockResolvedValueOnce({ error: '连接中断' })
  await workspace()
  await pressed('符合要求')
  click('有问题')
  fireEvent.change(await screen.findByLabelText('问题说明'), { target: { value: '孔数不符' } })
  click('提交反馈')
  await screen.findByText(/已提交/u)
  click('完成')
  await pressed('有问题')
  expect(screen.getByRole('alert').textContent).toBe('连接中断')
  click('下载 DWG')
  await waitFor(() => { expect(cadDrawing).toHaveBeenCalledWith({ ...read, action: 'local-download', format: 'dwg' }) })
})
