// @vitest-environment jsdom
import { Buffer } from 'node:buffer'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import sharp from 'sharp'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flangeInstanceId } from '../src/cad-flange.ts'
import { readFlangeDraft } from '../src/client/cad-flange-drafts.ts'
import { FlangeFeedback } from '../src/client/cad-flange-feedback.tsx'
import { useFlangeRegion } from '../src/client/cad-flange-region-state.ts'

const first = { jobId: '6de31263-2a85-4d41-affc-2618259e944d', featureId: flangeInstanceId(0, 4), version: 1, hole: 1 }
const next = { ...first, jobId: 'c8252fc0-8145-4977-966e-f4f599ccfc0e', version: 2 }
const ticket = 'd018f1c5-3b3d-4beb-8a20-c536f25f51ff'
const cadDrawing = vi.fn<(input: unknown) => Promise<unknown>>()
const animations = Object.getOwnPropertyDescriptor(Element.prototype, 'getAnimations')
const decode = vi.fn(async (src: string) => {
  const { info } = await sharp(Buffer.from(src.slice(src.indexOf(',') + 1), 'base64')).raw().toBuffer({ resolveWithObject: true })
  return { naturalWidth: info.width, naturalHeight: info.height }
})

beforeEach(() => {
  if (!window.SVGGeometryElement) vi.stubGlobal('SVGGeometryElement', class extends SVGElement {})
  if (!animations) Object.defineProperty(Element.prototype, 'getAnimations', { configurable: true, value: () => [] })
  vi.stubGlobal('matchMedia', () => ({
    matches: true, addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }))
  // jsdom lacks Image.decode. Decode actual PNG/JPEG bytes in the test process.
  vi.stubGlobal('Image', class {
    src = ''
    async decode() { Object.assign(this, await decode(this.src)) }
  })
  cadDrawing.mockReset()
  decode.mockClear()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  if (!animations) Reflect.deleteProperty(Element.prototype, 'getAnimations')
  localStorage.clear()
})

function Report({ target = first }: { target?: typeof first }) {
  const region = useFlangeRegion(target, 'demo', 'owner')
  return <FlangeFeedback api={{ cadDrawing }} sessionId="demo" region={region} ratingBusy={false} onIssueSubmitted={vi.fn()} />
}

async function picture(name = '示例.png', width = 32, height = 10) {
  const format = name.endsWith('.jpg') ? 'jpeg' : 'png'
  const bytes = await sharp({ create: { width, height, channels: 3, background: '#ffffff' } }).toFormat(format).toBuffer()
  const type = 'image/' + format
  return { file: new File([new Uint8Array(bytes)], name, { type }), attachment: { name, mime: type, base64: bytes.toString('base64') } }
}

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

async function open(entry = '反馈此孔') {
  click(entry)
  return screen.findByLabelText('问题说明')
}

function select(file: File) {
  fireEvent.change(screen.getByLabelText(/选择截图|更换截图/u, { selector: 'input' }), { target: { files: [file] } })
}

async function reportWithImage() {
  const { file, attachment } = await picture()
  const view = render(<Report />)
  const text = await open()
  select(file)
  expect((await screen.findByAltText(file.name)).getAttribute('src')).toBe('data:image/png;base64,' + attachment.base64)
  return { view, text, attachment }
}

it('protects the draft during replacement and allows Escape to save the previous image after cancellation', async () => {
  const { text, attachment } = await reportWithImage()
  select((await picture('替换.png')).file)
  fireEvent.keyDown(text, { key: 'Escape' })
  expect(localStorage.length).toBe(0)
  for (const name of ['暂存并返回', '放弃草稿', '框选区域']) {
    expect(screen.getByRole('button', { name }).hasAttribute('disabled')).toBe(true)
  }
  click('取消读取')
  fireEvent.keyDown(text, { key: 'Escape' })
  expect(readFlangeDraft({ ...first, sessionId: 'demo', ownerId: 'owner' })?.attachment).toEqual(attachment)
})

it('restores an image-only save, retries identical bytes and request ID after restart and clears the receipt', async () => {
  const { view, attachment } = await reportWithImage()
  click('暂存并返回')
  view.unmount()
  const restored = render(<Report />)
  fireEvent.change(await open('继续反馈'), { target: { value: '孔位置错误' } })
  expect(screen.getByAltText(attachment.name)).toBeDefined()
  cadDrawing.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ ticket })
  click('提交反馈')
  await screen.findByText(/待发送/u)
  restored.unmount()
  render(<Report />)
  await open('继续反馈')
  click('重试')
  await screen.findByText(/已提交/u)
  const requestId: unknown = expect.any(String)
  expect(cadDrawing.mock.calls[0]?.[0]).toEqual({
    action: 'drawing-feedback', sessionId: 'demo', jobId: first.jobId, featureId: first.featureId,
    category: '孔位', description: '孔位置错误', requestId, attachment,
  })
  expect(cadDrawing.mock.calls[1]).toEqual(cadDrawing.mock.calls[0])
  expect(localStorage.length).toBe(0)
})

