import { Context } from '@deepseek-ai/cordis'
import type { FileAttachmentRef, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { expect, it, vi } from 'vitest'
import { registerCadAttachment } from '../src/cad-attachment.ts'

const first: FileAttachmentRef = { name: 'first.pdf', attachmentId: `sha256:${'11111111'.repeat(8)}`, bytes: 3 }
const second: FileAttachmentRef = { name: 'second.pdf', attachmentId: `sha256:${'22222222'.repeat(8)}`, bytes: 3 }
const image: ImageAttachmentRef = {
  attachmentId: `sha256:${'33333333'.repeat(8)}`, mediaType: 'image/png', bytes: 3, width: 1, height: 1,
}

function upload(file: FileAttachmentRef) {
  return { type: 'user/message', data: { content: [{ type: 'file', attachment: file }] } }
}

it('reads the sole current-turn PDF without arguments and can resolve an explicitly named history file', async () => {
  const ctx = new Context()
  const register = vi.fn((_tool: ToolDefinition) => () => {})
  const renderImages = vi.fn(async (request: { source: { read: (signal: AbortSignal, maxBytes: number) => Promise<unknown> } }) => {
    await request.source.read(new AbortController().signal, 1000)
    return { images: [{ png: Buffer.from('png'), width: 1, height: 1, page: 1 }], pageCount: 1 }
  })
  const readFileStream = vi.fn(async function* () { yield Buffer.from('pdf') })
  const saveImages = vi.fn(async () => [image])
  ctx.provide('tools', { register } as never)
  ctx.provide('attachments', {
    imageLimits: { maxImageDimension: 100, maxImagePixels: 1000, maxImageBytes: 1000, maxMessageImageBytes: 2000 },
    readFileStream, saveImages,
  } as never)
  ctx.provide('officeKit', { renderImages } as never)

  registerCadAttachment(ctx)
  const tool = register.mock.calls[0]![0]
  const events = [{ type: 'turn/start' }, upload(first), { type: 'turn/start' }, upload(second)]
  const exec = { agent: { session: { id: 'pdf-session', snapshotEvents: () => events } }, signal: new AbortController().signal } as never

  await expect(tool.execute({}, exec)).resolves.toMatchObject({ label: 'second.pdf 第 1 页，共 1 页。按图纸标注读取尺寸。' })
  await expect(tool.execute({ name: 'first.pdf' }, exec)).resolves.toMatchObject({ label: 'first.pdf 第 1 页，共 1 页。按图纸标注读取尺寸。' })
  expect(readFileStream).toHaveBeenNthCalledWith(1, second, expect.any(AbortSignal))
  expect(readFileStream).toHaveBeenNthCalledWith(2, first, expect.any(AbortSignal))
})
