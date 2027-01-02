// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, onTestFinished, vi } from 'vitest'
import { LocalCadProgress } from '../src/client/cad-local-progress.tsx'
import { openDrawingAttachments } from './cad-flange-workspace.fixture.ts'

const uploads = [
  { turn: 1, name: '法兰.dwg', id: 'four', path: 'four/法兰.dwg' },
  { turn: 1, name: '法兰.dwg', id: 'eight', path: 'eight/法兰.dwg' },
  { turn: 1, name: '副本.dwg', id: 'four', path: 'four/副本.dwg' },
  { turn: 1, name: '法兰.dwg', id: 'four', path: 'four/法兰.dwg' },
]
const history = { drawings: [], uploads }

function mount() {
  vi.stubGlobal('matchMedia', (media: string) => ({
    media, matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }))
  const host = document.body.appendChild(document.createElement('div'))
  const chat = host.appendChild(document.createElement('div'))
  Object.assign(chat.dataset, { cadChat: 'test', cadTurn: '1', chatTurn: '1', cadLatest: '1' })
  const buttons = uploads.map(({ id, name }, index) => {
    const button = chat.appendChild(document.createElement('button'))
    Object.assign(button.dataset, { cadUpload: id, cadName: name, cadIndex: String(index) })
    return button
  })
  const paths: string[] = []
  host.addEventListener('halv-cad-preview-upload', (event) => {
    event.preventDefault()
    paths.push((event as CustomEvent<{ path: string }>).detail.path)
  })
  const first = Promise.withResolvers<typeof history>()
  const cadDrawing = vi.fn().mockReturnValueOnce(first.promise)
  vi.stubGlobal('dshDesktop', { cadDrawing })
  const panel = (id: string) => <LocalCadProgress sessionId={id} conversation={host} />
  const view = render(panel('s1'), { container: host.appendChild(document.createElement('div')) })
  onTestFinished(() => {
    view.unmount()
    host.remove()
    vi.unstubAllGlobals()
  })
  return { first, paths, cadDrawing, buttons, leave: () => { view.rerender(panel('s2')) } }
}

it('历史加载期间只打开最后点击的原件，同名、同内容和完全相同的附件可逐份定位', async () => {
  const { first, paths, cadDrawing, buttons } = mount()
  fireEvent.click(buttons[0]!)
  fireEvent.click(buttons[1]!)
  expect(screen.getByRole('status').textContent).toContain('正在读取原附件')
  expect(cadDrawing).toHaveBeenCalledTimes(1)
  await act(async () => { first.resolve(history) })
  expect(paths).toEqual(['eight/法兰.dwg'])
  await openDrawingAttachments()
  expect(screen.getByText('第 1 轮 · [2] 法兰.dwg')).toBeTruthy()
  fireEvent.click(buttons[2]!)
  expect(screen.getByText('第 1 轮 · 副本.dwg')).toBeTruthy()
  fireEvent.click(buttons[3]!)
  expect(screen.getByText('4 / 4')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '上一个附件' }))
  expect(paths).toEqual(['eight/法兰.dwg', 'four/副本.dwg', 'four/法兰.dwg', 'four/副本.dwg'])
})

it('历史刷新后缺少同名文件时不打开其它图，用户再次点击可恢复', async () => {
  const { first, paths, buttons, cadDrawing } = mount()
  fireEvent.click(buttons[1]!)
  await act(async () => { first.resolve({ drawings: [], uploads: uploads.slice(0, 1) }) })
  expect(screen.getByRole('alert').textContent).toContain('未找到')
  expect(paths).toEqual([])
  cadDrawing.mockResolvedValueOnce(history)
  await act(async () => { fireEvent.click(buttons[1]!) })
  expect(paths).toEqual(['eight/法兰.dwg'])
  expect(screen.queryByRole('alert')).toBeNull()
})

it('切换会话后旧附件迟到不得弹出', async () => {
  const { first, paths, buttons, cadDrawing, leave } = mount()
  fireEvent.click(buttons[1]!)
  cadDrawing.mockResolvedValueOnce({ drawings: [], uploads: [] })
  leave()
  await act(async () => { first.resolve(history) })
  expect(paths).toEqual([])
  expect(screen.queryByRole('status')).toBeNull()
})
