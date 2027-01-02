import { Context } from '@deepseek-ai/cordis'
import type { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { expect, it, vi } from 'vitest'
import { conversation } from './cad-draft-conversation.fixture.ts'
import { manifest } from './cad-draft-adapter.fixture.ts'
import { installDrawingRoute } from '../src/cad-draft-routing.ts'
import { uploadedRevision } from '../src/cad-draft-upload.ts'
import { requestLocalCad } from '../src/cad-local-request.ts'

const digest = 'AB01'.repeat(16)
function file(name = '旧图.DWG', hash = digest) {
  return { type: 'file' as const, attachment: { name, bytes: 1024, attachmentId: brandString<AttachmentId>('sha256:' + hash) } }
}
const text = (value: string) => ({ type: 'text' as const, text: value })
const edit = text('请把上传的 DWG 中的法兰孔数改为 8，其他尺寸保持不变。')
const recipe = {
  units: 'mm', outerDiameter: 200, boreDiameter: 100, pitchDiameter: 150, holeCount: 4, holeDiameter: 18,
  startAngleDegrees: 0, direction: 'counterclockwise',
} as const
const match = { jobId: randomUUID(), flange: { drawingId: randomUUID(), parentId: randomUUID(), recipe } }
const draw = (parentId: string, holeCount = 8, extra = {}) => manifest({ flange: { parentId, holeCount, ...extra } })

async function withRecent() {
  const chat = await conversation()
  await chat.submit('画法兰端视图，单位mm，外径200，内孔100，4×Ø18均布，PCD150，首孔0°，逆时针', manifest({ flange: recipe }))
  const [latest] = chat.saved.keys()
  if (!latest) throw new Error('缺少最近版本')
  vi.mocked(requestLocalCad).mockClear()
  return { ...chat, latest }
}

it('旧图匹配只传本会话摘要，按命中的版本改孔并接续新版', async () => {
  const { submit, saved, sessionId, latest } = await withRecent()
  saved.set(match.jobId, { dwgPath: 'old.dwg', flange: match.flange })
  vi.mocked(requestLocalCad).mockResolvedValueOnce(JSON.stringify(match))
  const result = await submit([file(), edit], draw(latest), draw(match.flange.drawingId),
    draw(match.jobId, 8, { holeDiameter: 16 }), draw(match.jobId, 6), draw(match.jobId))
  expect(requestLocalCad).toHaveBeenNthCalledWith(1, digest.toLowerCase(), expect.any(AbortSignal), sessionId, 'match-flange')
  expect(result.reminder).toContain(match.jobId)
  expect(result.errors).toEqual([...Array<string>(4).fill('CAD_ROUTE_MISMATCH'), undefined])
  expect(requestLocalCad).toHaveBeenCalledTimes(2)
  const next = [...saved.keys()].at(-1)
  if (!next) throw new Error('缺少改版')
  expect(saved.get(next)?.flange).toEqual({ ...match.flange, parentId: match.jobId, recipe: { ...recipe, holeCount: 8 } })
  vi.mocked(requestLocalCad).mockResolvedValueOnce('null')
  const follow = await submit('再把孔数改为6', draw(match.jobId, 6), draw(next, 6))
  expect(follow.errors).toEqual(['CAD_ROUTE_MISMATCH', undefined])
  expect([...saved.values()].at(-1)?.flange).toEqual({ ...match.flange, parentId: next, recipe: { ...recipe, holeCount: 6 } })
  expect(requestLocalCad).toHaveBeenNthCalledWith(3, JSON.stringify({ digest: digest.toLowerCase(), turn: 2 }),
    expect.any(AbortSignal), sessionId, 'review-parent')
  expect(requestLocalCad).toHaveBeenCalledTimes(4)
})

it.each(['"null"', 'bad json', JSON.stringify([match, match]), JSON.stringify({ ...match, jobId: 'bad' }),
  JSON.stringify({ ...match, flange: { ...match.flange, recipe: { holeCount: 4 } } }),
])('歧义或损坏的回复禁止启动审阅或套用最近版本 %#', async (raw) => {
  const { submit, saved, latest } = await withRecent()
  vi.mocked(requestLocalCad).mockResolvedValueOnce(raw)
  const result = await submit([edit, file()], draw(latest))
  expect(result.reminder).toContain('唯一匹配')
  expect(result.reminder).not.toContain(latest)
  vi.mocked(requestLocalCad).mockResolvedValueOnce('null')
  await submit('再把孔数改为6', draw(latest, 6))
  expect(requestLocalCad).toHaveBeenCalledTimes(2)
  expect(vi.mocked(requestLocalCad).mock.calls.at(-1)?.[3]).toBe('review-parent')
  expect(saved.size).toBe(1)
})

it('未命中后按当前会话摘要和孔数目标只读审阅，后续改孔也禁止套用最近版本', async () => {
  const { submit, saved, latest, sessionId } = await withRecent()
  const report = { dimensions: 12, conflicts: 3, pending: 2, views: 1, incomplete: false, panel: 'dimensions' }
  vi.mocked(requestLocalCad).mockResolvedValueOnce('null').mockResolvedValueOnce(JSON.stringify(report))
  const result = await submit([edit, file()], draw(latest))
  const signal = vi.mocked(requestLocalCad).mock.calls[0]?.[1]
  expect(requestLocalCad).toHaveBeenNthCalledWith(1, digest.toLowerCase(), signal, sessionId, 'match-flange')
  const input = JSON.stringify({ digest: digest.toLowerCase(), change: { holeCount: 8 } })
  expect(requestLocalCad).toHaveBeenNthCalledWith(2, input, signal, sessionId, 'review-upload')
  expect(result.reminder).not.toContain('法兰端视图重建')
  expect(result.reminder).toContain('尺寸冲突确认')
  expect(result.reminder).toContain('待核对 2 项')
  expect(result.reminder).not.toContain(latest)
  vi.mocked(requestLocalCad).mockResolvedValueOnce('null')
  await submit('再把孔数改为6', draw(latest, 6))
  expect(requestLocalCad).toHaveBeenCalledTimes(3)
  expect(vi.mocked(requestLocalCad).mock.calls.at(-1)?.[3]).toBe('review-parent')
  expect(saved.size).toBe(1)
})

it.each([['G2孔径改为8', 4], ['第二组孔数改为6', 0], ['孔数改为6', 0]] as const)(
  '仅有标泡入口时保留只读操作并说明改版条件：%s', async (command, dimensions) => {
    const { submit, saved, latest } = await withRecent()
    const receipt = { dimensions, conflicts: 0, pending: 0, views: 0, panel: 'balloons', incomplete: false }
    vi.mocked(requestLocalCad).mockResolvedValueOnce('null').mockResolvedValueOnce(JSON.stringify(receipt))
    const { reminder } = await submit([file(), text(command)], draw(latest))
    expect(reminder).toMatch(/原图审阅.*生成气泡图.*原会话.*法兰 DWG/u)
    expect(reminder).not.toMatch(/审阅未完成|法兰端视图重建|尺寸冲突确认|尺寸 0 项/u)
    expect(saved.size).toBe(1)
  })

async function pendingGroup() {
  const chat = await conversation()
  const { submit, saved } = chat
  const group = { id: 'g2', holeCount: 3, holeDiameter: 6, pitchDiameter: 120, direction: 'clockwise', startAngleDegrees: 0 } as const
  const flange = { ...match.flange, recipe: { ...recipe, additionalGroups: [group] } }
  saved.set(match.jobId, { dwgPath: 'old.dwg', flange })
  vi.mocked(requestLocalCad).mockResolvedValueOnce(JSON.stringify({ ...match, flange }))
  const blocked = await submit([edit, file()], draw(match.jobId))
  expect(blocked.reminder).toContain('明确要修改的孔组')
  expect(blocked.reminder).toContain('第二组')
  expect(requestLocalCad).toHaveBeenCalledTimes(1)
  return { ...chat, group }
}

it.each(['第二组', '选 G2。'])('直接回答%s沿用附件及原孔数，接续新版仍区分多组', async (answer) => {
  const { submit, saved, group } = await pendingGroup()
  const updated = { additionalGroups: [{ ...group, holeCount: 8 }] }
  const changed = await submit(answer, draw(match.jobId), draw(match.jobId, 4, updated))
  expect(changed.errors).toEqual(['CAD_ROUTE_MISMATCH', undefined])
  expect(requestLocalCad).toHaveBeenCalledTimes(2)
  expect(vi.mocked(requestLocalCad).mock.calls.filter(call => call[3] === 'match-flange')).toHaveLength(1)
  expect([...saved.values()].at(-1)?.flange?.recipe).toEqual({ ...recipe, ...updated })
  vi.mocked(requestLocalCad).mockResolvedValueOnce('null')
  const next = await submit('再把孔数改为6', draw(match.jobId, 6))
  expect(next.reminder).toContain('明确要修改的孔组')
})

it.each(['取消', '今天星期几', '切换附件'])('%s后不再使用前一份附件回答孔组', async (reply) => {
  const { submit } = await pendingGroup()
  await submit(reply === '切换附件' ? [file('other.dwg', 'e'.repeat(64)), text('读图')] : reply)
  const next = await submit('第二组')
  expect(next.reminder).toBe('')
  expect(requestLocalCad).toHaveBeenCalledTimes(1)
})

it('替换附件并指定组时重新匹配，禁止提交前一版', async () => {
  const { submit, saved, group } = await pendingGroup()
  const jobId = randomUUID()
  const flange = { ...match.flange, recipe: { ...recipe, additionalGroups: [group] } }
  saved.set(jobId, { dwgPath: 'new.dwg', flange })
  vi.mocked(requestLocalCad).mockResolvedValueOnce(JSON.stringify({ jobId, flange }))
  const updated = { additionalGroups: [{ ...group, holeCount: 6 }] }
  const next = await submit([file('new.dwg', 'b'.repeat(64)), text('把法兰第二组孔数改成6')],
    draw(match.jobId, 4, updated), draw(jobId, 4, updated))
  expect(next.errors).toEqual(['CAD_ROUTE_MISMATCH', undefined])
  expect([...saved.values()].at(-1)?.flange?.parentId).toBe(jobId)
})

it('匹配异常隐藏底层路径并禁止出图', async () => {
  const { submit } = await conversation()
  vi.mocked(requestLocalCad).mockRejectedValueOnce(new Error('private.dwg'))
  const failed = await submit([edit, file()], draw(match.jobId))
  expect(failed.reminder).toContain('核对')
  expect(failed.reminder).not.toContain('private.dwg')
  expect(requestLocalCad).toHaveBeenCalledTimes(1)
})

it('连续改孔后仍继承附件版的沉孔参数', async () => {
  const { submit, saved } = await conversation()
  const counterbore = { diameter: 24, depth: 6, face: 'front' } as const
  const flange = { ...match.flange, recipe: { ...recipe, thickness: 20, counterbore } }
  saved.set(match.jobId, { dwgPath: 'old.dwg', flange })
  vi.mocked(requestLocalCad).mockResolvedValueOnce(JSON.stringify({ ...match, flange }))
  await submit([file(), edit], draw(match.jobId))
  const revised = [...saved.keys()].at(-1)
  if (!revised || revised === match.jobId) throw new Error('未生成改孔版本')
  const updated = { ...counterbore, depth: 7 }
  vi.mocked(requestLocalCad).mockResolvedValueOnce('null')
  const next = await submit('把沉孔深度改成7', draw(revised, 8, { counterbore: updated }))
  expect(next.errors).toEqual([undefined])
  expect([...saved.values()].at(-1)?.flange?.recipe).toEqual({ ...flange.recipe, holeCount: 8, counterbore: updated })
})

it('DXF 替换已匹配 DWG 后审阅失败，后续改孔只查询本次 DXF，禁止复用旧版', async () => {
  const { submit, saved, sessionId } = await pendingGroup()
  const next = 'c'.repeat(64)
  const ipc = vi.mocked(requestLocalCad)
  ipc.mockClear().mockRejectedValueOnce(new Error('private.dxf'))
  const result = await submit([file('new.dxf', next), text('把法兰孔数改为6')], draw(match.jobId, 6))
  expect(result.reminder).toContain('审阅未完成')
  expect(result.reminder).not.toContain('private.dxf')
  expect(ipc).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ digest: next, change: { holeCount: 6 } }),
    expect.any(AbortSignal), sessionId, 'review-upload')
  ipc.mockResolvedValueOnce('null')
  await submit('再把孔数改为8', draw(match.jobId))
  expect(ipc).toHaveBeenNthCalledWith(2, JSON.stringify({ digest: next, turn: 2 }),
    expect.any(AbortSignal), sessionId, 'review-parent')
  expect(ipc).toHaveBeenCalledTimes(2)
  expect(saved.size).toBe(1)
})

