import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { FileAttachmentRef, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { AttachmentId } from '@deepseek-ai/dsh-attachment/types'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { brandString } from '@deepseek-ai/dsh-brand'
import { expect, it, onTestFinished, vi } from 'vitest'
import FileUploads from '../src/index.ts'

function harness() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const agent: Agent = { id: brandString<SessionId>('upload'), session: { header: {} } } as never
  const file: FileAttachmentRef = { attachmentId: brandString<AttachmentId>(`sha256:${'a'.repeat(64)}`), name: 'notes.pdf', bytes: 1 }
  const image: ImageAttachmentRef = { ...file, mediaType: 'image/png', width: 1, height: 1 }
  ctx.provide('agents', { get: () => agent } as never)
  ctx.provide('commands', { registerFileReceiptResolver: () => () => {} } as never)
  ctx.provide('connection', { fetch: { register: () => () => {} } } as never)
  ctx.provide('attachments', {
    admitEncodedFile: async () => file, saveFileStream: async () => file, saveImages: async () => [image],
    imageLimits: { mediaTypes: ['image/png'], maxImageBytes: 10, maxMessageImageBytes: 10 },
  } as never)
  return { ctx, agent, file, image, uploads: new FileUploads(ctx) }
}

async function* bytes(): AsyncIterable<Uint8Array> { yield Uint8Array.of(1) }

it('waits for storage listeners before issuing an upload receipt', async () => {
  const { ctx, uploads, agent } = harness()
  const pending = Promise.withResolvers<undefined>()
  const stored = vi.fn(async () => pending.promise)
  ctx.on('file-upload/stored', stored)
  let completed = false
  const uploading = uploads.upload(agent, { data: 'AQ==' }, new AbortController().signal)
    .then((value) => { completed = true; return value })
  await vi.waitFor(() => { expect(stored).toHaveBeenCalledOnce() })
  expect(completed).toBe(false)
  pending.resolve(undefined)
  const receipt = await uploading
  expect(uploads.resolve(agent, receipt.receiptId)).toBeDefined()
})

it('rejects storage listener failures for encoded files, streams, and images', async () => {
  const { ctx, uploads, agent } = harness()
  ctx.on('file-upload/stored', async () => { throw new Error('cloud unavailable') })
  await expect(uploads.upload(agent, { data: 'AQ==' }, new AbortController().signal)).rejects.toThrow('cloud unavailable')
  await expect(uploads.uploadStream({ sessionId: agent.id, data: bytes() })).rejects.toThrow('cloud unavailable')
  await expect(uploads.uploadImageStream({ sessionId: agent.id, data: bytes(), mediaType: 'image/png' }))
    .rejects.toThrow('cloud unavailable')
})

it('rechecks cancellation after listeners finish and allows retries', async () => {
  const { ctx, uploads, agent } = harness()
  const controller = new AbortController()
  const dispose = ctx.on('file-upload/stored', async () => { controller.abort(new Error('cancelled')) })
  await expect(uploads.upload(agent, { data: 'AQ==' }, controller.signal)).rejects.toThrow('cancelled')
  dispose()
  const receipt = await uploads.upload(agent, { data: 'AQ==' }, new AbortController().signal)
  expect(uploads.resolve(agent, receipt.receiptId)).toBeDefined()
})
