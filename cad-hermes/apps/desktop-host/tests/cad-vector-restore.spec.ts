import { Context } from '@deepseek-ai/cordis'
import type { AttachmentId, FileAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import { ToolArgsError, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { assert, expect, it, onTestFinished, vi } from 'vitest'
import { requestLocalCad } from '../src/cad-local-request.ts'
import { registerCadVectorRestore, selectDrawingPdf, vectorSummary } from '../src/cad-vector-restore.ts'

vi.mock('../src/cad-local-request.ts', () => ({ requestLocalCad: vi.fn() }))

const first: FileAttachmentRef = { name: 'first.pdf', attachmentId: brandString<AttachmentId>(`sha256:${'11111111'.repeat(8)}`), bytes: 100 }
const second: FileAttachmentRef = { name: 'second.pdf', attachmentId: brandString<AttachmentId>(`sha256:${'22222222'.repeat(8)}`), bytes: 200 }

it('reports actual measurements and keeps paper-scale drawings separate', () => {
  const report = { modelEntities: 3328, dimensionsMm: [18, 280, 18] }
  expect(vectorSummary(report, true)).toContain('3328 个图元。已核对 3 处间距（280、18 mm）')
  const paper = { modelEntities: 82, dimensionsMm: [] }
  expect(vectorSummary(paper, false)).toContain('82 个图元。按 PDF 纸面比例还原')
  expect(() => vectorSummary(paper, true)).toThrow('缺少尺寸回读数据')
})

function session(events: unknown[]) {
  return { readEvents: async () => events } as never
}

function upload(file: FileAttachmentRef) {
  return { type: 'user/message', data: { content: [{ type: 'file', attachment: file }] } }
}

it('selects only a unique PDF from the current turn unless the user identifies a historical file', async () => {
  const current = session([{ type: 'turn/start' }, upload(first), { type: 'turn/start' }, upload(second)])
  await expect(selectDrawingPdf(current)).resolves.toBe(second)
  await expect(selectDrawingPdf(current, 'first.pdf')).resolves.toBe(first)
  await expect(selectDrawingPdf(current, undefined, '22222222')).resolves.toBe(second)
})

it('rejects missing and ambiguous current-turn PDFs instead of choosing older uploads', async () => {
  const withoutCurrentPdf = session([{ type: 'turn/start' }, upload(first), { type: 'turn/start' }])
  await expect(selectDrawingPdf(withoutCurrentPdf)).rejects.toThrow(ToolArgsError)

  const ambiguous = session([{ type: 'turn/start' }, upload(first), upload(second)])
  await expect(selectDrawingPdf(ambiguous)).rejects.toThrow(ToolArgsError)
})

it('requires the user-provided filename to identify the intended historical PDF', async () => {
  const previousAndCurrent = session([{ type: 'turn/start' }, upload(first), { type: 'turn/start' }, upload(second)])
  await expect(selectDrawingPdf(previousAndCurrent, 'missing.pdf')).rejects.toThrow(ToolArgsError)
})

const mib = 1024 * 1024

async function restore(bytes: number, maxInputBytes?: number, disabled = false) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const registered = Promise.withResolvers<ToolDefinition>()
  ctx.provide('tools', {
    register(tool: ToolDefinition) {
      registered.resolve(tool)
      return () => {}
    },
  } as never)
  ctx.provide('attachments', {} as never)
  ctx.provide('workspaceFiles', {} as never)
  if (maxInputBytes !== undefined) {
    const office = { options: { id: 'office-kit' }, disabled, fiber: { effectiveConfig: { maxInputBytes } } }
    ctx.provide('loader', { entries: () => [office] } as never)
  }
  registerCadVectorRestore(ctx)
  const tool = await registered.promise
  const agent = { session: session([upload({ ...first, bytes })]) }
  return tool.execute({}, { agent, signal: new AbortController().signal } as never)
}

it.each([mib - 1, mib])('整页矢量还原接受 %i 字节，进入输出目录检查', async (bytes) => {
  vi.mocked(requestLocalCad).mockRejectedValueOnce(new Error('已进入输出目录检查'))
  await expect(restore(bytes)).rejects.toThrow('已进入输出目录检查')
})

it.each([
  [mib + 1, 50 * mib, true, true],
  [32 * mib, 50 * mib, true, true],
  [32 * mib + 1, 50 * mib, false, true],
  [50 * mib, 50 * mib, false, true],
  [50 * mib + 1, 50 * mib, false, false],
  [16 * mib, 16 * mib, true, true],
  [16 * mib + 1, 16 * mib, true, false],
  [32 * mib, 32 * mib, true, true],
  [32 * mib + 1, 32 * mib, false, false],
  [60 * mib, 60 * mib, false, true],
  [60 * mib + 1, 60 * mib, false, false],
] as const)('超限 PDF 按文件大小 %i 和逐页识读上限 %s 提示可用操作', async (bytes, limit, balloon, read) => {
  vi.mocked(requestLocalCad).mockClear()
  const error: unknown = await restore(bytes, limit).catch((reason: unknown) => reason)
  assert(error instanceof ToolArgsError)
  const message = error.violations[0]!
  expect(message).toContain('超过整页矢量还原的 1 MiB 上限')
  expect(message).toContain('按页拆分')
  expect(message.includes('原图标泡')).toBe(balloon)
  expect(message.includes('halv_read_cad_pdf')).toBe(read)
  expect(requestLocalCad).not.toHaveBeenCalled()
})

it('逐页识读配置缺失或组件停用时只提示仍可用的操作', async () => {
  await expect(restore(mib + 1)).rejects.toThrow('原图标泡。如需还原，请按页拆分')
  await expect(restore(32 * mib + 1, 50 * mib, true)).rejects.toThrow('1 MiB 上限。如需还原，请按页拆分')
})