it('多附件或摘要无效时只提示选图', async () => {
  const { submit } = await conversation()
  for (const files of [[file(), file('2.dwg')], [file(), file('1.pdf')], [file('1.dwg', 'ab')]]) {
    expect((await submit([edit, ...files], draw(match.jobId))).reminder).toContain('一份')
  }
  expect(requestLocalCad).not.toHaveBeenCalled()
})

it.each(['读图并告诉我孔数', '不要把孔数改成8', '法兰孔数改为8吗？', '把法兰内孔径改成8', '把阀杆孔数改为8', '取消',
  '法兰孔径8', '法兰PCD150', '第二组通孔直径20，圆柱沉孔深度8', '核对法兰孔径改成8是否合理？', '不要把PCD改成160',
  '孔径改为20或22', '孔径改成20，孔径改为18', '把孔径改成0', 'PCD改为-1', 'PCD改为1000001', '孔径改为2 0',
  '孔径改为20，沉孔深度8', '通孔直径和沉孔深度分别改为20', '第一组孔径改为8，第二组孔径改为9',
  '取消沉孔', '把孔径和沉孔深度分别改为20和0', '把沉孔深度改成8', '把孔径改成8，增加盲孔',
  '把第一组孔径改成8，PCD改成120', '第二组孔径8', '把法兰孔径改成8并取消沉孔', '法兰PCD改成150还是160',
])(
  '保留其他附件意图 %s', (command) => {
    expect(uploadedRevision([file(), text(command)])).toBeUndefined()
    expect(uploadedRevision([file('图.dxf'), text(command)])).toBeUndefined()
  })

