// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it, onTestFinished, vi } from 'vitest'
import './cad-menu-animation.fixture.ts'
import type { SourcePage } from '../src/cad-source-balloon-contract.ts'
import { balloonUpload } from '../src/client/cad-attachments.ts'
import { LocalCadProgress } from '../src/client/cad-local-progress.tsx'
import { CadWorkbench } from '../src/client/cad-workbench.tsx'
import { button, click, first, workspaceApi } from './cad-flange-workspace.fixture.ts'

const sessionId = 'photo'
const cadDrawing = workspaceApi()
const mark = { x: .3, y: .4, text: 'Ø18', original: 'Ø18', serial: 1, checked: false }
const reading = { x: mark.x, y: mark.y, bounds: { left: .26, right: .34, top: .39, bottom: .41 } }
const scan = { items: [{ ...reading, text: mark.text }], sideways: false, incomplete: false }
const page: SourcePage = {
  method: 'scan', page: 1, pages: 1, revision: 0, sideways: false, incomplete: false,
  image: { width: 1600, height: 1000, data: 'iVBORw0KGgoAAA==' },
  marks: [mark], scan, readings: [reading],
}

function upload(name: string, digit = 'a') {
  const hash = digit.repeat(64)
  return { name, turn: 1, id: 'sha256:' + hash, path: `C:/files/${hash.slice(0, 2)}/${hash}/${name}` }
}

function mount(turn = 1) {
  const host = document.body.appendChild(document.createElement('div'))
  const chat = host.appendChild(document.createElement('div'))
  Object.assign(chat.dataset, { cadChat: sessionId, cadTurn: String(turn), cadLatest: String(turn) })
  const preview = vi.fn()
  host.addEventListener('halv-cad-preview-upload', preview)
  vi.stubGlobal('dshDesktop', { cadDrawing })
  render(<CadWorkbench host={host}>
    <LocalCadProgress sessionId={sessionId} conversation={host} workbench />
  </CadWorkbench>, { container: host.appendChild(document.createElement('div')) })
  onTestFinished(() => { host.remove() })
  return { chat, preview }
}

it.each(['端视.JpEg', '图纸.PNG'])('单屏新增 %s 后主动进入气泡图，按同一原件和修订导出', async (name) => {
  const file = { ...upload(name), imageSource: 'original' }
  const identity = { id: file.id, name: file.name, sessionId, page: 1 }
  const photo = { originalWidth: 3000, originalHeight: 4800, orientation: 6, deskew: -1.25 }
  const empty = Promise.withResolvers<{ drawings: []; uploads: [] }>()
  cadDrawing.mockReturnValueOnce(empty.promise)
  const { chat } = mount()
  await act(async () => { empty.resolve({ drawings: [], uploads: [] }) })
  expect(screen.queryByRole('button', { name: '生成气泡图' })).toBeNull()
  cadDrawing.mockResolvedValueOnce({ drawings: [], uploads: [file] }).mockResolvedValueOnce({ ...page, photo })
  await act(async () => { chat.dataset.cadRunning = '' })
  const generate = await screen.findByRole('button', { name: '生成气泡图' })
  expect(document.querySelector('[data-halv-workbench]')).toBeNull()
  expect(cadDrawing).toHaveBeenCalledTimes(2)
  fireEvent.click(generate)
  await screen.findByText('图纸照片 · OCR · 已纠偏 1.25° · 已核对 0 项')
  expect(screen.getByText(/仅读取图上标注值，请逐项核对。请勿按像素推算实物尺寸/u)).toBeTruthy()
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'source-balloon-read', ...identity })
  expect(screen.getByRole('group', { name: '原图气泡预览' })).toBeTruthy()
  click('核对读数')
  cadDrawing.mockResolvedValueOnce({ drawings: [{ jobId: 'new', summary: '新图', hasPdf: false, turn: 2 }], uploads: [file] })
  await act(async () => { Object.assign(chat.dataset, { cadLatest: '2', cadTurn: '2' }) })
  expect(document.querySelector('[data-halv-workbench]')).toBeTruthy()
  const marks = [{ ...mark, checked: true }]
  cadDrawing.mockResolvedValueOnce({ revision: 1, marks, scan }).mockResolvedValueOnce({ saved: true })
  click('导出检验表')
  await screen.findByText('已导出 Excel 检验表草稿')
  expect(cadDrawing.mock.calls.slice(-2)).toStrictEqual([
    [{ action: 'source-balloon-save', ...identity, revision: 0, marks, scan }],
    [{ action: 'source-balloon-export', ...identity, revision: 1, format: 'xlsx' }],
  ])
})

