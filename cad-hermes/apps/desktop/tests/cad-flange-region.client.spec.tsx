// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { feedbackRegion } from '../src/cad-feedback-contract.ts'
import { flangeInstanceId } from '../src/cad-flange.ts'
import { FlangeWorkspace } from '../src/client/cad-flange-workspace.tsx'
import { click, first, jobId, recipe, ticketId, workspaceApi } from './cad-flange-workspace.fixture.ts'

const second = {
  ...first, jobId: 'c8252fc0-8145-4977-966e-f4f599ccfc0e',
  flange: { drawingId: jobId, parentId: jobId, recipe: { ...recipe, holeCount: 8 } },
}
const cadDrawing = workspaceApi()
const api = {
  cadDrawing: async (request: unknown) => {
    if (request && typeof request === 'object' && 'action' in request && request.action === 'rating-read' && 'jobId' in request) {
      return { drawingId: request.jobId, rating: null }
    }
    return cadDrawing(request)
  },
}
const props = { api, sessionId: 'demo', versions: [first, second] }
const region = feedbackRegion.parse({ viewId: 'end-view', page: 1, x: .25, y: 0, width: .75, height: .5 })

async function workspace() {
  const view = render(<FlangeWorkspace {...props} initial={first} />)
  click('查看图纸')
  await screen.findByRole('button', { name: '框选反馈' })
  return (initial: typeof first) => { view.rerender(<FlangeWorkspace {...props} initial={initial} />) }
}

function picker() {
  const layer = screen.getByRole('group', { name: '在图中拖动鼠标框选' })
  // jsdom has no layout or pointer capture implementation.
  layer.getBoundingClientRect = () => new DOMRect(100, 50, 400, 400)
  layer.setPointerCapture = vi.fn()
  return layer
}

function selectBox() {
  const layer = picker()
  fireEvent.pointerDown(layer, { pointerId: 1, button: 0, clientX: 200, clientY: 250 })
  fireEvent.pointerMove(layer, { pointerId: 1, clientX: 400, clientY: 100 })
  expect(screen.getByLabelText('反馈选区').style.width).toBe('50%')
  fireEvent.pointerUp(layer, { pointerId: 1, clientX: 510, clientY: 10 })
}

it('keeps the normalized box through zoom, reverse drag, undo, interrupted redraw and cancellation', async () => {
  await workspace()
  click('通孔 2')
  click('框选反馈')
  const layer = picker()
  expect(screen.getByText(/第 1 版 · 第 1 页 · 通孔 2/u)).toBeDefined()
  expect(screen.getByRole('button', { name: '通孔 1' }).hasAttribute('disabled')).toBe(true)
  fireEvent.pointerDown(layer, { button: 0, clientX: 101, clientY: 55 })
  fireEvent.pointerUp(layer, { clientX: 101, clientY: 55 })
  expect(screen.getByText('确认选区').hasAttribute('disabled')).toBe(true)
  selectBox()
  click('放大')
  expect(screen.getByLabelText('反馈选区').style.cssText).toBe('left: 25%; top: 0%; width: 75%; height: 50%;')
  fireEvent.pointerDown(layer, { button: 0, clientX: 400, clientY: 150 })
  fireEvent.pointerUp(layer, { clientX: 100, clientY: 450 })
  expect(screen.getByLabelText('反馈选区').style.left).toBe('0%')
  click('撤销圈选')
  fireEvent.pointerDown(layer, { button: 0, clientX: 300, clientY: 100 })
  fireEvent.pointerMove(layer, { clientX: 450, clientY: 150 })
  fireEvent.pointerCancel(layer)
  expect(screen.getByLabelText('反馈选区').style.left).toBe('25%')
  click('撤销圈选')
  expect(screen.queryByLabelText('反馈选区')).toBeNull()
  click('取消框选')
  click('通孔 1')
  expect(screen.getByText('通孔 1 / 4')).toBeDefined()
  expect(cadDrawing).not.toHaveBeenCalled()
})

it('restores only the original hole draft and retries the confirmed report with its request ID', async () => {
  const show = await workspace()
  click('通孔 2')
  click('框选反馈')
  selectBox()
  click('确认选区')
  fireEvent.change(await screen.findByLabelText('问题说明'), { target: { value: ' 第二孔偏移 ' } })
  fireEvent.change(screen.getByLabelText(/期望值/u), { target: { value: ' Ø18 mm ' } })
  click('暂存并返回')
  await screen.findByRole('button', { name: '继续反馈' })
  show(second)
  expect(screen.getByText('通孔 3 / 8')).toBeDefined()
  expect(screen.queryByLabelText('反馈选区')).toBeNull()
  expect(screen.getByText('反馈此孔')).toBeDefined()
  show(first)
  click('继续反馈')
  expect(await screen.findByDisplayValue('第二孔偏移')).toBeDefined()
  click('重新框选')
  await screen.findByRole('group', { name: '在图中拖动鼠标框选' })
  click('取消框选')
  await screen.findByLabelText('问题说明')
  cadDrawing.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ ticket: ticketId })
  click('提交反馈')
  await screen.findByText(/待发送/u)
  click('重试')
  await screen.findByText(/已提交/u)
  expect(cadDrawing).toHaveBeenCalledTimes(2)
  const requestId: unknown = expect.any(String)
  expect(cadDrawing.mock.calls[0]?.[0]).toEqual({
    action: 'drawing-feedback', sessionId: 'demo', jobId, featureId: flangeInstanceId(1, 4),
    requestId, category: '孔位', description: '第二孔偏移', region, expected: 'Ø18 mm',
  })
  expect(cadDrawing.mock.calls[1]).toEqual(cadDrawing.mock.calls[0])
})