it.each([edit, text('把法兰孔径改成8'), text('PCD改为160'), text('通孔直径和沉孔深度分别改为20和8')])(
  '非 DWG 附件的改孔文本不进入匹配流程 %#', (command) => {
    expect(uploadedRevision([file('图.pdf'), command])).toBeUndefined()
  })

it.each([
  ['把法兰孔径改成8', { holeDiameter: 8 }],
  ['请将这张法兰图的通孔直径改为 Φ20 mm，其他不变', { holeDiameter: 20 }],
  ['把螺栓孔直径改成Ø18.5', { holeDiameter: 18.5 }],
  ['将这张图的分度圆直径改为160', { pitchDiameter: 160 }],
  ['法兰分度圆直径（PCD）改为Φ155', { pitchDiameter: 155 }],
  ['pcd 调整到 158.5 mm', { pitchDiameter: 158.5 }],
] as const)('只允许附件版明确指定的单项变更 %s', async (command, patch) => {
  const { submit, saved } = await conversation()
  saved.set(match.jobId, { dwgPath: 'old.dwg', flange: match.flange })
  vi.mocked(requestLocalCad).mockResolvedValueOnce(JSON.stringify(match))
  const result = await submit([file(), text(command)], draw(match.flange.drawingId, 4, patch), draw(match.jobId, 6, patch),
    draw(match.jobId, 4, { ...patch, thickness: 20 }), draw(match.jobId, 4, patch))
  expect(result.errors).toEqual([...Array<string>(3).fill('CAD_ROUTE_MISMATCH'), undefined])
  expect(requestLocalCad).toHaveBeenCalledTimes(2)
  expect([...saved.values()].at(-1)?.flange).toEqual({ ...match.flange, parentId: match.jobId, recipe: { ...recipe, ...patch } })
})

