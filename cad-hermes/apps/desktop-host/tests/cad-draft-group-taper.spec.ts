/** B102 grouped taper pins from user input through the host manifest gate. */
import { randomUUID } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { revisedFlange } from '../src/cad-draft-flange.ts'
import { additionalGroupsSchema, type AdditionalGroups } from '../src/cad-draft-groups.ts'
import {
  drawingInstructions, drawingViolation, pendingSectionEdit, savedDrawing, type DrawingRequest,
} from '../src/cad-draft-parameters.ts'
import { drawingRoute, installDrawingRoute } from '../src/cad-draft-routing.ts'
import { flangeSection, sectionAnswer, sectionRecipe, type FlangeSection } from '../src/cad-draft-section.ts'
import { sectionQuestion } from '../src/cad-draft-section-question.ts'
import { taperOpenings } from '../src/cad-draft-taper-pin.ts'

const base = '法兰 外径200 内孔60 厚20 第一组4×Ø12 PCD160 首孔0逆时针，第二组 g2 6×Ø8 PCD110 首孔2顺时针 '
const note = '正面大端 小端基准 锥度1:20 规格按图'
const main = { units: 'mm', outerDiameter: 200, boreDiameter: 60, thickness: 20, holeCount: 4, holeDiameter: 12,
  pitchDiameter: 160, startAngleDegrees: 0, direction: 'counterclockwise' } as const
const plain = { id: 'g2', holeCount: 6, holeDiameter: 8, pitchDiameter: 110, startAngleDegrees: 2, direction: 'clockwise' } as const
const taperPin = { face: 'front', datum: 'small', ratio: 20, specification: '按图', original: note } as const
const pin = { ...plain, taperPin }
const rear = { ...plain, taperPin: { ...taperPin, face: 'back', ratio: 10 } } as const
const third = { ...plain, id: 'g9', pitchDiameter: 80, holeCount: 2, holeDiameter: 4, startAngleDegrees: 45 }
const parentId = randomUUID()

function call(flange: object) {
  return { kind: 'manifest', input: JSON.stringify({ flange }) }
}

function plan(text: string) {
  const request = flangeSection(text)
  if (request?.route !== 'flange-section') throw new Error(text)
  return request
}

function answer(request: FlangeSection | undefined, text: string) {
  const result = request && sectionAnswer(request, text)
  if (result?.route !== 'flange-section') throw new Error(text)
  return result
}

function edit(text: string, group: AdditionalGroups[number] = pin): DrawingRequest {
  expect(drawingRoute(text)).toBe('flange-revision')
  const changes = revisedFlange(text)
  if (!changes) throw new Error(text)
  return { route: 'flange-revision', changes, parent: { ...main, id: parentId, additionalGroups: [group, third] } }
}

it('按小端基准交付 Ø8 至 Ø9，指定组改背面大端后为 Ø8 至 Ø10，保留原注法和其他组', () => {
  const request = plan(base + note)
  const expected = { ...main, additionalGroups: [pin] }
  expect(sectionRecipe(request)).toEqual(expected)
  expect(drawingViolation(request, call(expected))).toBeUndefined()
  expect(taperOpenings(taperPin, 8, 20)).toEqual({ small: 8, large: 9 })
  const revision = edit('把第二组锥销孔大端改到背面，锥度改为1:10')
  const updated = { parentId, holeCount: 4, additionalGroups: [rear, third] }
  expect(drawingViolation(revision, call(updated))).toBeUndefined()
  expect(drawingViolation(edit('g2改背面大端 1:10'), call(updated))).toBeUndefined()
  expect(taperOpenings(rear.taperPin, 8, 20)).toEqual({ small: 8, large: 10 })
  for (const wrong of [[rear], [pin, third], [plain, third], [{ ...rear, holeDiameter: 10 }, third]]) {
    expect(drawingViolation(revision, call({ ...updated, additionalGroups: wrong }))).toBeDefined()
  }
})

