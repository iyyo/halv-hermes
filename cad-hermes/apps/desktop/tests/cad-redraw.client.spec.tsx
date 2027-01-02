// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { LocalCadProgress, type LocalCadApi } from '../src/client/cad-local-progress.tsx'
import { button, click, jobId, openDrawingAttachments, ticketId, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const sessionId = 'readback'
const failed = { sessionId, jobId, type: 'local-failed', canRedraw: true, text: 'DWG 回读失败。' }
const holes = { label: '孔数', expected: 4, actual: 3, unit: '个' } as const
const request = { action: 'local-redraw', sessionId, jobId }
const retry = '重新绘制'
const details = '查看差异'
const waiting = '已提交，等待处理'
type Listener = Parameters<NonNullable<LocalCadApi['cadDrawingSubscribe']>>[0]

function mount() {
  const listeners = new Set<Listener>()
  cadDrawing.mockResolvedValue(undefined)
  vi.stubGlobal('dshDesktop', {
    cadDrawing,
    cadDrawingSubscribe(listener: Listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  } satisfies LocalCadApi)
  const { rerender } = render(<LocalCadProgress sessionId={sessionId} />)
  function publish(event: Parameters<Listener>[0]) {
    act(() => { for (const listener of listeners) listener(event) })
  }
  return { publish, rerender }
}

it('摘要显示首项，展开逐项核对单位，下载仍绑定上版', async () => {
  const { publish } = mount()
  publish({ sessionId, jobId: ticketId, type: 'local-completed', text: '上版', hasPdf: true })
  publish({ ...failed, readbackDiff: [
    holes,
    { label: '孔径', expected: 18, actual: 17.5, unit: 'mm' },
    { label: '首孔角度', expected: 0, actual: 45, unit: '°' },
    { label: '偏差', expected: -2, actual: 0, unit: 'μm' },
  ] })
  const summary = '孔数与要求不符，要求 4 个，回读 3 个。'
  expect(screen.getByRole('alert').textContent).toContain(summary)
  expect(button(details).getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByRole('list')).toBeNull()
  click(details)
  expect(button(details).getAttribute('aria-expanded')).toBe('true')
  expect(within(screen.getByRole('list')).getAllByRole('listitem').map(row => row.textContent)).toEqual([
    summary, '孔径与要求不符，要求 18 mm，回读 17.5 mm。',
    '首孔角度与要求不符，要求 0°，回读 45°。', '偏差与要求不符，要求 -2 μm，回读 0 μm。',
  ])
  click(details)
  expect(screen.queryByRole('list')).toBeNull()
  await openDrawingAttachments()
  await act(async () => { click('下载 DWG 源文件') })
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'local-download', sessionId, jobId: ticketId, format: 'dwg' })
  expect(button('预览 PDF')).toHaveProperty('disabled', false)
})

it('无数值时仅按授权重绘，同步连点和回执到达后都不能重复提交', async () => {
  const { publish } = mount()
  publish({ ...failed, canRedraw: false })
  expect(screen.queryByText(retry)).toBeNull()
  publish({ ...failed, readbackDiff: [] })
  expect(screen.queryByText(details)).toBeNull()
  expect(screen.getByRole('alert').textContent).toContain(failed.text)
  cadDrawing.mockResolvedValueOnce({ jobId })
  const submit = button(retry)
  await act(async () => {
    fireEvent.click(submit)
    fireEvent.click(submit)
  })
  expect(button(waiting)).toHaveProperty('disabled', true)
  click(waiting)
  expect(cadDrawing).toHaveBeenCalledTimes(2)
  expect(cadDrawing).toHaveBeenLastCalledWith(request)
  publish({ sessionId, jobId, type: 'local-progress', text: '旧进度' })
  expect(screen.queryByText('旧进度')).toBeNull()
  publish({ sessionId, jobId, type: 'local-progress', text: '' })
  publish({ sessionId, jobId, type: 'local-progress', text: '正在转换' })
  expect(screen.getByRole('status').textContent).toBe('正在转换')
  publish({ sessionId, jobId, type: 'local-completed', text: '重绘完成' })
  await openDrawingAttachments()
  expect(screen.getByRole('status').textContent).toBe('重绘完成')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('仅收到拒绝时保留差异，允许按原失败任务再次提交', async () => {
  const { publish } = mount()
  publish({ ...failed, readbackDiff: [holes] })
  click(details)
  cadDrawing.mockRejectedValueOnce(new Error('Traceback\nprivate'))
  await act(async () => { click(retry) })
  expect(screen.getByRole('alert').textContent).toContain('重新绘制失败，请重试。')
  expect(screen.getByRole('listitem').textContent).toContain('孔数')
  cadDrawing.mockResolvedValueOnce({ jobId: ticketId })
  await act(async () => { click(retry) })
  expect(cadDrawing.mock.calls.slice(1)).toEqual([[request], [request]])
  publish({ sessionId, jobId: ticketId, type: 'local-progress', text: '' })
  publish(failed)
  expect(screen.queryByRole('alert')).toBeNull()
  publish({ sessionId, jobId: ticketId, type: 'local-completed', text: '新图' })
  expect(screen.getByText('新图')).toBeTruthy()
})

it('同号再次失败重置折叠状态，旧请求迟到的拒绝不解锁新请求', async () => {
  const { publish } = mount()
  const old = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ jobId })
  publish({ ...failed, readbackDiff: [holes] })
  click(details)
  click(retry)
  publish({ ...failed, readbackDiff: [{ ...holes, actual: 2 }] })
  expect(button(details).getAttribute('aria-expanded')).toBe('false')
  click(retry)
  await act(async () => { old.reject(new Error('旧请求失败')) })
  expect(button(waiting)).toHaveProperty('disabled', true)
  expect(screen.getByRole('alert').textContent).toBe('孔数与要求不符，要求 4 个，回读 2 个。')
})

it('跨会话迟到的回执和失败事件不覆盖新会话', async () => {
  const { publish, rerender } = mount()
  const old = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(old.promise)
  publish(failed)
  click(retry)
  rerender(<LocalCadProgress sessionId="other" />)
  publish({ ...failed, sessionId: 'other', text: '新会话回读失败' })
  publish(failed)
  await act(async () => { old.resolve({ jobId }) })
  expect(screen.getByRole('alert').textContent).toContain('新会话回读失败')
  expect(button(retry)).toHaveProperty('disabled', false)
})
