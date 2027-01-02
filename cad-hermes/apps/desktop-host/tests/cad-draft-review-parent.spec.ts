import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { drawingReminder, revisionParent } from '../src/cad-draft-upload.ts'
import { savedDrawing, type DrawingRequest } from '../src/cad-draft-parameters.ts'
import { requestLocalCad } from '../src/cad-local-request.ts'

vi.mock('../src/cad-local-request.ts', () => ({ requestLocalCad: vi.fn() }))
const ipc = vi.mocked(requestLocalCad)
afterEach(() => { ipc.mockReset() })

const digest = 'a'.repeat(64)
const dwg = { type: 'file', attachment: { name: '原图.DWG', attachmentId: 'sha256:' + digest.toUpperCase() } }
const recipe = {
  units: 'mm', outerDiameter: 200, boreDiameter: 100, pitchDiameter: 150, holeCount: 8, holeDiameter: 18,
  startAngleDegrees: 45, direction: 'clockwise',
}
const desktop = { jobId: randomUUID(), flange: { drawingId: randomUUID(), recipe } }
const chat = randomUUID()
const start = (turn: number) => ({ type: 'turn/start', data: { turn } })
const user = (...content: object[]) => ({ type: 'user/message', data: { source: { kind: 'user' }, content } })
const upload = [start(4), user(dwg, { type: 'text', text: '读图' })]

function delivered(id: string, flange: object) {
  const args = { kind: 'manifest', input: JSON.stringify({ flange }) }
  const message = { toolCallId: id, content: [{ type: 'text', text: '法兰版本 ID: ' + id }] }
  return [
    { type: 'tool/call', data: { name: 'halv_cad_draft', callId: id, arguments: JSON.stringify(args) } },
    { type: 'tool/result', data: { message } },
  ]
}

function setup(events: object[] = [...upload, ...delivered(chat, { holeCount: 4 }), start(5)]) {
  const session = { id: randomUUID(), inheritedEventCount: 7, readEvents: vi.fn(async () => events) }
  const controller = new AbortController()
  const request: Extract<DrawingRequest, { route: 'flange-revision' }> = {
    route: 'flange-revision', changes: { holeCount: 6 }, parent: { id: chat, holeCount: 4 },
  }
  const current = vi.fn(() => true)
  const lookup = () => revisionParent(session as never, request, controller.signal, current)
  return { session, request, controller, current, lookup }
}

it('用原上传轮次查桌面最新交付，首次改孔将重建父版写入提示供下一版继承', async () => {
  const { session, request, controller, lookup } = setup()
  ipc.mockResolvedValueOnce(JSON.stringify(desktop))
  const parent = await lookup()
  expect(session.readEvents).toHaveBeenCalledExactlyOnceWith(7)
  expect(ipc).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ digest, turn: 4 }), controller.signal, session.id, 'review-parent')
  if (!parent) throw new Error('未找到桌面重建版本')
  expect(parent).toMatchObject({ id: desktop.jobId, holeCount: 8 })
  request.parent = parent
  const reminder = drawingReminder(request, '改为六孔')
  expect(reminder.source).toMatchObject({ matched: parent })
  const id = randomUUID()
  const events = [...upload, { type: 'user/message', data: reminder }, ...delivered(id, { parentId: parent.id, holeCount: 6 })]
  expect(await savedDrawing({ readEvents: () => events } as never, '法兰')).toMatchObject({
    id, holeCount: 6, holeDiameter: 18, pitchDiameter: 150, startAngleDegrees: 45,
  })
})

it('只有 JSON null 允许回到聊天最近交付', async () => {
  ipc.mockResolvedValueOnce('null')
  expect(await setup().lookup()).toMatchObject({ id: chat })
})

it.each(['错误', '损坏', '字符串空值', '失效', '取消'])('%s时清除缓存父版且禁止回退', async (mode) => {
  const { lookup, controller, current, request } = setup()
  ipc.mockImplementationOnce(async () => {
    if (mode === '错误') throw new Error('IPC failed')
    if (mode === '损坏') return '{}'
    if (mode === '字符串空值') return '"null"'
    if (mode === '失效') current.mockReturnValue(false)
    if (mode === '取消') controller.abort()
    return 'null'
  })
  expect(await lookup()).toBeUndefined()
  expect(ipc).toHaveBeenCalledTimes(1)
  expect(request.parent).toBeUndefined()
})