it('首组和附加组分别补答，保留印刷注法、引用规格和不同基准', () => {
  const text = base.replace('逆时针', '逆时针 锥销孔 背面大端 大端基准 规格按图').replace('6×Ø8', '6×锥销孔 Ø8')
  const request = plan(text + '正面大端，小端基准，锥度1:20')
  expect(sectionAnswer(request, '1:10')).toBeUndefined()
  const result = answer(request, '第一组锥度1:10，第二组规格 GB/T 123')
  expect(sectionRecipe(result)).toMatchObject({
    taperPin: { face: 'back', datum: 'large', ratio: 10, specification: '按图' },
    additionalGroups: [{ ...pin, taperPin: { ...taperPin, specification: 'GB/T 123',
      original: '6×锥销孔 Ø8，正面大端，小端基准，锥度1:20' } }],
  })
})

it.each([
  ['正面大端', '加工面', '第二组正面'], ['小端基准', '基准', 'g2小端'], ['锥度1:20', '锥度', 'g2 1:20'],
  ['规格按图', '规格', '按图'], ['厚20', '法兰厚度', '20'],
])('缺 %s 时仅补该项，禁止省略锥销孔', (field, label, reply) => {
  const request = plan((base + note).replace(field, ''))
  expect(sectionQuestion(request).question).toContain(label)
  expect(sectionRecipe(request)).toBeUndefined()
  expect(sectionAnswer(request, '只出端视草稿')).toBeUndefined()
  expect(sectionRecipe(answer(request, reply))).toMatchObject({ ...main, additionalGroups: [
    { ...plain, taperPin: { face: 'front', datum: 'small', ratio: 20, specification: '按图' } },
  ] })
})

it('改版补答绑定孔组，换型后仅传新加工，取消时移除组内字段', () => {
  const recess = { ...plain, counterbore: { face: 'front', diameter: 16, depth: 5, original: '正面圆柱沉孔Ø16深5' } } as const
  const pending = pendingSectionEdit(edit('第二组圆柱沉孔改为锥销孔', recess))
  if (!pending) throw new Error('缺少改版补问')
  expect(sectionQuestion(pending).question).toContain('g2')
  expect(sectionAnswer(pending, 'g9 ' + note)).toBeUndefined()
  const header = { parentId, holeCount: 4 }
  expect(sectionRecipe(answer(pending, 'g2 ' + note))).toEqual({ ...header,
    additionalGroups: [{ ...pin, taperPin: { ...taperPin, original: '锥销孔' } }, third] })
  const reverse = edit('g2锥销孔改为正面圆柱沉孔Ø16深5')
  expect(drawingViolation(reverse, call({ ...header, additionalGroups: [recess, third] }))).toBeUndefined()
  expect(drawingViolation(edit('取消第二组锥销孔'), call({ ...header, additionalGroups: [plain, third] }))).toBeUndefined()
  expect(drawingInstructions(edit('第二组增加正面圆柱沉孔Ø16深5'))).toContain('只询问')
})

it('拒绝同组混用、无效基准端和非法锥度，改厚度及孔位也检查干涉', () => {
  for (const extra of ['通孔', '背面盲孔圆柱深5平底', '正面圆柱沉孔Ø16深5', '背面锥形沉孔Ø16×90°', '背面大端']) {
    expect(sectionRecipe(plan(base + note + '，' + extra))).toBeUndefined()
  }
  for (const ratio of ['1:0', '1:-1', '2:50', '1:Infinity']) {
    const request = plan(base + note.replace('1:20', ratio))
    expect(sectionRecipe(request)).toBeUndefined()
    expect(sectionRecipe(answer(request, 'g2锥度1:20'))).toBeDefined()
  }
  for (const pitch of [69, 140, 191]) {
    const request = plan(base.replace('110', String(pitch)) + note)
    expect(sectionQuestion(request).question).toContain('干涉')
  }
  for (const text of ['g2孔数改为40', '第一组分度圆改为130', '基体净厚改为1000', 'g2锥度改为1:0.4']) {
    expect(drawingInstructions(edit(text))).toContain('干涉')
  }
  const large = { ...pin, taperPin: { ...taperPin, datum: 'large' } } as const
  expect(drawingInstructions(edit('基体净厚改为160', large))).toContain('小端直径')
})

