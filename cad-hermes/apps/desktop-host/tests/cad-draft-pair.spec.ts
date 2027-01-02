import type { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { expect, it, vi } from 'vitest'
import { conversation } from './cad-draft-conversation.fixture.ts'
import { manifest } from './cad-draft-adapter.fixture.ts'
import { pairedReview } from '../src/cad-draft-pair.ts'
import { requestLocalCad } from '../src/cad-local-request.ts'

function file(name: string, hash: string) {
  const attachmentId = brandString<AttachmentId>('sha256:' + hash)
  return { type: 'file' as const, attachment: { name, attachmentId, bytes: 1024 } }
}
const digest = 'a'.repeat(64)
const pdfDigest = 'b'.repeat(64)
const drawing = file('产品图.dxf', digest)
const dwg = file('产品图.DWG', digest.toUpperCase())
const pdf = file('图签.pdf', pdfDigest)
const text = (value: string) => ({ type: 'text' as const, text: value })

it.each(['不要对比图纸', '对比图纸后改孔数为6', '生成对比图纸', '按图绘制法兰', '把孔数改为6', '还原 PDF',
  '不要生成气泡图', '帮我不要生成气泡图', '不要给这两份图纸标泡', '生成气泡图后改孔数为6',
  '把孔径改为20，再帮我生成气泡图', '给这两份图纸标泡并生成全剖', '如何生成气泡图？'])(
  '不把其他意图识别为配对审阅：%s', (command) => {
    expect(pairedReview([drawing, pdf, text(command)])).toBeUndefined()
  })

it('单附件和无 CAD 的附件保留原路由', () => {
  for (const files of [[drawing], [pdf], [file('示意.png', digest), pdf], [drawing, file('另图.dwg', pdfDigest)]]) {
    expect(pairedReview([...files, text('对比图纸')])).toBeUndefined()
    expect(pairedReview([...files, text('生成气泡图')])).toBeUndefined()
  }
})

it.each([
  ['生成气泡图', dwg, pdf],
  ['帮我生成气泡图', pdf, drawing],
  ['给这两份图纸标泡', drawing, pdf],
  ['请帮我 生成气泡图。', pdf, dwg],
] as const)('同轮标泡只读审阅，仅传原件双摘要并引导原图入口：%s', async (command, first, second) => {
  const { submit, saved, sessionId } = await conversation()
  const ipc = vi.mocked(requestLocalCad).mockResolvedValueOnce(JSON.stringify({
    panel: 'balloons', conflicts: 0, pending: 0, views: 0, dimensions: 4, incomplete: false, connectionDraft: true,
  }))
  const result = await submit([first, text(command), second], manifest({ flange: { holeCount: 6 } }))
  expect(ipc).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ digest, pdfDigest }),
    expect.any(AbortSignal), sessionId, 'review-upload')
  expect(result.reminder).toMatch(/只读审阅.*原图审阅.*生成气泡图.*测点/u)
  expect(result.reminder).not.toMatch(/已生成|已标泡|已核对|从连接端新建法兰|调用 halv_cad_draft/u)
  expect(saved.size).toBe(0)
})

it.each([
  [dwg, drawing, pdf], [drawing, pdf, pdf], [dwg, pdf, file('说明.png', 'c'.repeat(64))],
  [file('产品图.dwg', ''), pdf], [drawing, file('图签.pdf', '')], [dwg, file('图签.pdf', digest)],
])('标泡附件超量、摘要缺失或重复时只提示重选 %#', async (...files) => {
  const { submit, saved } = await conversation()
  const result = await submit([...files, text('生成气泡图')])
  expect(result.reminder).toContain('重新上传')
  expect(requestLocalCad).not.toHaveBeenCalled()
  expect(saved.size).toBe(0)
})

it.each([
  ['不要生成气泡图'], ['给这两份图纸标泡并生成全剖'], ['生成气泡图', '孔数改为6'],
])('否定或混合改图指令不触发标泡审阅 %#', async (...commands) => {
  const { submit, saved } = await conversation()
  const content = [dwg, pdf, ...commands.map(text)]
  expect(pairedReview(content)).toBeUndefined()
  const result = await submit(content)
  expect(result.reminder).not.toMatch(/原图审阅|生成气泡图/u)
  expect(requestLocalCad).not.toHaveBeenCalled()
  expect(saved.size).toBe(0)
})