it('无附件、缺失轮次或被后续附件替换时不查询旧 DWG', async () => {
  const pdf = { ...dwg, attachment: { ...dwg.attachment, name: '图.pdf' } }
  for (const events of [
    [start(1)], [user(dwg)], [...upload, start(5), user(pdf)], [...upload, user({ type: 'image' })],
    [...upload, user(dwg, pdf)], [...upload, user({ ...dwg, attachment: { name: 'bad.dwg', attachmentId: 'bad' } })],
  ]) {
    expect(await setup(events).lookup()).toBeUndefined()
  }
  expect(ipc).not.toHaveBeenCalled()
})

it('DXF 隔离之前的 DWG 和最近交付，同摘要也只认 DXF 本轮审阅产生的父版', async () => {
  const file = { ...dwg, attachment: { ...dwg.attachment, name: '新图.dxf' } }
  const events = [...upload, ...delivered(chat, { holeCount: 4 }), start(6), user(file), start(7)]
  const { lookup, session, controller } = setup(events)
  ipc.mockResolvedValueOnce('null').mockResolvedValueOnce(JSON.stringify(desktop))
  expect(await lookup()).toBeUndefined()
  expect(await lookup()).toMatchObject({ id: desktop.jobId })
  expect(ipc.mock.calls).toEqual(Array(2).fill([
    JSON.stringify({ digest, turn: 6 }), controller.signal, session.id, 'review-parent',
  ]))
})

it('再次上传 DWG 后仅查新摘要和新轮次', async () => {
  const next = 'b'.repeat(64)
  const file = { ...dwg, attachment: { ...dwg.attachment, attachmentId: 'sha256:' + next } }
  ipc.mockResolvedValueOnce('null')
  const { lookup, session, controller } = setup([...upload, start(7), user(file), start(9)])
  expect(await lookup()).toBeUndefined()
  expect(ipc).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ digest: next, turn: 7 }), controller.signal, session.id, 'review-parent')
})

const compare = { type: 'text', text: '对比图纸' }
const pdf = { type: 'file', attachment: { name: '原图.PDF', attachmentId: 'sha256:' + 'B'.repeat(64) } }
const paired = [start(4), user(dwg, pdf, compare)]

it('重复核对同一 CAD 时绑定最新配套 PDF 和上传轮次，后续文字不改变来源', async () => {
  const pdfDigest = 'c'.repeat(64)
  const replacement = { ...pdf, attachment: { ...pdf.attachment, attachmentId: 'sha256:' + pdfDigest.toUpperCase() } }
  const { lookup, controller, session } = setup([
    ...paired, start(7), user(replacement, compare, dwg), start(8), user({ type: 'text', text: '再把孔数改为6' }),
  ])
  ipc.mockResolvedValueOnce(JSON.stringify(desktop))
  expect(await lookup()).toMatchObject({ id: desktop.jobId })
  expect(ipc).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ digest, turn: 7, pdfDigest }),
    controller.signal, session.id, 'review-parent')
})

it('重新单传相同 CAD 时清除旧配套 PDF 摘要', async () => {
  const { lookup, controller, session } = setup([...paired, start(5), user(dwg), start(6)])
  ipc.mockResolvedValueOnce('null')
  expect(await lookup()).toBeUndefined()
  expect(ipc).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ digest, turn: 5 }), controller.signal, session.id, 'review-parent')
})

it('缺轮次、分消息上传、非核对指令和无效配对均不查询旧父版', async () => {
  const same = { ...pdf, attachment: { ...pdf.attachment, attachmentId: 'sha256:' + digest } }
  const invalid = { ...pdf, attachment: { ...pdf.attachment, attachmentId: 'bad' } }
  const previous = [...paired, ...delivered(chat, { holeCount: 4 }), start(6)]
  for (const events of [
    [user(dwg, pdf, compare)],
    [...previous, user(dwg), user(pdf, compare)],
    [...previous, user(dwg, pdf), user(compare)],
    [...previous, user(dwg, pdf, { type: 'text', text: '核对图纸后改孔数为6' })],
    [...previous, user(dwg, pdf, { type: 'image' }, compare)],
    [...previous, user(dwg, dwg, pdf, compare)],
    [...previous, user(dwg, pdf, pdf, compare)],
    [...previous, user(dwg, same, compare)],
    [...previous, user(dwg, invalid, compare)],
  ]) {
    expect(await setup(events).lookup()).toBeUndefined()
  }
  expect(ipc).not.toHaveBeenCalled()
})