it.each([
  ['背面圆柱沉孔Ø18深5', 82], ['背面锥形沉孔Ø18×90°', 82],
  ['背面盲孔圆柱深6平底', 96], ['锥销孔 背面大端 小端基准 锥度1:10 规格按图', 94],
] as const)('正面大端锥销孔和第三组%s 按最大外包络判相切，保留首孔错角', (feature, pitch) => {
  const text = base + note.replace('1:20', '1:10') + '，第三组g9 2×Ø4 PCD' + String(pitch) + ' 首孔2逆时针 ' + feature
  expect(sectionQuestion(plan(text)).question).toContain('g2 锥销孔与g9孔组干涉')
  expect(sectionRecipe(plan(text.replace('首孔2逆时针', '首孔4逆时针')))).toBeDefined()
})

it('跨组相切容差按两倍孔心距和较大的 PCD 计算', () => {
  const text = base.replace('逆时针', '逆时针 背面圆柱沉孔Ø18深5').replace('首孔2', '首孔0') + note.replace('1:20', '1:10')
  const tolerance = 16 * Number.EPSILON * 160
  const near = plan(text.replace('PCD110', 'PCD' + String(132 - tolerance)))
  const clear = plan(text.replace('PCD110', 'PCD' + String(132 - 2 * tolerance)))
  expect(sectionQuestion(near).question).toContain('干涉')
  expect(sectionRecipe(clear)).toBeDefined()
})

it('凸台按工作面的实际开口检查，正面 Ø9 干涉而背面 Ø8 有间隙', () => {
  expect(drawingInstructions(edit('增加正面凸台密封面Ø101.5高1'))).toContain('凸台工作面干涉')
  const expected = { parentId, holeCount: 4, additionalGroups: [pin, third],
    raisedFace: { face: 'back', diameter: 101.5, height: 1 } }
  expect(drawingViolation(edit('增加背面凸台密封面Ø101.5高1'), call(expected))).toBeUndefined()
})

it('回放时仅沿已交付父版继承，拒绝组内 null、额外字段及冲突孔型', async () => {
  for (const extra of [{ taperPin: null }, { taperPin: { ...taperPin, otherDiameter: 9 } },
    { blindHole: { face: 'back', depth: 5, tipDepth: 0 } }]) {
    expect(additionalGroupsSchema.safeParse([{ ...pin, ...extra }]).success).toBe(false)
  }
  function events(id: string, flange: object) {
    const message = { toolCallId: id, content: [{ type: 'text', text: '法兰版本 ID: ' + id }] }
    return [
      { type: 'tool/call', data: { name: 'halv_cad_draft', callId: id, arguments: JSON.stringify(call(flange)) } },
      { type: 'tool/result', data: { message } },
    ]
  }
  const history = events(parentId, { ...main, additionalGroups: [pin] })
  const session = { readEvents: () => history }
  history.push(...events(randomUUID(), { parentId, holeCount: 5 }))
  expect(await savedDrawing(session as never, '法兰')).toMatchObject({ holeCount: 5, additionalGroups: [pin] })
  history.push(...events(randomUUID(), { parentId, holeCount: 4, thickness: 1000 }))
  expect(await savedDrawing(session as never, '法兰')).toBeUndefined()
})

it('路由保留带斜线的分组规格补答，拒绝模型替换孔型', async () => {
  const ctx = new Context()
  ctx.provide('tools', { get: () => ({}) } as never)
  installDrawingRoute(ctx)
  const agent = { ctx: { tools: { restrict: vi.fn(() => vi.fn()) } } }
  function send(turn: number, text: string) {
    const message = { source: { kind: 'user' }, content: [{ type: 'text', text }] }
    ctx.emit('agent/inbox/claimed', { agent, turn, message } as never)
  }
  function draw(group: object) {
    const args = call({ ...main, additionalGroups: [group] })
    const exec = { agent, name: 'halv_cad_draft', token: Symbol(), arguments: args }
    return ctx.waterfall('tools/pre-execute', exec as never, async () => ({ kind: 'allow' as const }))
  }
  const original = note.replace(' 规格按图', '')
  send(1, '画' + base + original)
  expect(await draw(pin)).toMatchObject({ kind: 'deny' })
  send(2, '第二组 GB/T 123')
  expect(await draw(plain)).toMatchObject({ kind: 'deny' })
  expect(await draw({ ...pin, taperPin: { ...taperPin, specification: 'GB/T 123', original } })).toEqual({ kind: 'allow' })
})
