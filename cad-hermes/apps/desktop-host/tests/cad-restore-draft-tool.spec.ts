import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
vi.mock('../src/cad-local-request.ts', () => ({ requestLocalCad: vi.fn(async () => '识别稿已保存。') }))
import { requestLocalCad } from '../src/cad-local-request.ts'
import { registerCadRestoreDraftTool, restoreDraftPages, selectRestoreDraftSource } from '../src/cad-restore-draft-tool.ts'

const pdf = { name: 'drawing.pdf', attachmentId: `sha256:${'a'.repeat(64)}`, bytes: 100 }
const photo = { name: 'drawing.jpeg', attachmentId: `sha256:${'b'.repeat(64)}`, bytes: 200,
  mediaType: 'image/jpeg', width: 600, height: 400 }

function events(rows: unknown[]) {
  return rows as SessionEvent[]
}

function upload(type: 'file' | 'image', attachment: typeof pdf | typeof photo) {
  return { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type, attachment }] } }
}

describe('CAD recognition source', () => {
  it('passes the selected image metadata and real source sequence through the registered tool entry', async () => {
    const ctx = new Context()
    const register = vi.fn((_tool: ToolDefinition) => () => {})
    ctx.provide('tools', { register } as never)
    ctx.provide('attachments', { async readImage() { return { ref: photo, data: Buffer.from('fixture') } } } as never)
    registerCadRestoreDraftTool(ctx)
    const tool = register.mock.calls[0]![0]
    const current = { id: 'session-one', readEvents: vi.fn(async () => [{ ...upload('image', photo), seq: 42 }]) }
    const exec = { agent: { session: current, ctx: { get: () => ({ resolve: () => ({ mode: 'writable' }) }) } },
      signal: new AbortController().signal } as never
    await expect(tool.execute({ input: JSON.stringify({ pages: [1], units: 'unknown', entities: [
      { id: 'line', pageId: '1', geometry: { type: 'line', start: [0, 0], end: [10, 10] },
        sourceRegion: { pageId: '1', bounds: [0, 0, 11, 11] }, confidence: 0.9 },
    ], dimensions: [] }) }, exec)).resolves.toBe('识别稿已保存。')
    const call = vi.mocked(requestLocalCad).mock.calls.at(-1)!
    expect(current.readEvents).toHaveBeenCalledOnce()
    const input: unknown = JSON.parse(call[0])
    expect(input).toMatchObject({ sourceEventSeq: 42, recognition: {
      sourceFiles: [{ attachmentId: photo.attachmentId, bytes: photo.bytes, format: 'jpeg' }],
      pages: [{ id: '1', width: photo.width, height: photo.height }],
    }, pageImages: [{ pageId: '1', data: Buffer.from('fixture').toString('base64') }] })
    expect(call[2]).toBe('session-one')
    expect(call[3]).toBe('restore-draft')
  })
  it('uses the actual image pixel dimensions from the selected conversation attachment', () => {
    const current = events([upload('file', pdf), { type: 'turn/start' }, upload('image', photo)])
    const source = selectRestoreDraftSource(current)
    expect(source).toEqual({ format: 'jpeg', ref: photo })
    expect(restoreDraftPages(current, source)).toEqual([{ page: 1, width: 600, height: 400, image: photo }])
  })

  it('requires an explicit choice when there are multiple candidate drawings', () => {
    const current = events([upload('file', pdf), upload('image', photo)])
    expect(() => selectRestoreDraftSource(current)).toThrow('唯一一份 PDF 或图片')
    expect(selectRestoreDraftSource(current, 'drawing.pdf')).toEqual({ format: 'pdf', ref: pdf })
  })

  it('excludes synthetic messages from the attachment candidates', () => {
    const synthetic = { type: 'user/message', data: { source: { kind: 'ptc-mode' }, content: [{ type: 'image', attachment: photo }] } }
    expect(selectRestoreDraftSource(events([upload('file', pdf), synthetic]))).toEqual({ format: 'pdf', ref: pdf })
  })

  it('accepts rendered PDF page sizes only from the named tool and matching attachment', () => {
    const call = (callId: string, name: string) => ({ type: 'tool/call', data: { callId, name } })
    const result = (toolCallId: string, sourceAttachmentId: string, page: number) => ({ type: 'tool/result', data: {
      message: { toolCallId }, meta: { sourceAttachmentId, pages: [{ page, width: 900, height: 600 }] },
    } })
    const current = events([upload('file', pdf),
      call('other-tool', 'halv_prepare_cad_restore'), result('other-tool', pdf.attachmentId, 4),
      call('other-file', 'halv_read_cad_pdf'), result('other-file', photo.attachmentId, 3),
      call('read-pdf', 'halv_read_cad_pdf'), result('read-pdf', pdf.attachmentId, 2),
      { type: 'tool/ptc-dispatch', data: { name: 'halv_read_cad_pdf', isError: false, meta: result('nested', pdf.attachmentId, 1).data.meta } },
    ])
    expect(restoreDraftPages(current, selectRestoreDraftSource(current))).toEqual([
      { page: 1, width: 900, height: 600 }, { page: 2, width: 900, height: 600 },
    ])
  })
})