it('accepts clipboard JPEG, leaves text pastes alone and omits a removed attachment on a new request', async () => {
  render(<Report />)
  const text = await open()
  const { file, attachment } = await picture('正确孔位.jpg', 4096)
  expect(fireEvent.paste(text, { clipboardData: { files: [], items: [] } })).toBe(true)
  expect(fireEvent.paste(text, { clipboardData: { files: [file], items: [] } })).toBe(false)
  await screen.findByAltText(file.name)
  fireEvent.change(text, { target: { value: '标注' } })
  cadDrawing.mockResolvedValueOnce({ error: '断网' }).mockResolvedValueOnce({ ticket })
  click('提交反馈')
  await screen.findByText(/待发送/u)
  expect(cadDrawing.mock.calls[0]?.[0]).toMatchObject({ attachment })
  const requestId = readFlangeDraft({ ...first, sessionId: 'demo', ownerId: 'owner' })?.requestId
  expect(requestId).toBeTypeOf('string')
  click('移除截图')
  expect(screen.queryByAltText(file.name)).toBeNull()
  click('提交反馈')
  await screen.findByText(/已提交/u)
  expect(cadDrawing.mock.calls[1]?.[0]).not.toHaveProperty('attachment')
  expect(cadDrawing.mock.calls[1]?.[0]).not.toMatchObject({ requestId })
})

it('keeps the last valid image after invalid selections, decode errors and read failures', async () => {
  render(<Report />)
  const text = await open()
  const { file } = await picture()
  fireEvent.paste(text, { clipboardData: { files: [], items: [{ kind: 'file', getAsFile: () => file }] } })
  await screen.findByAltText(file.name)
  fireEvent.paste(text, { clipboardData: { files: [], items: [{ kind: 'file', getAsFile: () => null }] } })
  expect(screen.getByText(/无法读取图片/u)).toBeDefined()
  fireEvent.paste(text, { clipboardData: { files: [file, file], items: [] } })
  expect(screen.getByText(/只能添加一张/u)).toBeDefined()
  select(new File([new Uint8Array(1024 * 1024 + 1)], '大图.png', { type: file.type }))
  expect(screen.getByText(/请选择 1 MiB/u)).toBeDefined()
  select(new File([file], '../x.png', { type: file.type }))
  await screen.findByText(/文件名须/u)
  select(new File([file], '伪装.jpg', { type: 'image/jpeg' }))
  await screen.findByText(/无法读取图片/u)
  select((await picture('高图.png', 4, 4097)).file)
  await screen.findByText(/4096/u)
  select(new File([file.slice(0, 16)], '截断.png', { type: file.type }))
  await screen.findByText(/无法读取图片/u)
  vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementationOnce(function (this: FileReader) {
    this.dispatchEvent(new ProgressEvent('error'))
  })
  select(file)
  await screen.findByText(/无法读取图片/u)
  expect(screen.getByText('框选区域').hasAttribute('disabled')).toBe(false)
  expect(screen.getByAltText(file.name)).toBeDefined()
})

it('preserves concurrent typing and ignores replaced or late decodes even after returning to the same hole', async () => {
  const view = render(<Report />)
  const text = await open()
  const slow = Promise.withResolvers<Awaited<ReturnType<typeof decode>>>()
  decode.mockReturnValueOnce(slow.promise)
  select((await picture('旧图.png')).file)
  await waitFor(() => { expect(decode).toHaveBeenCalledTimes(1) })
  fireEvent.change(text, { target: { value: '新说明' } })
  expect(screen.getByText('提交反馈').hasAttribute('disabled')).toBe(true)
  select((await picture('新图.png')).file)
  fireEvent.change(text, { target: { value: '最终说明' } })
  await screen.findByAltText('新图.png')
  await act(async () => { slow.resolve({ naturalWidth: 1, naturalHeight: 1 }) })
  expect(screen.getByDisplayValue('最终说明')).toBeDefined()
  const late = Promise.withResolvers<Awaited<ReturnType<typeof decode>>>()
  decode.mockReturnValueOnce(late.promise)
  select((await picture('迟到.png')).file)
  await waitFor(() => { expect(decode).toHaveBeenCalledTimes(3) })
  view.rerender(<Report target={{ ...first, featureId: flangeInstanceId(1, 4), hole: 2 }} />)
  await screen.findByRole('button', { name: '反馈此孔' })
  await open()
  view.rerender(<Report target={next} />)
  await screen.findByRole('button', { name: '反馈此孔' })
  view.rerender(<Report />)
  await open('继续反馈')
  await act(async () => { late.resolve({ naturalWidth: 1, naturalHeight: 1 }) })
  expect(screen.getByAltText('新图.png')).toBeDefined()
})

it('reports storage failures independently from a ticket and keeps the live screenshot available', async () => {
  await reportWithImage()
  vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new DOMException('full', 'QuotaExceededError') })
  click('暂存并返回')
  expect((await screen.findByText(/草稿未写入本地/u)).closest('[role="alert"]')?.parentElement).toBe(document.body)
  fireEvent.change(await open('继续反馈'), { target: { value: '已附图' } })
  expect(screen.getByAltText('示例.png')).toBeDefined()
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(() => { throw new Error('denied') })
  cadDrawing.mockResolvedValueOnce({ ticket })
  click('提交反馈')
  await screen.findByText(/已提交/u)
  expect(screen.getByText(/未能清除本地草稿/u)).toBeDefined()
  expect(screen.queryByText('重试')).toBeNull()
})

it('reports unreadable drafts without erasing them on cancel', async () => {
  const { view } = await reportWithImage()
  click('暂存并返回')
  view.unmount()
  vi.spyOn(Storage.prototype, 'getItem').mockImplementationOnce(() => { throw new Error('denied') })
  render(<Report />)
  await open()
  expect(screen.getByText(/无法读取本地草稿/u)).toBeDefined()
  click('取消')
  expect(localStorage.length).toBe(1)
})
