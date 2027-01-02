// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { SourcePage } from '../src/cad-source-balloon-contract.ts'
import { SourceBalloonWorkspace } from '../src/client/cad-source-balloon-workspace.tsx'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const api = { cadDrawing }
const file = { name: '总装.pdf', id: 'sha256:' + 'a'.repeat(64) }
const other = { name: '零件.pdf', id: 'sha256:' + 'b'.repeat(64) }
const read = { action: 'source-balloon-read', sessionId: 'assembly', ...file, page: 1 }
const sheet: SourcePage = {
  image: { width: 1400, height: 2000, data: 'iVBORw0KGgoAAA==' }, method: 'text',
  page: 1, pages: 2, revision: 0, incomplete: false, sideways: false,
  marks: [{ x: .2, y: .35, text: 'Ø40', original: 'Ø40', checked: false }],
}

function workspace(upload = file) {
  return <SourceBalloonWorkspace api={api} sessionId={read.sessionId} upload={upload} choices={[]} />
}

function ipcError(message: string) {
  return new Error("Error invoking remote method 'dsh-desktop:cad-drawing': Error: " + message)
}

it.each([
  ['PDF 页码无效。', 'PDF 页码无效。'],
  ['PDF 页码超出范围。', 'PDF 页码超出范围。'],
  ['原图已换版，请重新读图。', '原图已换版，请重新读图。'],
  ['原图已移走，请重新选择。', '原图已移走，请重新选择。'],
  ['读取失败 C:\\private\\drawing.pdf', '读取原图失败，请重试。'],
])('识别失败保留可公开的原因并允许重试或返回图纸：%s', async (reason, message) => {
  cadDrawing.mockRejectedValueOnce(ipcError(reason))
  render(workspace())
  click('生成气泡图')
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain(message)
  expect(alert.textContent).not.toMatch(/invoking|private/u)
  expect(button('重新读取').hasAttribute('disabled')).toBe(false)
  click('返回图纸')
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(cadDrawing.mock.calls).toEqual([[read]])
})

it('翻页超时标明失败页，连点翻页和重试各只读一次，后台切换附件不影响重试', async () => {
  const second = Promise.withResolvers<unknown>()
  const retry = Promise.withResolvers<unknown>()
  cadDrawing.mockResolvedValueOnce(sheet).mockReturnValueOnce(second.promise).mockReturnValueOnce(retry.promise)
  const view = render(workspace())
  click('生成气泡图')
  await screen.findByText('1 / 2')
  const next = button('下一页')
  fireEvent.click(next)
  fireEvent.click(next)
  view.rerender(workspace(other))
  await act(async () => { second.reject(ipcError('PDF 预览超时。')) })
  const alert = screen.getByRole('alert')
  expect(alert.textContent).toContain('PDF 预览超时。')
  expect(alert.textContent).toContain('第 2 页')
  expect(screen.queryByRole('textbox')).toBeNull()
  const reload = button('重新读取')
  fireEvent.click(reload)
  fireEvent.click(reload)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByText('正在识别原图尺寸')).toBeTruthy()
  const request = { ...read, page: 2 }
  expect(cadDrawing.mock.calls).toEqual([[read], [request], [request]])
  await act(async () => { retry.resolve({ ...sheet, page: 2, marks: [] }) })
  expect(screen.getByText('2 / 2')).toBeTruthy()
  expect(screen.getByText('尺寸清单 · 0')).toBeTruthy()
})

it.each([{ page: 1, pages: 2 }, { page: 2, pages: 1 }])('翻页拒绝错误回执 %o，禁止编辑或导出串页内容', async (response) => {
  cadDrawing.mockResolvedValueOnce(sheet).mockResolvedValueOnce({ ...sheet, ...response })
  render(workspace())
  click('生成气泡图')
  await screen.findByText('1 / 2')
  await act(async () => { click('下一页') })
  expect(screen.queryByRole('button', { name: '导出气泡图' })).toBeNull()
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(screen.getByRole('alert').textContent).toContain('原图页码不符。')
  expect(button('重新读取')).toBeTruthy()
})

it('重试中返回图纸，旧附件迟到的错误不能覆盖新附件或触发额外读取', async () => {
  const stale = Promise.withResolvers<unknown>()
  cadDrawing.mockRejectedValueOnce(ipcError('PDF 预览超时。')).mockReturnValueOnce(stale.promise)
    .mockResolvedValueOnce(sheet)
  const view = render(workspace())
  click('生成气泡图')
  await screen.findByRole('alert')
  click('重新读取')
  click('返回图纸')
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  view.rerender(workspace(other))
  click('生成气泡图')
  await screen.findByText('1 / 2')
  await act(async () => { stale.reject(ipcError('原图已换版，请重新读图。')) })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByText(other.name)).toBeTruthy()
  expect(screen.getByText('尺寸清单 · 1')).toBeTruthy()
  expect(cadDrawing.mock.calls).toEqual([[read], [read], [{ ...read, ...other }]])
})