it('restores a saved or failed draft after remount, clearing it on receipt', async () => {
  const open = async () => {
    const original = { ...first, draftOwner: 'activation-a' }
    const view = render(<FlangeWorkspace {...props} initial={original} versions={[original]} />)
    click('查看图纸')
    await screen.findByRole('button', { name: '框选反馈' })
    return view
  }
  const before = await open()
  click('框选反馈')
  selectBox()
  click('确认选区')
  fireEvent.change(await screen.findByLabelText('问题说明'), { target: { value: '孔偏移' } })
  click('暂存并返回')
  before.unmount()
  const restored = await open()
  click('继续反馈')
  expect(await screen.findByDisplayValue('孔偏移')).toBeDefined()
  cadDrawing.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ ticket: ticketId })
  click('提交反馈')
  await screen.findByText(/待发送/u)
  restored.unmount()
  const failed = await open()
  click('继续反馈')
  await screen.findByText(/待发送/u)
  click('重试')
  await screen.findByText(/已提交/u)
  expect(cadDrawing.mock.calls[1]).toEqual(cadDrawing.mock.calls[0])
  failed.unmount()
  await open()
  expect(screen.queryByText('继续反馈')).toBeNull()
  expect(screen.queryByLabelText('反馈选区')).toBeNull()
})

it('drops transient rectangles and delivers late receipts only to the originating version', async () => {
  const show = await workspace()
  click('框选反馈')
  selectBox()
  show(second)
  expect(screen.queryByText('确认选区')).toBeNull()
  expect(screen.queryByLabelText('反馈选区')).toBeNull()
  click('反馈此孔')
  fireEvent.change(await screen.findByLabelText('问题说明'), { target: { value: '新版问题' } })
  fireEvent.change(screen.getByLabelText(/期望值/u), { target: { value: '  ' } })
  let resolve!: (value: unknown) => void
  cadDrawing.mockReturnValueOnce(new Promise((accept) => { resolve = accept }))
  click('提交反馈')
  expect(cadDrawing.mock.calls[0]?.[0]).not.toHaveProperty('region')
  expect(cadDrawing.mock.calls[0]?.[0]).not.toHaveProperty('expected')
  show(first)
  await waitFor(() => { expect(screen.queryByLabelText('问题说明')).toBeNull() })
  click('反馈此孔')
  fireEvent.change(await screen.findByLabelText('问题说明'), { target: { value: '原版问题' } })
  await act(async () => { resolve({ ticket: ticketId }) })
  expect(screen.queryByText(/已提交/u)).toBeNull()
  expect(screen.getByDisplayValue('原版问题')).toBeDefined()
  show(second)
  await screen.findByRole('button', { name: '查看工单号' })
})

it('tracks the same hole on both views and returns to the original reported version with its own marker', async () => {
  const ticket = {
    id: ticketId, drawingId: jobId, featureId: flangeInstanceId(1, 4), category: '孔位', region,
    description: '首版第 2 孔偏移', revision: 1, state: 'NEW', createdAt: '2026-12-27T10:30:00',
  }
  cadDrawing.mockResolvedValueOnce({ rows: [ticket], total: 1 }).mockResolvedValueOnce({ ticket, events: [] })
  const show = await workspace()
  show(second)
  fireEvent.click(await screen.findByRole('button', { name: '原版通孔 2' }))
  expect(screen.getByRole('button', { name: '通孔 3' }).getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByText('间隔 90° → 45°')).toBeDefined()
  click('原版反馈')
  fireEvent.click(await screen.findByText(ticket.description))
  fireEvent.click(await screen.findByText('定位通孔 2及选区'))
  expect((await screen.findByLabelText('反馈选区')).style.left).toBe('25%')
  expect(screen.getByText('通孔 2 / 4')).toBeDefined()
  expect(screen.queryByText('退出对比')).toBeNull()
  for (const [request] of cadDrawing.mock.calls) expect(request).toMatchObject({ jobId })
})

it('locates the recorded region without including it in a new report', async () => {
  const ticket = {
    id: ticketId, drawingId: jobId, featureId: flangeInstanceId(1, 4), category: '孔位', region,
    description: '历史问题', revision: 1, state: 'NEW', createdAt: '2026-12-27T10:30:00',
  }
  cadDrawing.mockResolvedValueOnce({ rows: [ticket], total: 1 }).mockResolvedValueOnce({ ticket, events: [] })
  await workspace()
  click('放大')
  click('反馈记录')
  fireEvent.click(await screen.findByText('历史问题'))
  fireEvent.click(await screen.findByText('定位通孔 2及选区'))
  expect((await screen.findByLabelText('反馈选区')).style.left).toBe('25%')
  expect(screen.getByText('通孔 2 / 4')).toBeDefined()
  fireEvent.click(await screen.findByRole('button', { name: '反馈此孔' }))
  await screen.findByLabelText('问题说明')
  expect(screen.queryByText('移除选区')).toBeNull()
  expect(screen.queryByLabelText('反馈选区')).toBeNull()
})
