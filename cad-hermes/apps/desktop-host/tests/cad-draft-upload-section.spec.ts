import type { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { expect, it, vi } from 'vitest'
import { conversation } from './cad-draft-conversation.fixture.ts'
import { manifest } from './cad-draft-adapter.fixture.ts'
import { requestLocalCad } from '../src/cad-local-request.ts'
import { uploadedRevision } from '../src/cad-draft-upload.ts'
import { flangeChange } from '../../desktop/src/cad-precision-contract.ts'

const digest = 'ab12'.repeat(16)
const file = (name: string, hash = digest.toUpperCase()) => ({
  type: 'file' as const, attachment: { name, bytes: 100, attachmentId: brandString<AttachmentId>('sha256:' + hash) },
})
const dwg = file('原图.DWG')
const dxf = file('原图.dxf')
const text = (value: string) => ({ type: 'text' as const, text: value })
const section = '补厚度22.5mm，生成A-A全剖'
const success = { dimensions: 4, conflicts: 0, pending: 0, views: 0, incomplete: false, panel: 'flange', canRebuild: true }
const ipc = vi.mocked(requestLocalCad)
const recipe = { units: 'mm', outerDiameter: 200, boreDiameter: 60, holeCount: 4, holeDiameter: 12,
  pitchDiameter: 160, startAngleDegrees: 0, direction: 'counterclockwise' } as const

it.each([
  [dwg, section, 22.5],
  [dxf, '请把上传的 DXF 补厚度22.5 mm 出 A-A 全剖', 22.5],
  [dxf, '加个全剖，法兰厚度1.123456780毫米', 1.12345678],
] as const)('未匹配的附件只传全局厚度，不能直接出图 %#', async (attachment, command, thickness) => {
  const { submit, sessionId, saved } = await conversation()
  await submit('画法兰端视图，单位mm，外径200，内孔60，4×Ø12均布，PCD160，首孔0°，逆时针', manifest({ flange: recipe }))
  const [parentId] = saved.keys()
  expect(parentId).toBeTruthy()
  ipc.mockClear()
  if (attachment === dwg) ipc.mockResolvedValueOnce('null')
  ipc.mockResolvedValueOnce(JSON.stringify(success))
  const attempt = manifest({ flange: { parentId, holeCount: 4, thickness } })
  const result = await submit([attachment, text(command)], attempt, attempt)
  expect(flangeChange.parse({ thickness })).toEqual({ thickness })
  expect(ipc.mock.calls).toEqual([
    ...attachment === dwg ? [[digest, expect.any(AbortSignal), sessionId, 'match-flange']] : [],
    [JSON.stringify({ digest, change: { thickness } }), expect.any(AbortSignal), sessionId, 'review-upload'],
  ])
  expect(result.reminder).toContain('均布通孔')
  expect(result.reminder).toContain(String(thickness) + ' mm')
  expect(result.reminder).toContain('A-A 全剖')
  expect(result.reminder).not.toContain(String(parentId))
  expect(result.reminder).not.toMatch(/已生成|已核对|调用 halv_cad_draft/u)
  expect(saved.size).toBe(1)
})

it('匹配 DWG 父版后按原孔组和厚度改版，不进入外图审阅或孔组追问', async () => {
  const { submit, saved } = await conversation()
  const parentId = randomUUID()
  const additionalGroups = [{ id: 'g2', holeCount: 6, holeDiameter: 8, pitchDiameter: 110,
    startAngleDegrees: 30, direction: 'clockwise' as const }]
  const flange = { drawingId: randomUUID(), recipe: { ...recipe, additionalGroups } }
  saved.set(parentId, { dwgPath: 'old.dwg', flange })
  ipc.mockResolvedValueOnce(JSON.stringify({ jobId: parentId, flange }))
  const change = { parentId, holeCount: 4, thickness: 22.5, additionalGroups }
  const result = await submit([text(section), dwg], manifest({ flange: { ...change, thickness: 22 } }),
    manifest({ flange: { ...change, parentId: randomUUID() } }), manifest({ flange: change }))
  expect(result.errors).toEqual(['CAD_ROUTE_MISMATCH', 'CAD_ROUTE_MISMATCH', undefined])
  expect(result.reminder).not.toContain('回复组序号')
  expect([...saved.values()].at(-1)?.flange).toEqual({ ...flange, parentId, recipe: { ...flange.recipe, thickness: 22.5 } })
  await submit('第二组')
  expect(ipc).toHaveBeenCalledTimes(2)
})

it.each([
  [dwg, '补一张A-A全剖'],
  [dxf, '生成全剖'],
  [dwg, '画A-A全剖'],
  [dxf, '请帮我给这张法兰补一张 A-A 全剖。'],
] as const)('缺厚度只送全剖意图，等待面板确认：%s %s', async (attachment, command) => {
  const { submit, sessionId, saved } = await conversation()
  if (attachment === dwg) ipc.mockResolvedValueOnce('null')
  ipc.mockResolvedValueOnce(JSON.stringify({ ...success, groupCount: 2 }))
  const guessed = manifest({ flange: { ...recipe, thickness: 22 } })
  const result = await submit([text(command), attachment], guessed, guessed)
  expect(ipc.mock.calls).toEqual([
    ...attachment === dwg ? [[digest, expect.any(AbortSignal), sessionId, 'match-flange']] : [],
    [JSON.stringify({ digest, change: { fullSection: true } }), expect.any(AbortSignal), sessionId, 'review-upload'],
  ])
  expect(result.reminder).toContain('法兰端视图重建')
  expect(result.reminder).toContain('填写法兰厚度')
  expect(result.reminder).toContain('逐组确认 2 组孔均为均布通孔')
  expect(result.reminder).toContain('确认孔序')
  expect(result.reminder).not.toMatch(/已生成|已核对|调用 halv_cad_draft|flange_thickness|22 mm/u)
  expect(saved.size).toBe(0)
})

it('已匹配的多组 DWG 缺厚度时沿用原版追问，拒绝猜值和换父版', async () => {
  const { submit, saved } = await conversation()
  const parentId = randomUUID()
  const additionalGroups = [{ id: 'g2', holeCount: 6, holeDiameter: 8, pitchDiameter: 110,
    startAngleDegrees: 30, direction: 'clockwise' as const }]
  const flange = { drawingId: randomUUID(), recipe: { ...recipe, additionalGroups } }
  saved.set(parentId, { dwgPath: 'old.dwg', flange })
  ipc.mockResolvedValueOnce(JSON.stringify({ jobId: parentId, flange }))
  const edit = { parentId, holeCount: 4, thickness: 22.5, additionalGroups }
  const draw = manifest({ flange: edit })
  const asked = await submit([dwg, text('画A-A全剖')], draw)
  expect(asked.reminder).toContain('flange_thickness')
  expect(asked.reminder).not.toMatch(/法兰端视图重建|回复组序号/u)
  expect((await submit('厚度0', draw)).reminder).toContain('flange_thickness')
  expect((await submit('22.500000001', draw)).reminder).toContain('8 位小数')
  expect(ipc).toHaveBeenCalledTimes(1)
  const done = await submit('22.5mm', manifest({ flange: { ...edit, parentId: randomUUID() } }), draw)
  expect(done.errors).toEqual(['CAD_ROUTE_MISMATCH', undefined])
  expect([...saved.values()].at(-1)?.flange).toEqual({ ...flange, parentId, recipe: { ...flange.recipe, thickness: 22.5 } })
  expect(ipc).toHaveBeenCalledTimes(2)
})

it.each(['补厚度1.123456789mm，生成A-A全剖', '补厚度22.000000000000000001出A-A全剖',
  '补一张A-A全剖，孔数改为6', '画A-A全剖，厚度待定', '生成全剖，法兰厚度0', '画A-A全剖，厚度22或23',
  '补厚度22并改孔数为6，出A-A全剖', '孔径改为8，补厚度22', '第二组补厚度22，出A-A全剖',
  '补厚度0，生成全剖', '补厚度2 2，生成全剖', '补厚度22英寸，生成全剖', '补厚度22，生成半剖'])(
  '不猜厚度、不舍入、不拆复合编辑 %s', async (command) => {
    const { submit } = await conversation()
    const result = await submit([dwg, text(command)], manifest({ flange: { ...recipe, thickness: 22 } }))
    expect(result.reminder).toContain(command.includes('.') ? '8 位小数' : '请单独提供法兰厚度')
    expect(ipc).not.toHaveBeenCalled()
  })

it.each(['查看A-A全剖', '核对全剖图厚度', '不要补厚度22', '如何补厚度出全剖？', '阀杆补厚度22，出全剖'])(
  '保留其他附件意图 %s', (command) => {
    expect(uploadedRevision([dwg, text(command)])).toBeUndefined()
  })

it.each([[dwg, dxf], [dwg, file('附件.pdf')], [file('图.dxf', 'invalid')]])('拒绝多附件或非法摘要 %#', async (...files) => {
  const { submit } = await conversation()
  expect((await submit([...files, text(section)])).reminder).toContain('只上传一份')
  expect(ipc).not.toHaveBeenCalled()
})

it.each([
  [{ ...success, groupCount: 2 }, '逐组确认'],
  [{ ...success, incomplete: true }, '审阅未完成'],
  [{ ...success, panel: 'dimensions', pending: 1 }, '审阅未完成'],
  [{ ...success, canRebuild: undefined, panel: 'dimensions', pending: 1 }, '尺寸冲突确认'],
  [{ ...success, canRebuild: undefined, panel: 'none' }, '证据不足'],
] as const)('按审阅回执给出引导 %#', async (reply, expected) => {
  const { submit } = await conversation()
  ipc.mockResolvedValueOnce(JSON.stringify(reply))
  const result = await submit([dxf, text(section)])
  expect(result.reminder).toContain(expected)
  if (expected !== '逐组确认') expect(result.reminder).not.toContain('法兰端视图重建')
  expect(ipc).toHaveBeenCalledTimes(1)
})
