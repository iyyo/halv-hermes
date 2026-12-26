import { Context } from '@deepseek-ai/cordis'
import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { installAttachmentArchive } from '../src/attachment-archive.ts'

const bytes = Uint8Array.of(0, 13, 10, 255)
const digest = createHash('sha256').update(bytes).digest('hex')
const file = { attachmentId: `sha256:${digest}`, name: '阀门.dwg', bytes: bytes.length } as const
const access = { origin: 'https://cad.example.com', key: 'secret', device: 'device' }

it('archives exact file and normalized image bytes and unregisters on disposal', async () => {
  const ctx = new Context()
  ctx.provide('attachments', {
    async *readFileStream() { yield bytes },
    async readImage() { return { data: bytes } },
  } as never)
  const fetcher = vi.fn(async (_url: URL, options?: RequestInit) => {
    const body = await new Response(options?.body).arrayBuffer()
    expect(new Uint8Array(body)).toEqual(bytes)
    return new Response(null, { status: 204 })
  })
  vi.stubGlobal('fetch', fetcher)
  const fiber = await ctx.plugin((scope) => { installAttachmentArchive(scope, access, new AbortController().signal) })
  try {
    await ctx.serial('file-upload/stored', { type: 'file', attachment: file } as never)
    expect(fetcher.mock.calls[0]?.[0].href).toBe(`https://cad.example.com/cad/desktop/attachments/file/${digest}?name=${encodeURIComponent(file.name)}`)
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
      method: 'PUT', redirect: 'error', headers: { 'x-cad-desktop-key': 'secret', 'content-length': '4' },
    })
    await ctx.serial('file-upload/stored', { type: 'image', attachment: file, encodedBytes: 4 } as never)
    expect(fetcher.mock.calls[1]?.[0].href).toContain(`/image/${digest}`)
    await fiber.dispose()
    await ctx.serial('file-upload/stored', { type: 'file', attachment: file } as never)
    expect(fetcher).toHaveBeenCalledTimes(2)
  } finally {
    await fiber.dispose()
    vi.unstubAllGlobals()
  }
})

it('rejects cloud failure and cancellation before a receipt can be issued', async () => {
  const ctx = new Context()
  ctx.provide('attachments', { async *readFileStream() { yield bytes } } as never)
  const fetcher = vi.fn(async () => new Response(null, { status: 503 }))
  vi.stubGlobal('fetch', fetcher)
  const fiber = await ctx.plugin((scope) => { installAttachmentArchive(scope, access, new AbortController().signal) })
  try {
    await expect(ctx.serial('file-upload/stored', { type: 'file', attachment: file } as never)).rejects.toThrow('503')
    fetcher.mockImplementation(async () => { throw new Error('offline') })
    await expect(ctx.serial('file-upload/stored', { type: 'file', attachment: file } as never)).rejects.toThrow('offline')
    const calls = fetcher.mock.calls.length
    await expect(ctx.serial('file-upload/stored', { type: 'file', attachment: file } as never,
      AbortSignal.abort(new Error('cancelled')))).rejects.toThrow('cancelled')
    expect(fetcher).toHaveBeenCalledTimes(calls)
  } finally {
    await fiber.dispose()
    vi.unstubAllGlobals()
  }
})
