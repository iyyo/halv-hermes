/** Exercise desktop image receipts, committed turns and JSONL replay through Main's history parser. */
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import { crc32 } from 'node:zlib'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import LocalAttachmentStore from '@deepseek-ai/dsh-attachment-local'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import FileUploads, { type FileUploadReceiptId } from '@deepseek-ai/dsh-client-file-upload'
import { apply as installUploadClient } from '@deepseek-ai/dsh-client-file-upload/client'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { expect, it, onTestFinished, vi } from 'vitest'
import { CadHistoryChannel } from '../../desktop/src/cad-history-channel.ts'
import { installCadHistory, readCadHistory } from '../src/cad-history.ts'
import { DraftAdapter } from './cad-draft-adapter.fixture.ts'

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNgZGIGAAAOAAeCcsnOAAAAAElFTkSuQmCC',
  'base64',
)

// Insert a checked PNG comment after IHDR so the upload crosses 1 MiB before normalization.
function commentedPng() {
  const chunk = Buffer.concat([Buffer.from('tEXtComment\0'), Buffer.alloc(1024 * 1024, 65)])
  const size = Buffer.alloc(4)
  size.writeUInt32BE(chunk.length - 4)
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(chunk))
  return Buffer.concat([png.subarray(0, 33), size, chunk, checksum, png.subarray(33)])
}

// Same 3 × 2 pixels, EXIF orientation 6. The comment segments change the source digest only.
function jpeg(comments: number) {
  const raster = Buffer.from(
    '/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/' +
    '2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/' +
    'KCj/wAARCAACAAMDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABP/' +
    'EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJ+ANEf/2Q==',
    'base64',
  )
  const orientation = Buffer.from('ffe1002245786966000049492a0008000000010012010300010000000600000000000000', 'hex')
  const comment = Buffer.concat([Buffer.from('fffeffff', 'hex'), Buffer.alloc(65533, 65)])
  return Buffer.concat([raster.subarray(0, 2), orientation, ...Array<Buffer>(comments).fill(comment), raster.subarray(2)])
}

const digest = (data: Buffer) => 'sha256:' + createHash('sha256').update(data).digest('hex')
const agentOptions = { provider: 'mock', model: 'mock' }
const sessionId = SessionId('cad-photo')

async function host() {
  const dshHome = await mkdtemp(join(tmpdir(), 'cad-images-'))
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await rm(dshHome, { recursive: true, force: true })
  })
  await ctx.plugin(JsonlPersistence, { root: join(dshHome, 'sessions'), compression: 'none' })
  await ctx.plugin(LocalAttachmentStore, { dshHome })
  await mountAgentLoopTestDependencies(ctx)
  ctx.llm.registerAdapter(['mock'], new DraftAdapter())
  await mountAgentLoopTestHarness(ctx)
  const register = vi.fn()
  ctx.provide('workspaceFiles', { hostFiles: { register } } as never)
  ctx.provide('commands', { registerFileReceiptResolver: () => () => {} } as never)
  const mount = vi.fn((_route: ConnectionFetchRoute) => async () => {})
  ctx.provide('connection', { fetch: { register: mount } } as never)
  const uploads = new FileUploads(ctx)
  const route = mount.mock.calls[0]![0]
  vi.stubGlobal('__DSH_FILE_UPLOAD__', {
    fetch(path: string, init: RequestInit) {
      const request = new Request(new URL(path, 'http://localhost/'), init)
      expect(request.method).toBe('POST')
      expect(request.url).toContain(route.path)
      return route.fetch(request)
    },
  })
  onTestFinished(() => { vi.unstubAllGlobals() })
  await ctx.plugin({ apply: installUploadClient })
  const client = ctx.fileUpload
  const dispose = ctx.effect(() => installCadHistory(ctx), 'test: desktop history')
  const channel = new CadHistoryChannel()
  const receive = channel.attach({
    connected: true, kill: vi.fn(),
    send(request) {
      if (!request || typeof request !== 'object' || !('sessionId' in request) || typeof request.sessionId !== 'string') return false
      void readCadHistory(ctx, SessionId(request.sessionId)).then(
        value => receive({ ...request, value }), () => receive({ ...request, value: null }),
      )
      return true
    },
  })
  const handle = await ctx.agents.create({ sessionId, agentOptions })
  async function upload(data: Buffer, mediaType: 'image/jpeg' | 'image/png', name?: string) {
    const result = await client.uploadImage(sessionId, new Blob([Uint8Array.from(data)]), mediaType, name)
    if (!result.ok) throw result.error
    return result.value
  }
  async function send(agent: Agent, ...receipts: { receiptId: FileUploadReceiptId }[]) {
    const parts = receipts.map(({ receiptId }) => {
      const part = uploads.resolve(agent, receiptId)
      if (!part) throw new Error('Missing upload receipt')
      return part
    })
    const content = await ctx.attachments.admitPromptContent(parts)
    agent.followup(createUserMessage({ content, source: { kind: 'user' } }))
    await agent.whenIdle()
  }
  return { ctx, handle, client, uploads, channel, upload, send, register, dispose }
}

