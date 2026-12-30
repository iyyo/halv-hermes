import type { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { expect, it, vi } from 'vitest'
import { conversation } from './cad-draft-conversation.fixture.ts'
import { manifest } from './cad-draft-adapter.fixture.ts'
import { sectionQuestion } from '../src/cad-draft-section-question.ts'
import { flangeSection } from '../src/cad-draft-section.ts'
import { requestLocalCad } from '../src/cad-local-request.ts'

const end = '画带内孔法兰端视图和A-A全剖，单位mm，外径200，内孔100，4个Ø18通孔均布在Ø150分度圆上，首孔在正X轴，逆时针编号'
const original = '基体正面平面度0.02 mm'
const flatness = { face: 'front', tolerance: 0.02, original } as const
const body = {
  units: 'mm', outerDiameter: 200, boreDiameter: 100, holeCount: 4, holeDiameter: 18,
  pitchDiameter: 150, startAngleDegrees: 0, direction: 'counterclockwise', thickness: 24,
} as const
const recipe = { ...body, flatness }
const digest = 'ab12'.repeat(16)
const file = {
  type: 'file' as const, attachment: { name: '原图.DWG', bytes: 100, attachmentId: brandString<AttachmentId>('sha256:' + digest) },
}
const command = { type: 'text' as const, text: '把原图的平面度改为0.03 mm' }
const ipc = vi.mocked(requestLocalCad)

it('会话首版、改面、改值、改孔及清除平面度按最近交付继承，改版传参省略原注法', async () => {
  const { submit, saved, adapter } = await conversation()
  const first = await submit(end + '，基体净厚24，' + original + '。', manifest({ flange: body }), manifest({ flange: recipe }))
  expect(first.errors).toEqual(['CAD_ROUTE_MISMATCH', undefined])
  expect(JSON.stringify(adapter.requests[0]?.tools)).toContain('flatness:null')
  expect([...saved.values()].at(-1)?.flange?.recipe).toEqual(recipe)
  const [parentId] = saved.keys()
  const back = { face: 'back', tolerance: 0.02 }
  const change = { parentId, holeCount: 4, flatness: back }
  const face = await submit('平面度改到基体背面',
    manifest({ flange: { ...change, flatness: { ...back, original: '背面平面度' } } }), manifest({ flange: change }))
  expect(face.errors).toEqual(['CAD_ROUTE_MISMATCH', undefined])
  const latest = () => [...saved.keys()].at(-1)
  const next = { ...back, tolerance: 0.03 }
  const value = await submit('平面度改为0.03 mm', manifest({ flange: { parentId: latest(), holeCount: 4, flatness: next } }))
  expect(value.errors).toEqual([undefined])
  expect([...saved.values()].at(-1)?.flange?.recipe.flatness).toEqual({ ...next, original })
  const count = await submit('孔数改为6', manifest({ flange: { parentId: latest(), holeCount: 6 } }))
  expect(count.errors).toEqual([undefined])
  expect([...saved.values()].at(-1)?.flange?.recipe.flatness).toEqual({ ...next, original })
  const cleared = await submit('取消平面度', manifest({ flange: { parentId: latest(), holeCount: 6, flatness: null } }))
  expect(cleared.errors).toEqual([undefined])
  expect([...saved.values()].at(-1)?.flange?.recipe.flatness).toBeUndefined()
  expect(saved.size).toBe(5)
})

it('真实问答工具选择背面，仅补入缺面', async () => {
  const subject = end.slice(1) + '，基体净厚24，平面度0.02 mm'
  const plan = flangeSection(subject)
  if (plan?.route !== 'flange-section') throw new Error('缺少平面度确认')
  const question = sectionQuestion(plan)
  const { submit, adapter, saved } = await conversation({ id: question.id, selected: ['基体背面'] })
  adapter.question = { questions: [question] }
  const flange = { ...body, flatness: { face: 'back', tolerance: 0.02, original: '平面度0.02 mm' } }
  const answer = await submit('画' + subject, manifest({ flange }))
  expect(adapter.requests[0]?.tools?.map(tool => tool.name)).toEqual(['ask_user_question'])
  expect(answer.errors).toEqual([undefined, undefined])
  expect([...saved.values()][0]?.flange?.recipe).toEqual(flange)
})

it('双面、带基准和凸台要求均先澄清，禁止用猜测值或通用图元出图', async () => {
  const { submit, saved } = await conversation()
  for (const note of ['基体双面平面度0.02', '基体正面平面度0.02，基准A', '正面凸台平面度0.02']) {
    const result = await submit(end + '，基体净厚24，' + note, manifest({ flange: recipe }), manifest({ entities: [] }))
    expect(result.reminder).toContain('flange_flatness')
  }
  expect(ipc).not.toHaveBeenCalled()
  await submit(original, manifest({ flange: recipe }))
  expect(saved.size).toBe(1)
})

it('多组 DWG 依据附件匹配父版，平面度改动独立于孔组', async () => {
  const { submit, saved, sessionId } = await conversation()
  const parentId = randomUUID()
  const additionalGroups = [{ id: 'g2', holeCount: 6, holeDiameter: 8, pitchDiameter: 110,
    startAngleDegrees: 30, direction: 'clockwise' as const }]
  const flange = { drawingId: randomUUID(), recipe: { ...recipe, boreDiameter: 60, additionalGroups } }
  saved.set(parentId, { dwgPath: 'parent.dwg', flange })
  ipc.mockResolvedValueOnce(JSON.stringify({ jobId: parentId, flange }))
  const edit = { parentId, holeCount: 4, additionalGroups, flatness: { face: 'front', tolerance: 0.03 } }
  const result = await submit([file, command], manifest({ flange: { ...edit, additionalGroups: [] } }), manifest({ flange: edit }))
  expect(ipc).toHaveBeenNthCalledWith(1, digest, expect.any(AbortSignal), sessionId, 'match-flange')
  expect(result.errors).toEqual(['CAD_ROUTE_MISMATCH', undefined])
  expect(result.reminder).not.toContain('回复组序号')
  expect([...saved.values()].at(-1)?.flange?.recipe).toEqual({
    ...flange.recipe, flatness: { ...flatness, tolerance: 0.03 },
  })
})

it('未匹配 DWG 仅进入只读审阅，禁止改到会话中的另一张法兰', async () => {
  const { submit, saved, sessionId } = await conversation()
  await submit(end + '，基体净厚24，' + original, manifest({ flange: recipe }))
  const [parentId] = saved.keys()
  ipc.mockClear()
  ipc.mockResolvedValueOnce('null').mockResolvedValueOnce(JSON.stringify({
    dimensions: 0, conflicts: 0, pending: 0, views: 0, incomplete: false, panel: 'none',
  }))
  const result = await submit([file, command], manifest({ flange: { parentId, holeCount: 4, flatness: null } }))
  expect(ipc.mock.calls).toEqual([
    [digest, expect.any(AbortSignal), sessionId, 'match-flange'],
    [digest, expect.any(AbortSignal), sessionId, 'review-upload'],
  ])
  expect(result.reminder).toContain('只读审阅')
  expect(saved.size).toBe(1)
})
