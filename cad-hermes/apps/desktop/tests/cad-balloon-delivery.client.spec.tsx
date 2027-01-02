// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { LocalCadProgress, type LocalCadApi } from '../src/client/cad-local-progress.tsx'
import { CadWorkbench } from '../src/client/cad-workbench.tsx'
import { cadDrawing, current, operation, sessionId, source } from './cad-balloon-workspace.fixture.tsx'
import { button, click, first, jobId, ticketId } from './cad-flange-workspace.fixture.ts'

const request = { action: 'balloon-source', sessionId, jobId }
const drawing = { ...first, hasPdf: false }

async function mount(result: typeof drawing | Omit<typeof drawing, 'flange'> = drawing) {
  const host = document.createElement('div')
  host.appendChild(document.createElement('div')).dataset.cadChat = sessionId
  type Listener = Parameters<NonNullable<LocalCadApi['cadDrawingSubscribe']>>[0]
  let receive: Listener | undefined
  vi.stubGlobal('dshDesktop', { cadDrawing, cadDrawingSubscribe(listener: Listener) {
    receive = listener
    return () => { receive = undefined }
  } })
  cadDrawing.mockResolvedValueOnce({ drawings: [result], uploads: [] })
  render(<CadWorkbench host={host}>
    <LocalCadProgress sessionId={sessionId} conversation={host} workbench />
  </CadWorkbench>)
  await screen.findByRole('button', { name: '下载图纸' })
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({ action: 'local-history', sessionId })
  return { host, publish: (event: Parameters<Listener>[0]) => act(async () => { receive?.(event) }) }
}

it('从交付区进入法兰气泡图，缺 PDF 仍能排布，清单读取失败可以在原版重试', async () => {
  await mount()
  cadDrawing.mockRejectedValueOnce(new Error('ENOENT: no such file, C:\\private\\图纸特性.json'))
    .mockResolvedValueOnce(source)
  click('生成气泡图')
  const failure = await screen.findByRole('alert')
  expect(failure.textContent).toContain('图纸特性清单')
  expect(failure.textContent).not.toMatch(/ENOENT|private/u)
  click('重新读取图纸')
  await screen.findByLabelText('工序')
  expect(button('气泡 01').getAttribute('aria-pressed')).toBe('true')
  expect(cadDrawing.mock.calls.slice(1)).toEqual([[request], [request]])
})

it('后台完成新版时保留原版布局，放弃修改后再次进入使用新图版', async () => {
  const { publish } = await mount()
  cadDrawing.mockResolvedValueOnce(source).mockResolvedValueOnce({ current, parent: null })
  click('生成气泡图')
  await screen.findByLabelText('工序')
  operation(current.operation)
  await screen.findByText('精车 · 修订 2')
  click('锁定位置')
  await publish({ sessionId, jobId: ticketId, type: 'local-progress', text: '正在改图' })
  const newer = { ...drawing, jobId: ticketId, summary: '新版法兰' }
  cadDrawing.mockResolvedValueOnce({ drawings: [drawing, newer], uploads: [] })
  await publish({ ...newer, sessionId, type: 'local-completed', text: newer.summary })
  click('返回图纸')
  click('继续编辑')
  expect(button('气泡 01').getAttribute('data-locked')).toBe('true')
  click('返回图纸')
  click('放弃并关闭')
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  cadDrawing.mockResolvedValueOnce(source)
  click('生成气泡图')
  await screen.findByText('图纸版次不匹配，请重新打开。')
  expect(cadDrawing).toHaveBeenLastCalledWith({ ...request, jobId: ticketId })
  expect(screen.queryByRole('button', { name: '气泡 01' })).toBeNull()
})

it('读取时能关闭，旧请求的迟到响应不会覆盖重开的工作区', async () => {
  await mount()
  const old = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(old.promise).mockResolvedValueOnce(source)
  click('生成气泡图')
  await screen.findByText('正在读取图纸特性')
  click('返回图纸')
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  click('生成气泡图')
  await screen.findByLabelText('工序')
  await act(async () => { old.reject(new Error('旧图读取失败')) })
  expect(screen.queryByText('旧图读取失败')).toBeNull()
  expect(button('气泡 01')).toBeDefined()
})

it('整页还原不尝试读取特性清单，通过现有附件控件补充原图', async () => {
  const { host } = await mount({ jobId, hasPdf: false, summary: '整页可编辑 DWG' })
  const card = host.appendChild(document.createElement('div'))
  card.dataset.composerCard = ''
  const input = card.appendChild(document.createElement('input'))
  input.type = 'file'
  const pick = vi.spyOn(input, 'click')
  expect(screen.queryByRole('button', { name: '生成气泡图' })).toBeNull()
  click('气泡图 · 待补特性')
  const dialog = await screen.findByRole('dialog')
  expect(dialog.textContent).toContain('跨视图候选')
  fireEvent.click(within(dialog).getByRole('button', { name: '添加原图' }))
  expect(pick).toHaveBeenCalledOnce()
  expect(cadDrawing).toHaveBeenCalledTimes(1)
})
