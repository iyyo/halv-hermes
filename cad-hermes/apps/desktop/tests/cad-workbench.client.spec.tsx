// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { mountCadWorkbench } from '../src/client/cad-workbench-mount.tsx'
import { trackLocalJobs } from '../src/client/cad-local-jobs.ts'
import { LocalCadProgress, type LocalCadApi } from '../src/client/cad-local-progress.tsx'

beforeEach(() => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    media, matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }))
  const animations = Object.getOwnPropertyDescriptor(Element.prototype, 'getAnimations')
  if (!animations) Object.defineProperty(Element.prototype, 'getAnimations', { configurable: true, value: () => [] })
  const needsAnimate = !('animate' in Element.prototype)
  if (needsAnimate) Object.defineProperty(Element.prototype, 'animate', { configurable: true, value() {
    const animation = {
      onfinish: null as (() => void) | null, playState: 'finished', finished: Promise.resolve(),
      cancel() { animation.onfinish = null },
      finish() { animation.onfinish?.() },
    }
    queueMicrotask(() => { animation.finish() })
    return animation
  } })
  onTestFinished(() => {
    if (!animations) Reflect.deleteProperty(Element.prototype, 'getAnimations')
    if (needsAnimate) Reflect.deleteProperty(Element.prototype, 'animate')
    vi.unstubAllGlobals()
  })
})

it('keeps home and regular chat single-pane and only splits the session with a drawing job', async () => {
  document.documentElement.lang = 'zh-CN'
  const host = document.body.appendChild(document.createElement('div'))
  Object.assign(host.dataset, { conversationContent: '', conversationVariant: 'main',
    conversationSession: 'new-task', contentPhase: 'hero' })
  const chat = host.appendChild(document.createElement('div'))
  Object.assign(chat.dataset, { cadChat: 'new-task', cadLatest: '1', cadTurn: '1' })
  const seat = host.appendChild(document.createElement('div'))
  seat.dataset.composerSeat = ''
  const draft = seat.appendChild(document.createElement('textarea'))
  draft.value = '把法兰外径改为 Ø180'
  type Receive = Parameters<NonNullable<LocalCadApi['cadDrawingSubscribe']>>[0]
  let receive: Receive | undefined
  const api: LocalCadApi = {
    cadDrawing: async () => ({ drawings: [], uploads: [
      { id: 'notes', name: '笔记.txt', path: '笔记.txt', turn: 1 },
      { id: 'sha256:' + 'a'.repeat(64), name: '旅行照.jpg', path: '旅行照.jpg', turn: 1, imageSource: 'original' },
    ] }),
    cadDrawingSubscribe(listener) { receive = listener; return () => { receive = undefined } },
  }
  vi.stubGlobal('dshDesktop', api)
  const jobs = trackLocalJobs(api)
  let unmount: (() => void) | undefined
  onTestFinished(async () => {
    await act(async () => { unmount?.() })
    jobs.close()
    host.remove()
    document.documentElement.removeAttribute('lang')
  })
  await act(async () => {
    unmount = mountCadWorkbench(({ host, sessionId, workbench }) =>
      <LocalCadProgress sessionId={sessionId} conversation={host} jobs={jobs} workbench={workbench} />)
  })
  expect(host.querySelector('[data-halv-workbench]')).toBeNull()
  await act(async () => {
    host.dataset.contentPhase = 'active'
    chat.dataset.cadRunning = ''
    receive?.({ sessionId: 'other-task', jobId: 'other', type: 'local-progress', text: '正在绘制其他图纸' })
  })
  expect(host.querySelector('[data-halv-workbench]')).toBeNull()
  expect(host.querySelector('[data-halv-paper]')).toBeNull()
  expect(within(seat).getByRole('button', { name: '生成气泡图' })).toBeTruthy()
  await act(async () => {
    receive?.({ sessionId: 'new-task', jobId: 'drawing', type: 'local-progress', text: '正在绘制法兰' })
  })
  expect(screen.getByRole('region', { name: '图纸工作区' })).toBeTruthy()
  expect(screen.getByText('正在绘制法兰')).toBeTruthy()
  expect(seat.firstChild).toBe(draft)
  fireEvent.click(screen.getByRole('button', { name: '收起' }))
  expect(host.querySelector('[data-halv-instructions]')?.getAttribute('data-halv-instructions')).toBe('closed')
  fireEvent.click(screen.getByRole('button', { name: '展开指令' }))
  await act(async () => {
    host.dataset.conversationSession = 'regular-chat'
    chat.dataset.cadChat = 'regular-chat'
  })
  expect(host.querySelector('[data-halv-workbench]')).toBeNull()
  await act(async () => {
    host.dataset.conversationSession = 'new-task'
    chat.dataset.cadChat = 'new-task'
  })
  expect(screen.getByText('正在绘制法兰')).toBeTruthy()
  await act(async () => { Object.assign(host.dataset, { conversationSession: 'another-task', contentPhase: 'hero' }) })
  expect(host.querySelector('[data-halv-workbench]')).toBeNull()
  expect(seat.firstChild).toBe(draft)
  expect(draft.value).toBe('把法兰外径改为 Ø180')
})

