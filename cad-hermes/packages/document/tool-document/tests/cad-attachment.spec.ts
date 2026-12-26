import { Context } from '@deepseek-ai/cordis'
import type { AttachmentId, FileAttachmentRef, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import { registerCadAttachment } from '../src/cad-attachment.ts'

const first: FileAttachmentRef = { name: 'first.pdf', attachmentId: brandString<AttachmentId>(`sha256:${'11111111'.repeat(8)}`), bytes: 3 }
const second: FileAttachmentRef = { name: 'second.pdf', attachmentId: brandString<AttachmentId>(`sha256:${'22222222'.repeat(8)}`), bytes: 3 }
const images: ImageAttachmentRef[] = Array.from({ length: 4 }, (_, index) => ({
  attachmentId: brandString<AttachmentId>(`sha256:${String(index + 3).repeat(64)}`), mediaType: 'image/png', bytes: 3, width: 1, height: 1,
}))

function upload(file: FileAttachmentRef) {
  return { type: 'user/message', data: { content: [{ type: 'file', attachment: file }] } }
}

function setup(events: unknown[], pageCount = 4) {
  const ctx = new Context()
  const register = vi.fn((_tool: ToolDefinition) => () => {})
  const renderImages = vi.fn(async (request: { pages?: readonly number[]; source: { read: (signal: AbortSignal, maxBytes: number) => Promise<unknown> } }) => {
    await request.source.read(new AbortController().signal, 1000)
    if (request.pages?.some(page => page > pageCount)) throw new Error('requested page is outside the PDF')
    return { images: (request.pages ?? [1]).map(page => ({ png: Buffer.from(`page-${page}`), width: 1, height: 1, page })), pageCount }
  })
  const readFileStream = vi.fn(async function* () { yield Buffer.from('pdf') })
  const saveImages = vi.fn(async (input: readonly { name: string }[]) => input.map((_value, index) => images[index]!))
  const resolveModelInfo = vi.fn(async (): Promise<{ inputModalities: ('text' | 'image')[] }> => ({ inputModalities: ['text', 'image'] }))
  ctx.provide('tools', { register } as never)
  ctx.provide('attachments', {
    imageLimits: { maxImageDimension: 100, maxImagePixels: 1000, maxImageBytes: 1000,
      maxImagesPerMessage: 4, maxMessageImageBytes: 2000 },
    readFileStream, saveImages,
  } as never)
  ctx.provide('officeKit', { renderImages } as never)
  ctx.provide('llm', { resolveModelInfo } as never)
  registerCadAttachment(ctx)
  const tool = register.mock.calls[0]![0]
  const exec = { agent: { options: { provider: 'test', model: 'vision' }, session: {
    id: 'pdf-session', snapshotEvents: () => events, requestHeader: () => undefined,
  } }, signal: new AbortController().signal } as never
  return { tool, exec, renderImages, readFileStream, saveImages, resolveModelInfo }
}

it('reads the sole current-turn PDF page without arguments and can resolve a named history file', async () => {
  const { tool, exec, readFileStream, renderImages } = setup([
    { type: 'turn/start' }, upload(first), { type: 'turn/start' }, upload(second),
  ], 1)

  await expect(tool.execute({}, exec)).resolves.toMatchObject({
    label: 'second.pdf 第 1 页，共 1 页。按图纸标注读取尺寸。',
    sourceAttachmentId: second.attachmentId, page: 1,
    image: { attachmentId: images[0]!.attachmentId },
  })
  await expect(tool.execute({ name: 'first.pdf' }, exec)).resolves.toMatchObject({
    label: 'first.pdf 第 1 页，共 1 页。按图纸标注读取尺寸。',
  })
  expect(readFileStream).toHaveBeenNthCalledWith(1, second, expect.any(AbortSignal))
  expect(readFileStream).toHaveBeenNthCalledWith(2, first, expect.any(AbortSignal))
  expect(renderImages).toHaveBeenNthCalledWith(1, expect.objectContaining({ pages: [1], maxImages: 1 }), expect.any(AbortSignal))
})

it('stops before rendering when the selected model cannot read images', async () => {
  const { tool, exec, resolveModelInfo, renderImages } = setup([upload(first)])
  resolveModelInfo.mockResolvedValueOnce({ inputModalities: ['text'] })
  await expect(tool.execute({}, exec)).rejects.toThrow('当前模型不支持图片识读')
  expect(renderImages).not.toHaveBeenCalled()
})

it('renders and returns selected pages together in the requested order', async () => {
  const { tool, exec, renderImages, saveImages } = setup([
    { type: 'turn/start' }, upload(second),
  ])

  const imageSchema = z.object({ attachmentId: z.string(), mediaType: z.string(), bytes: z.number(), width: z.number(), height: z.number() })
  const result = z.object({ label: z.string(), sourceAttachmentId: z.string(), page: z.number(), image: imageSchema,
    images: z.array(imageSchema.extend({ page: z.number() })) }).parse(await tool.execute({ pages: [3, 1, 4] }, exec))

  expect(result.label).toBe('second.pdf 已读取 第 3 页、第 1 页、第 4 页，共 4 页。按图纸标注读取尺寸。')
  expect(result.images.map((image: { page: number }) => image.page)).toEqual([3, 1, 4])
  expect(tool.output.presentationMeta?.({ pages: [3, 1, 4] }, result)).toMatchObject({
    sourceAttachmentId: second.attachmentId,
    pages: [{ page: 3, width: 1, height: 1 }, { page: 1, width: 1, height: 1 }, { page: 4, width: 1, height: 1 }],
  })
  expect(renderImages).toHaveBeenCalledWith(expect.objectContaining({ pages: [3, 1, 4], maxImages: 3 }), expect.any(AbortSignal))
  expect(saveImages).toHaveBeenCalledWith([
    { name: 'page-3.png', data: Buffer.from('page-3'), mediaType: 'image/png' },
    { name: 'page-1.png', data: Buffer.from('page-1'), mediaType: 'image/png' },
    { name: 'page-4.png', data: Buffer.from('page-4'), mediaType: 'image/png' },
  ])
})

it.each([
  ['empty selection', []],
  ['one selected page', [1]],
  ['too many pages', [1, 2, 3, 4, 5]],
  ['duplicate page', [1, 2, 2]],
  ['non-positive page', [0, 2]],
])('rejects invalid multi-page selection: %s', async (_label, pages) => {
  const { tool, exec, renderImages } = setup([{ type: 'turn/start' }, upload(second)])

  await expect(tool.execute({ pages }, exec)).rejects.toThrow('批量读取需提供')
  expect(renderImages).not.toHaveBeenCalled()
})

it('tool schema rejects non-integer page numbers before execution', async () => {
  const { tool, exec, renderImages } = setup([{ type: 'turn/start' }, upload(second)])

  await expect(tool.execute({ pages: [1, 2.5] }, exec)).rejects.toThrow('pages[1]')
  expect(renderImages).not.toHaveBeenCalled()
})

it('rejects a page range that exceeds the PDF page count', async () => {
  const { tool, exec, renderImages } = setup([{ type: 'turn/start' }, upload(second)], 2)

  await expect(tool.execute({ pages: [1, 3] }, exec)).rejects.toThrow()
  expect(renderImages).toHaveBeenCalledOnce()
})

it('rejects a partial rendered batch instead of returning incomplete pages', async () => {
  const { tool, exec, renderImages } = setup([{ type: 'turn/start' }, upload(second)])
  renderImages.mockImplementationOnce(async (request) => ({
    images: [{ png: Buffer.from('page-1'), width: 1, height: 1, page: request.pages![0]! }], pageCount: 4,
  }))

  await expect(tool.execute({ pages: [1, 2] }, exec)).rejects.toThrow('未返回全部请求的 PDF 页面。')
})