const counterbore = { diameter: 24, depth: 6, face: 'front' } as const
const recessed = { ...match.flange, recipe: { ...recipe, thickness: 20, counterbore } }
const joint = '把通孔直径和圆柱沉孔深度分别改为20和8'

it.each([joint, '法兰孔径改为20，沉孔深度改为8', '将圆柱沉孔深度和通孔直径分别改成8、20'])(
  '联合改版保持原沉孔大径与加工面 %s', async (command) => {
    const { submit, saved } = await conversation()
    saved.set(match.jobId, { dwgPath: 'old.dwg', flange: recessed })
    vi.mocked(requestLocalCad).mockResolvedValueOnce(JSON.stringify({ ...match, flange: recessed }))
    const patch = { holeDiameter: 20, counterbore: { ...counterbore, depth: 8 } }
    const result = await submit([file(), text(command)], draw(match.jobId, 4, { holeDiameter: 20 }),
      draw(match.jobId, 4, { ...patch, counterbore: { ...patch.counterbore, face: 'back' } }),
      draw(match.jobId, 4, { ...patch, counterbore: { ...patch.counterbore, diameter: 26 } }), draw(match.jobId, 4, patch))
    expect(result.errors).toEqual([...Array<string>(3).fill('CAD_ROUTE_MISMATCH'), undefined])
    expect([...saved.values()].at(-1)?.flange?.recipe).toEqual({ ...recessed.recipe, ...patch })
  })