async function mountUploads(names: string[], preview?: string, lastTurn = 1) {
  const host = document.body.appendChild(document.createElement('div'))
  Object.assign(host.dataset, { conversationContent: '', conversationVariant: 'main',
    conversationSession: 'mixed', contentPhase: 'active' })
  Object.assign(host.appendChild(document.createElement('div')).dataset, {
    cadChat: 'mixed', cadLatest: String(lastTurn), cadTurn: String(lastTurn),
  })
  const uploads = names.map((name, index) => ({
    id: 'sha256:' + String(index + 1).repeat(64), name, path: name, turn: index === names.length - 1 ? lastTurn : 1,
    imageSource: name === preview ? 'preview' : undefined,
  }))
  const cadDrawing = vi.fn<(request: unknown) => Promise<unknown>>().mockResolvedValueOnce({ drawings: [], uploads })
  vi.stubGlobal('dshDesktop', { cadDrawing })
  let unmount: (() => void) | undefined
  onTestFinished(async () => {
    await act(async () => { unmount?.() })
    host.remove()
  })
  await act(async () => {
    unmount = mountCadWorkbench(({ host, sessionId, workbench }) =>
      <LocalCadProgress sessionId={sessionId} conversation={host} workbench={workbench} />)
  })
  return { host, cadDrawing }
}

it.each(['旧图.webp', '旧图.GIF', '图片'])('混合附件中的 %s 预览不引导补传，也不能查看原件', async (name) => {
  const { host } = await mountUploads(['总装.pdf', name], name)
  expect(host.querySelector('[data-halv-workbench]')).toBeTruthy()
  const result = within(screen.getByText(name).closest<HTMLElement>('[data-halv-drawing-result]')!)
  expect(result.queryByText(/仅保留了预览|Only a preview/u)).toBeNull()
  expect(result.queryByRole('button', { name: /添加原图|Attach original|查看原件/u })).toBeNull()
})

it.each([
  { latest: '旧图.webp', earlier: ['端视.png', '现场.jpg'], hint: false, turn: 1 },
  { latest: '旧图.JPEG', earlier: ['端视.png'], hint: true, turn: 2 },
  { latest: '旧图.PNG', earlier: ['端视.png', '现场.jpg'], hint: true, turn: 2 },
])('单屏最新照片为 $latest 预览时可按轮次找回原图', async ({ latest, earlier, hint, turn }) => {
  const { host, cadDrawing } = await mountUploads([...earlier, latest], latest, turn)
  expect(host.querySelector('[data-halv-workbench]')).toBeNull()
  expect(Boolean(screen.queryByText(/仅保留了预览|Only a preview/u))).toBe(hint)
  fireEvent.click(screen.getByRole('button', { name: '生成气泡图' }))
  const option = await screen.findByRole('menuitem', { name: '第 1 轮 · 端视.png' })
  const originals = earlier.map(name => '第 1 轮 · ' + name)
  expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual([...originals, '添加原图'])
  expect(cadDrawing).toHaveBeenCalledOnce()
  cadDrawing.mockRejectedValueOnce(new Error('照片读取失败'))
  fireEvent.click(option)
  await screen.findByText('照片读取失败')
  expect(cadDrawing).toHaveBeenLastCalledWith({
    action: 'source-balloon-read', sessionId: 'mixed', name: '端视.png', id: 'sha256:' + '1'.repeat(64), page: 1,
  })
})

