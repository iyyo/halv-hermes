/** Verify tool access, clarification and session-bound revisions without exporting files. */
import { randomUUID } from 'node:crypto'
import type { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import { expect, it, vi } from 'vitest'
import { conversation } from './cad-draft-conversation.fixture.ts'
import { manifest } from './cad-draft-adapter.fixture.ts'
import { sectionQuestion } from '../src/cad-draft-section-question.ts'
import { flangeSection } from '../src/cad-draft-section.ts'
import type { Position } from '../src/cad-draft-position.ts'
import { requestLocalCad } from '../src/cad-local-request.ts'

const end = '画法兰端视图和A-A全剖，单位mm，外径200，内孔100，孔数4，均布，PCD150，首孔0，逆时针，孔径18'
const base = end + '，基体净厚24，'
const note = 'G1孔组位置度Ø0.1 mm'
const refs = '基准A基体正面、B内孔轴线'
const original = note + '，' + refs
const body = {
  units: 'mm', outerDiameter: 200, boreDiameter: 100, holeCount: 4, holeDiameter: 18,
  pitchDiameter: 150, startAngleDegrees: 0, direction: 'counterclockwise', thickness: 24,
} as const
const datums: Position['datums'] = [{ label: 'A', feature: 'front' }, { label: 'B', feature: 'boreAxis' }]
const control = { groupId: 'g1', tolerance: 0.1, datums }
const position = { ...control, original }
const recipe = { ...body, position }

it('首版拒绝漏项，纠错后仅交付一次；改值、改孔、换基准和删除各继承最近成功版本', async () => {
  const { submit, saved, adapter } = await conversation()
  const first = await submit(base + original + '。', manifest({ flange: body }), manifest({ flange: recipe }))
  expect(first.errors).toEqual(['CAD_ROUTE_MISMATCH', undefined])
  expect(JSON.stringify(adapter.requests[0]?.tools)).toContain('position:null')
  const latest = () => [...saved.keys()].at(-1)
  const current = () => [...saved.values()].at(-1)?.flange?.recipe
  expect(current()).toEqual(recipe)
  const change = { parentId: latest(), holeCount: 4, position: { ...control, tolerance: 0.12 } }
  const revised = await submit('把G1孔组位置度改为Ø0.12 mm', manifest({ flange: { ...change, position } }), manifest({ flange: change }))
  expect(revised.errors).toEqual(['CAD_ROUTE_MISMATCH', undefined])
  expect(current()?.position).toEqual({ ...change.position, original })
  const count = await submit('孔数改为6', manifest({ flange: { parentId: latest(), holeCount: 6 } }))
  expect(count.errors).toEqual([undefined])
  expect(current()?.position).toEqual({ ...change.position, original })
  const ordered = { ...change.position, datums: datums.toReversed() }
  const reordered = await submit('位置度基准顺序改为B内孔轴线、A基体正面',
    manifest({ flange: { parentId: latest(), holeCount: 6, position: ordered } }))
  expect(reordered.errors).toEqual([undefined])
  expect(current()?.position).toEqual({ ...ordered, original })
  const clear = await submit('取消位置度', manifest({ flange: { parentId: latest(), holeCount: 6, position: null } }))
  expect(clear.errors).toEqual([undefined])
  expect(current()?.position).toBeUndefined()
  expect(saved.size).toBe(5)
})

it('工具追问只接收用户填写的基准，保留原注法', async () => {
  const plan = flangeSection(base.slice(1) + note)
  if (plan?.route !== 'flange-section') throw new Error('缺少位置度追问')
  const question = sectionQuestion(plan)
  const { submit, adapter, saved } = await conversation({ id: question.id, selected: [], custom: refs })
  adapter.question = { questions: [question] }
  const flange = { ...recipe, position: { ...position, original: note } }
  const result = await submit(base + note, manifest({ flange }))
  expect(adapter.requests[0]?.tools?.map(tool => tool.name)).toEqual(['ask_user_question'])
  expect(result.errors).toEqual([undefined, undefined])
  expect([...saved.values()][0]?.flange?.recipe).toEqual(flange)
})

it('补答保留平面度和孔径，拒绝裸数、缺特征、默认基准与端视降级', async () => {
  const { submit, saved } = await conversation()
  const flatness = { face: 'front', tolerance: 0.02, original: '基体正面平面度0.02 mm' } as const
  const start = end.replace('，孔径18', '') + '，' + flatness.original + '，G1孔组位置度'
  for (const message of [start, '0.1', '基准A/B', '默认', '只出端视草稿', '基体净厚24，位置度Ø0.1 mm', '孔径18']) {
    const result = await submit(message, manifest({ flange: recipe }), manifest({ entities: [] }))
    expect(result.reminder).toContain('位置度')
  }
  expect(requestLocalCad).not.toHaveBeenCalled()
  const flange = { ...recipe, position: { ...position, original: 'G1孔组位置度' }, flatness }
  expect((await submit(refs, manifest({ flange }))).errors).toEqual([undefined])
  expect([...saved.values()][0]?.flange?.recipe).toEqual(flange)
})

it('附件按原 ID 选择附加组，模型不得省略或变更组数组', async () => {
  const { submit, saved, sessionId } = await conversation()
  const parentId = randomUUID()
  const digest = 'ab12'.repeat(16)
  const file = {
    type: 'file' as const, attachment: { name: '原图.DWG', bytes: 100, attachmentId: brandString<AttachmentId>('sha256:' + digest) },
  }
  const additionalGroups = [{ id: 'g7', holeCount: 6, holeDiameter: 8, pitchDiameter: 110,
    startAngleDegrees: 30, direction: 'clockwise' as const }]
  const previous = { ...position, groupId: 'g7', original: original.replace('G1', 'G7') }
  const flange = { drawingId: randomUUID(), recipe: { ...body, boreDiameter: 60, additionalGroups, position: previous } }
  saved.set(parentId, { dwgPath: 'parent.dwg', flange })
  vi.mocked(requestLocalCad).mockResolvedValueOnce(JSON.stringify({ jobId: parentId, flange }))
  const edit = { parentId, holeCount: 4, additionalGroups, position: { ...control, groupId: 'g7', tolerance: 0.2 } }
  const result = await submit([file, { type: 'text', text: '把原图的G7孔组位置度改为Ø0.2' }],
    manifest({ flange: { ...edit, additionalGroups: [] } }), manifest({ flange: edit }))
  expect(requestLocalCad).toHaveBeenNthCalledWith(1, digest, expect.any(AbortSignal), sessionId, 'match-flange')
  expect(result.errors).toEqual(['CAD_ROUTE_MISMATCH', undefined])
  expect(result.reminder).not.toContain('回复组序号')
  expect([...saved.values()].at(-1)?.flange?.recipe).toEqual({ ...flange.recipe, position: { ...previous, tolerance: 0.2 } })
})