it('未返回标泡依据时按实际审阅面板引导', async () => {
  const { submit } = await conversation()
  vi.mocked(requestLocalCad).mockResolvedValueOnce(JSON.stringify({
    panel: 'dimensions', conflicts: 1, pending: 1, views: 0, dimensions: 4, incomplete: false,
  }))
  const result = await submit([dwg, pdf, text('帮我生成气泡图')])
  expect(result.reminder).toContain('尺寸冲突确认')
  expect(result.reminder).not.toMatch(/已生成|生成气泡图|从连接端新建法兰/u)
})

it('同轮核对 DWG 与 PDF 后，下一轮改孔继承面板新建的连接端首版', async () => {
  const { submit, saved, sessionId } = await conversation()
  const ipc = vi.mocked(requestLocalCad)
  ipc.mockResolvedValueOnce(JSON.stringify({
    panel: 'balloons', conflicts: 0, pending: 0, views: 0, dimensions: 4, incomplete: false, connectionDraft: true,
  }))
  const reviewed = await submit([dwg, pdf, text('核对这两份图纸的图号、版次和尺寸')])
  expect(reviewed.reminder).toContain('从连接端新建法兰')
  expect(saved.size).toBe(0)
  const jobId = randomUUID()
  const recipe = { units: 'mm', outerDiameter: 210, boreDiameter: 100, pitchDiameter: 160, holeCount: 8,
    holeDiameter: 18, startAngleDegrees: 22.5, direction: 'clockwise' } as const
  const flange = { drawingId: randomUUID(), recipe }
  saved.set(jobId, { dwgPath: '首版.dwg', flange })
  ipc.mockResolvedValueOnce(JSON.stringify({ jobId, flange }))
  const result = await submit('再把孔数改为6', manifest({ flange: { parentId: jobId, holeCount: 6 } }))
  expect(ipc).toHaveBeenNthCalledWith(2, JSON.stringify({ digest, turn: 1, pdfDigest }),
    expect.any(AbortSignal), sessionId, 'review-parent')
  expect(result.reminder).toContain(jobId)
  expect(result.errors).toEqual([undefined])
  expect([...saved.values()].at(-1)?.flange).toEqual({ ...flange, parentId: jobId, recipe: { ...recipe, holeCount: 6 } })
})

it('配对核对和随后改孔均不能复用此前交付的法兰', async () => {
  const { submit, saved, sessionId } = await conversation()
  const flange = { units: 'mm', outerDiameter: 200, boreDiameter: 100, pitchDiameter: 150, holeCount: 4,
    holeDiameter: 18, startAngleDegrees: 0, direction: 'counterclockwise' }
  await submit('画法兰端视图，单位mm，外径200，内孔100，4×Ø18均布，PCD150，首孔0°，逆时针', manifest({ flange }))
  const [parentId] = saved.keys()
  expect(parentId).toBeTruthy()
  const ipc = vi.mocked(requestLocalCad)
  ipc.mockClear().mockResolvedValueOnce(JSON.stringify({
    panel: 'pair', conflicts: 0, pending: 0, views: 0, dimensions: 0, incomplete: false,
  }))
  const edit = manifest({ flange: { parentId, holeCount: 6 } })
  const reviewed = await submit([pdf, text('核对这两份图纸的图号、版次和尺寸'), drawing], edit)
  expect(reviewed.reminder).toContain('原图审阅')
  expect(reviewed.reminder).not.toContain(String(parentId))
  expect(ipc).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ digest, pdfDigest }),
    expect.any(AbortSignal), sessionId, 'review-upload')
  ipc.mockResolvedValueOnce('null')
  await submit('再把孔数改为6', edit)
  expect(ipc).toHaveBeenNthCalledWith(2, JSON.stringify({ digest, turn: 2, pdfDigest }),
    expect.any(AbortSignal), sessionId, 'review-parent')
  const blocked = await submit([drawing, pdf, text('把法兰孔数改为6')], edit)
  expect(blocked.reminder).toContain('只上传一份')
  expect(ipc).toHaveBeenCalledTimes(2)
  expect(saved.size).toBe(1)
})
