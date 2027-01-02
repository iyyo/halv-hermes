import type { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import { expect, it, vi } from 'vitest'
import { conversation } from './cad-draft-conversation.fixture.ts'
import { manifest } from './cad-draft-adapter.fixture.ts'
import { requestLocalCad } from '../src/cad-local-request.ts'

const digest = 'a'.repeat(64)
const pdfDigest = 'b'.repeat(64)
function file(name: string, hash: string) {
  const attachmentId = brandString<AttachmentId>('sha256:' + hash)
  return { type: 'file' as const, attachment: { name, bytes: 1024, attachmentId } }
}
const dwg = file('连接端.dwg', digest)
const text = (value: string) => ({ type: 'text' as const, text: value })
const receipt = { panel: 'balloons', dimensions: 4, conflicts: 0, pending: 0, views: 0, incomplete: false, connectionDraft: true }

function expectGuide(message: string) {
  expect(message).toContain('原图审阅 → 从连接端新建法兰')
  expect(message).toContain('选「其他直径」时填写实际中心孔直径')
  expect(message).toContain('确认均布通孔并生成首版')
  expect(message).toMatch(/先确认 D2.*中心孔直径.*首孔.*编号方向.*生成独立参数化首版后再改孔/u)
  expect(message).toContain('只读审阅')
  expect(message).not.toMatch(/审阅未完成|已生成|已改孔|已完成改动|法兰端视图重建|回到原会话/u)
}

it.each([
  ['孔数改为6', undefined],
  ['G2孔数改为6', 'G2'],
  ['第二组孔数改为6', '第2组'],
] as const)('连接端回执只引导确认首版，保留改孔意图：%s', async (command, target) => {
  const { submit, saved, sessionId } = await conversation()
  const ipc = vi.mocked(requestLocalCad)
  ipc.mockResolvedValueOnce('null').mockResolvedValueOnce(JSON.stringify(receipt))
  const result = await submit([dwg, text(command)], manifest({ flange: { holeCount: 6 } }))
  expectGuide(result.reminder)
  expect(result.reminder).toContain('生成气泡图')
  if (target) expect(result.reminder).toContain(`用户指定“${target}”。连接端仅支持单圈孔`)
  else expect(result.reminder).not.toContain('用户指定')
  expect(ipc).toHaveBeenNthCalledWith(2, JSON.stringify({ digest, change: { holeCount: 6 }, target }),
    expect.any(AbortSignal), sessionId, 'review-upload')
  expect(ipc).toHaveBeenCalledTimes(2)
  expect(saved.size).toBe(0)
})

it('连接端单独提供新建入口时，保留 G2 意图并提醒核对单圈孔', async () => {
  const { submit } = await conversation()
  vi.mocked(requestLocalCad).mockResolvedValueOnce('null').mockResolvedValueOnce(JSON.stringify({ ...receipt, panel: 'none' }))
  const result = await submit([dwg, text('G2孔径改为8')])
  expectGuide(result.reminder)
  expect(result.reminder).toMatch(/G2.*单圈.*禁止自动套用/u)
  expect(result.reminder).not.toMatch(/生成气泡图|证据不足/u)
})

it.each(['pair', 'balloons'])('双图核对保留图签引导，仅提示后续可新建独立首版：%s', async (panel) => {
  const { submit, saved, sessionId } = await conversation()
  const ipc = vi.mocked(requestLocalCad).mockResolvedValueOnce(JSON.stringify({ ...receipt, panel }))
  const result = await submit([dwg, file('连接端.pdf', pdfDigest), text('核对两份图纸')])
  expectGuide(result.reminder)
  expect(result.reminder).toContain('核对图号、版次和尺寸')
  expect(ipc).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ digest, pdfDigest }), expect.any(AbortSignal), sessionId, 'review-upload')
  expect(saved.size).toBe(0)
})

it.each([
  { connectionDraft: false }, { connectionDraft: 'true' }, { connectionDraft: { path: 'private.dwg' } },
  { incomplete: true }, { panel: 'dimensions', pending: 1 }, { panel: 'views', views: 1 },
  { panel: 'flange', canRebuild: true }, { panel: 'none', conflicts: 1 },
])('拒绝非法或矛盾的连接端回执 %#', async (invalid) => {
  const { submit } = await conversation()
  vi.mocked(requestLocalCad).mockResolvedValueOnce('null').mockResolvedValueOnce(JSON.stringify({ ...receipt, ...invalid }))
  const result = await submit([dwg, text('孔径改为20')])
  expect(result.reminder).toContain('审阅未完成')
  expect(result.reminder).not.toMatch(/从连接端新建法兰|private/u)
})