it.each([
  [joint, match.flange], ['孔径改成24', recessed], ['PCD改为180', recessed], ['PCD改为110', match.flange],
  ['通孔直径改为20，沉孔深度改为20', recessed],
] as const)('拦截缺少沉孔或与原图尺寸冲突的改动 %s', async (command, flange) => {
  const { submit } = await conversation()
  vi.mocked(requestLocalCad).mockResolvedValueOnce(JSON.stringify({ ...match, flange }))
  const result = await submit([text(command), file()], draw(match.jobId, 4))
  expect(result.reminder).toContain('核对')
  expect(result.reminder).not.toContain('调用 halv_cad_draft')
  expect(requestLocalCad).toHaveBeenCalledTimes(1)
})

async function recessedGroup() {
  const { submit, saved } = await conversation()
  const group = { id: 'g2', holeCount: 3, holeDiameter: 6, pitchDiameter: 120, direction: 'clockwise', startAngleDegrees: 0,
    counterbore: { ...counterbore, diameter: 10 } } as const
  const flange = { ...match.flange, recipe: { ...recipe, thickness: 20, additionalGroups: [group] } }
  saved.set(match.jobId, { dwgPath: 'old.dwg', flange })
  vi.mocked(requestLocalCad).mockResolvedValueOnce(JSON.stringify({ ...match, flange }))
  return { submit, saved, group, flange }
}

it.each([
  ['把孔径改为8', { holeDiameter: 8 }],
  ['把PCD改为118', { pitchDiameter: 118 }],
  ['通孔直径改为8，圆柱沉孔深度改成7', { holeDiameter: 8, counterbore: { ...counterbore, diameter: 10, depth: 7 } }],
] as const)('多组追问保留附件尺寸改动 %s', async (command, patch) => {
  const { submit, saved, group, flange } = await recessedGroup()
  const initial = await submit([file(), text(command)], draw(match.jobId, 4, patch))
  expect(initial.reminder).toContain('第二组')
  const updated = { additionalGroups: [{ ...group, ...patch }] }
  const next = await submit('第二组', draw(match.jobId, 4, patch), draw(match.jobId, 4, updated))
  expect(next.errors).toEqual(['CAD_ROUTE_MISMATCH', undefined])
  expect([...saved.values()].at(-1)?.flange?.recipe).toEqual({ ...flange.recipe, ...updated })
  expect(requestLocalCad).toHaveBeenCalledTimes(2)
})

it.each(['把法兰第二组圆柱沉孔深度和通孔直径分别改为7和8', 'G2通孔直径和圆柱沉孔深度分别改为8和7'])(
  '指定孔组联合修改保留两项数值 %s', async (command) => {
    const { submit, saved, group } = await recessedGroup()
    const updated = { ...group, holeDiameter: 8, counterbore: { ...group.counterbore, depth: 7 } }
    const result = await submit([file(), text(command)], draw(match.jobId, 4, { additionalGroups: [updated] }))
    expect(result.reminder).toContain(match.jobId)
    expect(result.errors).toEqual([undefined])
    expect([...saved.values()].at(-1)?.flange?.recipe.additionalGroups).toEqual([updated])
  })

it('追问选组后复核该组沉孔大径，禁止以错误孔径进入改版', async () => {
  const { submit } = await recessedGroup()
  await submit([file(), text('通孔直径改为10，沉孔深度改成7')])
  const result = await submit('第二组', draw(match.jobId, 4, { holeDiameter: 10 }))
  expect(result.reminder).toContain('冲突')
  expect(requestLocalCad).toHaveBeenCalledTimes(1)
})

it('取消匹配后即使主进程晚到也不能绑定', async () => {
  const ctx = new Context()
  ctx.provide('tools', { get: () => ({}) } as never)
  installDrawingRoute(ctx)
  const agent = { ctx: { tools: { restrict: vi.fn(() => vi.fn()) } }, session: { id: randomUUID() } }
  const message = { source: { kind: 'user' }, content: [file(), edit] }
  ctx.emit('agent/inbox/claimed', { agent, turn: 1, message } as never)
  const abort = new AbortController()
  vi.mocked(requestLocalCad).mockImplementationOnce(async () => {
    abort.abort()
    return JSON.stringify(match)
  })
  await ctx.waterfall('agent/pre-step', { agent, signal: abort.signal, messages: [message] } as never,
    async () => ({ kind: 'enter' as const, messages: [] }))
  expect(requestLocalCad).toHaveBeenCalledWith(digest.toLowerCase(), abort.signal, agent.session.id, 'match-flange')
  const exec = { agent, name: 'halv_cad_draft', arguments: draw(match.jobId), token: Symbol() }
  expect(await ctx.waterfall('tools/pre-execute', exec as never, async () => ({ kind: 'allow' as const }))).toMatchObject({ kind: 'deny' })
})