it('旧会话仅有照片预览时引导添加原图，重新发送同名同摘要原图后才允许标泡', async () => {
  const file = { ...upload('端视.jpg'), imageSource: 'preview', path: 'C:/objects/aa/' + 'a'.repeat(64) }
  cadDrawing.mockResolvedValueOnce({ drawings: [], uploads: [file] })
  const { chat, preview } = mount()
  const view = render(<>
    <div data-chat-flow-kind="user" data-chat-turn="1">
      <div data-message-attachments=""><div><button type="button"><img alt={file.name} /></button></div></div>
    </div>
    <div data-composer-card=""><input type="file" aria-label="上传附件" /></div>
  </>, { container: chat })
  const pick = vi.spyOn(view.getByLabelText('上传附件'), 'click')
  const hint = await screen.findByText(/仅保留了预览.*添加原图/u)
  expect(document.querySelector('[data-halv-workbench]')).toBeNull()
  fireEvent.click(view.getByAltText(file.name))
  const result = within(hint.closest<HTMLElement>('[data-halv-drawing-result]')!)
  expect(result.queryByRole('button', { name: /气泡图|查看原件/u })).toBeNull()
  fireEvent.click(result.getByRole('button', { name: '添加原图' }))
  expect(pick).toHaveBeenCalledOnce()
  expect(preview).not.toHaveBeenCalled()
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({ action: 'local-history', sessionId })
  const original = { ...upload(file.name), turn: 2, imageSource: 'original' }
  cadDrawing.mockResolvedValueOnce({ drawings: [], uploads: [file, original] }).mockResolvedValueOnce(page)
  await act(async () => { Object.assign(chat.dataset, { cadLatest: '2', cadTurn: '2' }) })
  fireEvent.click(await screen.findByRole('button', { name: '生成气泡图' }))
  await screen.findByText(/仅读取图上标注值/u)
  expect(cadDrawing).toHaveBeenLastCalledWith({
    action: 'source-balloon-read', sessionId, name: original.name, id: original.id, page: 1,
  })
})

it('回放混合附件时点击同名照片按原顺序选中，保留聊天大图并避免重复打开侧栏', async () => {
  const file = { ...upload('零件.jpg', 'b'), path: 'C:/objects/bb/' + 'b'.repeat(64) }
  const uploads = [{ ...file, imageSource: 'preview' }, upload('原件.pdf', 'c'), file, upload('总装.dwg', 'd')]
  const history = Promise.withResolvers<{ drawings: []; uploads: typeof uploads }>()
  cadDrawing.mockReturnValueOnce(history.promise).mockResolvedValueOnce({ ...page, revision: 2 })
  const { chat, preview } = mount()
  const lightbox = vi.fn()
  // UserContent emits file buttons alongside gallery tiles without data-cad-upload.
  const view = render(<div data-chat-flow-kind="user" data-chat-turn="1">
    <div data-message-attachments="">
      <div><button type="button"><img alt={file.name} /></button></div>
      <button type="button" data-cad-upload={uploads[1]!.id} data-cad-index="1">原件.pdf</button>
      <div><button type="button" data-variant="tile" onClick={lightbox}><img alt={file.name} /></button></div>
      <button type="button" data-cad-upload={uploads[3]!.id} data-cad-index="3">总装.dwg</button>
    </div>
  </div>, { container: chat })
  fireEvent.click(view.getAllByAltText(file.name)[1]!)
  await act(async () => { history.resolve({ drawings: [], uploads }) })
  expect(lightbox).toHaveBeenCalledOnce()
  expect(preview).not.toHaveBeenCalled()
  expect(screen.getByText('[3] 零件.jpg')).toBeTruthy()
  fireEvent.click(view.getAllByAltText(file.name)[0]!)
  expect(screen.getByText(/仅保留了预览/u)).toBeTruthy()
  expect(screen.queryByRole('button', { name: /气泡图/u })).toBeNull()
  fireEvent.click(view.getAllByAltText(file.name)[1]!)
  click('生成气泡图')
  await screen.findByText('图纸照片 · OCR · 已核对 0 项')
  expect(screen.getByText(/草稿已保存.*请逐项核对/u)).toBeTruthy()
  expect(cadDrawing).toHaveBeenLastCalledWith({
    action: 'source-balloon-read', sessionId, name: file.name, id: file.id, page: 1,
  })
})

