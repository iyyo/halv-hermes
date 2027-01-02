// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { LocalCadProgress, type LocalCadApi } from '../src/client/cad-local-progress.tsx'
import { button, click, jobId, openDrawingAttachments, ticketId, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const sessionId = 'pdf-delivery'
const missing = { jobId, summary: '仅有 DWG', hasPdf: false, canRetryPdf: true }
const ready = { jobId, summary: 'PDF 已生成', hasPdf: true }
const other = { ...missing, jobId: ticketId, summary: '另一版图纸' }
const retry = { action: 'local-retry-pdf', sessionId, jobId }
type Listener = Parameters<NonNullable<LocalCadApi['cadDrawingSubscribe']>>[0]

function mount(conversation?: HTMLElement) {
  const listeners = new Set<Listener>()
  vi.stubGlobal('dshDesktop', {
    cadDrawing,
    cadDrawingSubscribe(listener: Listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  })
  render(<LocalCadProgress sessionId={sessionId} conversation={conversation} />)
  return (drawing: typeof missing) => {
    act(() => {
      for (const listener of listeners) {
        listener({ ...drawing, sessionId, type: 'local-completed', text: drawing.summary })
      }
    })
  }
}

it.each([
  { jobId, summary: '旧记录', hasPdf: false },
  { ...missing, canRetryPdf: false },
  { ...ready, canRetryPdf: true },
])('仅缺少 PDF 且明确允许补出时提供重试入口，排除 $summary', async (drawing) => {
  cadDrawing.mockResolvedValueOnce(drawing)
  mount()
  await openDrawingAttachments()
  await screen.findByText(drawing.summary)
  expect(screen.queryByRole('button', { name: '重试 PDF' })).toBeNull()
  expect(button('下载 DWG 源文件')).toHaveProperty('disabled', false)
})

it('完成事件允许单独补出 PDF，防止重复请求并保留 DWG 下载，失败后可重试', async () => {
  const pending = Promise.withResolvers<unknown>()
  cadDrawing.mockResolvedValueOnce(undefined).mockReturnValueOnce(pending.promise)
  const complete = mount()
  complete(missing)
  await openDrawingAttachments()
  const label = button('重试 PDF').querySelector('[aria-live="polite"]')
  click('重试 PDF')
  expect(cadDrawing).toHaveBeenLastCalledWith(retry)
  const loading = button('正在生成 PDF')
  expect(loading).toHaveProperty('disabled', true)
  expect(loading.querySelector('[data-state="ongoing"]')).not.toBeNull()
  expect(label?.textContent).toBe('正在生成 PDF')
  click('正在生成 PDF')
  expect(cadDrawing).toHaveBeenCalledTimes(2)
  await act(async () => { click('下载 DWG 源文件') })
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'local-download', sessionId, jobId, format: 'dwg' })
  await act(async () => { pending.reject(new Error('PDF 转换失败')) })
  expect(screen.getByRole('alert').textContent).toContain('PDF 转换失败')
  expect(button('重试 PDF').querySelector('[data-state="ongoing"]')).toBeNull()
  expect(button('重试 PDF').querySelector('svg')).not.toBeNull()
  cadDrawing.mockResolvedValueOnce(ready)
  click('重试 PDF')
  await screen.findByText(ready.summary)
  expect(cadDrawing).toHaveBeenLastCalledWith(retry)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByRole('button', { name: '重试 PDF' })).toBeNull()
  expect(button('预览 PDF')).toBeDefined()
  await act(async () => { click('下载 PDF') })
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'local-download', sessionId, jobId, format: 'pdf' })
})

it('切换附件再返回仍防重，迟到成功刷新历史并保持当前版次', async () => {
  const host = document.createElement('div')
  host.appendChild(document.createElement('div')).dataset.cadChat = sessionId
  const pending = Promise.withResolvers<unknown>()
  cadDrawing.mockResolvedValueOnce({ drawings: [missing, other], uploads: [] })
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ drawings: [ready, other], uploads: [] })
  mount(host)
  await openDrawingAttachments()
  fireEvent.click(await screen.findByRole('button', { name: '上一个附件' }))
  click('重试 PDF')
  expect(cadDrawing).toHaveBeenLastCalledWith(retry)
  click('下一个附件')
  expect(button('重试 PDF')).toHaveProperty('disabled', false)
  click('上一个附件')
  expect(button('正在生成 PDF')).toHaveProperty('disabled', true)
  click('下一个附件')
  await act(async () => { pending.resolve(ready) })
  expect(cadDrawing).toHaveBeenCalledTimes(3)
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'local-history', sessionId })
  expect(screen.getByText(other.summary)).toBeDefined()
  expect(screen.queryByRole('button', { name: '下载 PDF' })).toBeNull()
  cadDrawing.mockResolvedValueOnce('drawing.pdf')
  await act(async () => { click('上一个附件') })
  expect(screen.getByText(ready.summary)).toBeDefined()
  expect(button('下载 PDF')).toBeDefined()
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'local-open', sessionId, jobId, format: 'pdf' })
})

it.each(['success', 'failure'])('新图完成后旧版 PDF 的迟到结果 %s 不覆盖交付卡', async (outcome) => {
  const pending = Promise.withResolvers<unknown>()
  cadDrawing.mockResolvedValueOnce(missing).mockReturnValueOnce(pending.promise)
  const complete = mount()
  await openDrawingAttachments()
  fireEvent.click(await screen.findByRole('button', { name: '重试 PDF' }))
  complete(other)
  await act(async () => {
    if (outcome === 'success') pending.resolve(ready)
    else pending.reject(new Error('旧版转换失败'))
  })
  expect(screen.getByText(other.summary)).toBeDefined()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByRole('button', { name: '下载 PDF' })).toBeNull()
  expect(button('重试 PDF')).toHaveProperty('disabled', false)
})