it('单屏跨轮同名照片按所选轮次读取较早的原图', async () => {
  const { host, cadDrawing } = await mountUploads(['端视.jpeg', '端视.jpeg'], undefined, 2)
  expect(host.querySelector('[data-halv-workbench]')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '生成气泡图' }))
  await screen.findByRole('menuitem', { name: '第 2 轮 · 端视.jpeg' })
  expect(cadDrawing).toHaveBeenCalledOnce()
  cadDrawing.mockResolvedValueOnce({
    method: 'scan', page: 1, pages: 1, revision: 0, marks: [], incomplete: false,
    image: { width: 1600, height: 1000, data: 'iVBORw0KGgoAAA==' },
  })
  fireEvent.click(screen.getByRole('menuitem', { name: '第 1 轮 · 端视.jpeg' }))
  await screen.findByRole('group', { name: '原图气泡预览' })
  expect(cadDrawing).toHaveBeenLastCalledWith({
    action: 'source-balloon-read', sessionId: 'mixed', name: '端视.jpeg', id: 'sha256:' + '1'.repeat(64), page: 1,
  })
})

it('opens the generated drawing once and keeps a manually selected original across history refreshes', async () => {
  const host = document.body.appendChild(document.createElement('div'))
  Object.assign(host.dataset, { conversationContent: '', conversationVariant: 'main',
    conversationSession: 'drawing-task', contentPhase: 'active' })
  const chat = host.appendChild(document.createElement('div'))
  Object.assign(chat.dataset, { cadChat: 'drawing-task', cadLatest: '1', cadTurn: '1' })
  const previews: string[] = []
  const capture = (event: Event) => {
    expect(host.querySelector('[data-halv-paper]')).toBeTruthy()
    event.preventDefault()
    previews.push((event as CustomEvent<{ path: string }>).detail.path)
  }
  host.addEventListener('halv-cad-preview-pdf', capture)
  host.addEventListener('halv-cad-preview-upload', capture)
  const api = vi.fn(async ({ action }: { action: string }) => action === 'local-history' ? {
    drawings: [{ jobId: 'drawing', summary: '已回读', hasPdf: true, turn: 1, name: '法兰.dwg' }],
    uploads: [{ id: 'original', name: '原图.pdf', path: '原图.pdf', turn: 1 }],
  } : '生成图.pdf')
  vi.stubGlobal('dshDesktop', { cadDrawing: api })
  let unmount: (() => void) | undefined
  onTestFinished(async () => {
    await act(async () => { unmount?.() })
    host.remove()
  })
  await act(async () => {
    unmount = mountCadWorkbench(({ host, sessionId, workbench }) =>
      <LocalCadProgress sessionId={sessionId} conversation={host} workbench={workbench} />)
  })
  const original = await screen.findByRole('button', { name: '查看原件' })
  await waitFor(() => { expect(previews).toEqual(['生成图.pdf']) })
  await act(async () => { fireEvent.click(original) })
  await act(async () => { chat.dataset.cadLatest = '2' })
  expect(previews).toEqual(['生成图.pdf', '原图.pdf'])
  fireEvent.click(screen.getByRole('button', { name: '下载图纸' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '下载 DWG 源文件' }))
  await waitFor(() => {
    expect(api).toHaveBeenCalledWith({ action: 'local-download', sessionId: 'drawing-task', jobId: 'drawing', format: 'dwg' })
  })
})