it('历史漏掉一张同名照片时提示核对，重试按完整列表重新定位', async () => {
  const file = upload('原件.jpg')
  const second = upload(file.name, 'b')
  const partial = { drawings: [], uploads: [second, upload('图纸.dxf', 'c')] }
  cadDrawing.mockResolvedValueOnce(partial).mockResolvedValueOnce(partial)
    .mockResolvedValueOnce({ drawings: [], uploads: [file, ...partial.uploads] })
  const { chat, preview } = mount()
  const view = render(<div data-chat-flow-kind="user" data-chat-turn="1">
    <div data-message-attachments="">
      <div><button type="button"><img alt={file.name} /></button></div>
      <div><button type="button"><img alt={file.name} /></button></div>
      <button type="button">图纸.dxf</button>
    </div>
  </div>, { container: chat })
  await screen.findByText('图纸.dxf', { selector: 'strong' })
  const target = view.getAllByAltText(file.name)[0]!
  fireEvent.click(target)
  await screen.findByText(/未找到这份原附件/u)
  expect(screen.getByText('2 / 2')).toBeTruthy()
  fireEvent.click(target)
  await screen.findByText('[1] 原件.jpg')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(preview).not.toHaveBeenCalled()
})

it('后续示意图从菜单选历史 PNG，读取失败和识别不可用均可重试同一份原件', async () => {
  const file = upload('总装.PNG')
  const uploads = [file, upload('零件.webp'), { ...upload('无效.jpg'), id: 'invalid' },
    { ...upload('旧照片.jpeg', 'c'), imageSource: 'preview' }]
  const drawings = [{ jobId: 'later', name: '示意.dwg', summary: '新图', hasPdf: false, turn: 2 }]
  const read = { action: 'source-balloon-read', sessionId, name: file.name, id: file.id, page: 1 }
  cadDrawing.mockResolvedValueOnce({ drawings, uploads }).mockRejectedValueOnce(new Error('照片读取失败'))
    .mockResolvedValueOnce({ ...page, marks: [], readings: [], scan: undefined }).mockResolvedValueOnce(page)
  mount(2)
  fireEvent.click(await screen.findByRole('button', { name: '生成气泡图' }))
  const option = await screen.findByRole('menuitem', { name: '第 1 轮 · 总装.PNG' })
  expect(screen.getAllByRole('menuitem')).toHaveLength(2)
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({ action: 'local-history', sessionId })
  fireEvent.click(option)
  await screen.findByText('照片读取失败')
  click('重新读取')
  await screen.findByText(/本机文字识别不可用.*照片.*手动补标/u)
  expect(button('导出气泡图').hasAttribute('disabled')).toBe(true)
  click('重新识别')
  await screen.findByText(/仅读取图上标注值/u)
  expect(cadDrawing.mock.calls.slice(1)).toEqual([[read], [read], [read]])
})

it('同轮已有模型时保留模型入口，照片用原件气泡图，空识别可补标', async () => {
  const file = upload('法兰.png')
  const drawings = [{ ...first, turn: 1, hasPdf: false }]
  cadDrawing.mockResolvedValueOnce({ drawings, uploads: [file] })
    .mockResolvedValueOnce({ ...page, marks: [], readings: [], scan: { ...scan, items: [] } })
  mount()
  const original = await screen.findByRole('button', { name: '原件气泡图' })
  expect(button('生成气泡图')).toBeTruthy()
  fireEvent.click(original)
  await screen.findByText(/照片中未识别到明确尺寸/u)
  click('手动补标')
  expect(screen.getByText('点选原图上的尺寸位置')).toBeTruthy()
  expect(cadDrawing).toHaveBeenLastCalledWith({
    action: 'source-balloon-read', sessionId, name: file.name, id: file.id, page: 1,
  })
})

it('按完整文件名和摘要筛选原件，保留 PDF、DWG、DXF', () => {
  for (const name of ['阀门.PDF', '总装.DWG', '法兰.dxf', 'J.JPG', 'J.jpeg', '图.png']) {
    const file = upload(name)
    expect(balloonUpload(file)).toEqual({ id: file.id, name })
  }
  for (const name of ['图.png.txt', '照片.gif', '图.webp', '图片']) {
    expect(balloonUpload(upload(name))).toBeUndefined()
  }
  expect(balloonUpload({ ...upload('图.jpg'), id: 'sha256:bad' })).toBeUndefined()
  expect(balloonUpload({ ...upload('图.jpg'), imageSource: 'preview' })).toBeUndefined()
})