it('keeps PNG and EXIF JPEG originals distinct from normalized prompts across live, cold and resumed history', async () => {
  const { ctx, handle, channel, upload, send, register, uploads } = await host()
  const large = jpeg(16)
  const small = jpeg(0)
  expect(large.byteLength).toBeGreaterThan(1024 * 1024)
  expect(small.byteLength).toBeLessThan(1024 * 1024)
  const first = await upload(png, 'image/png', '阀体.PNG')
  const second = await upload(large, 'image/jpeg', '端面.JPEG')
  const third = await upload(small, 'image/jpeg', '端面.JPEG')
  expect(second.image).toMatchObject({ width: 2, height: 3, attachmentId: third.image.attachmentId })
  expect(second.image.attachmentId).not.toBe(digest(large))
  expect(second.image).not.toHaveProperty('originalFile')
  expect((await channel.read(sessionId)).uploads).toEqual([])
  expect(register).not.toHaveBeenCalled()
  const other = await ctx.agents.create({ sessionId: SessionId('other'), agentOptions })
  expect(uploads.resolve(other.agent, second.receiptId)).toBeUndefined()
  await send(handle.agent, first, second)
  await send(handle.agent, third)
  const live = await channel.read(sessionId)
  expect(live.uploads.map(item => item.imageSource)).toEqual(['original', 'original', 'original'])
  expect(live.uploads.map(({ turn, name, id }) => [turn, name, id])).toEqual([
    [1, '阀体.PNG', digest(png)], [1, '端面.JPEG', digest(large)], [2, '端面.JPEG', digest(small)],
  ])
  const originals = [png, large, small]
  for (const [index, row] of live.uploads.entries()) {
    expect(isAbsolute(row.path)).toBe(true)
    expect(basename(row.path)).toBe(row.name)
    expect((await readFile(row.path)).equals(originals[index]!)).toBe(true)
    expect(register).toHaveBeenCalledWith(row.path)
  }
  expect((await channel.read(other.agent.id)).uploads).toEqual([])
  await ctx.sessions.flush(handle.agent.session)
  await handle.dispose()
  expect(ctx.sessions.get(sessionId)).toBeUndefined()
  expect(await channel.read(sessionId)).toEqual(live)
  const reopened = await ctx.agents.resume({ resumeSessionId: sessionId, agentOptions })
  expect(await channel.read(sessionId)).toEqual(live)
  const largePng = commentedPng()
  const fourth = await upload(largePng, 'image/png')
  expect(fourth.image.attachmentId).not.toBe(digest(largePng))
  await send(reopened.agent, fourth)
  const last = (await channel.read(sessionId)).uploads.at(-1)!
  expect(last).toMatchObject({ turn: 3, name: '图片.png', id: digest(largePng), imageSource: 'original' })
  expect((await readFile(last.path)).equals(largePng)).toBe(true)
})

it('retains only validated sources and keeps legacy image previews when retention is absent', async () => {
  const { ctx, handle, client, channel, upload, send, dispose } = await host()
  const save = vi.spyOn(ctx.attachments, 'saveFile')
  await expect(upload(png, 'image/jpeg', 'fake.jpg')).rejects.toThrow()
  expect(save).not.toHaveBeenCalled()
  save.mockRejectedValueOnce(new Error('source unavailable'))
  await expect(upload(png, 'image/png', 'test.png')).rejects.toThrow('source unavailable')
  expect((await channel.read(sessionId)).uploads).toEqual([])
  await dispose()
  const legacy = await upload(jpeg(0), 'image/jpeg', 'test.jpg')
  const unchanged = await upload(png, 'image/png', 'test.png')
  ctx.effect(() => installCadHistory(ctx), 'test: reopen desktop history')
  const file = await client.upload(sessionId, new Blob([png]), 'test.png')
  if (!file.ok) throw file.error
  await send(handle.agent, legacy, unchanged, file.value)
  const live = await channel.read(sessionId)
  expect(live.uploads).toEqual([
    { turn: 1, name: 'test.jpg', id: legacy.image.attachmentId, path: ctx.attachments.imageHostPath(legacy.image), imageSource: 'preview' },
    { turn: 1, name: 'test.png', id: digest(png), path: ctx.attachments.imageHostPath(unchanged.image), imageSource: 'preview' },
    { turn: 1, name: 'test.png', id: digest(png), path: ctx.attachments.fileHostPath(file.value.file), imageSource: 'original' },
  ])
  expect(legacy.image.attachmentId).not.toBe(digest(jpeg(0)))
  await ctx.sessions.flush(handle.agent.session)
  await handle.dispose()
  expect(await channel.read(sessionId)).toEqual(live)
})
