/** B102 single-group taper pins, clarification and saved-version routing. */
import { randomUUID } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { taperPinIssue } from '../../desktop/src/cad-flange.ts'
import { flangeEndView, revisedFlange } from '../src/cad-draft-flange.ts'
import {
  drawingViolation, missingDrawingContext, pendingSectionEdit, savedDrawing, type DrawingRequest,
} from '../src/cad-draft-parameters.ts'
import { drawingRoute, installDrawingRoute } from '../src/cad-draft-routing.ts'
import { sectionQuestion } from '../src/cad-draft-section-question.ts'
import {
  flangeSection, needsSectionAnswer, sectionAnswer, sectionQuestionId, sectionRecipe, type FlangeSection,
} from '../src/cad-draft-section.ts'

const subject = '带内孔法兰端视图和A-A全剖，单位mm，外径100，内孔40，2个Ø3锥销孔均布在Ø75分度圆上，首孔在正X轴，逆时针编号'
const original = '正面大端，小端基准，锥度1:50，规格按图'
const full = subject + '，基体净厚16，' + original
const group = {
  units: 'mm', outerDiameter: 100, boreDiameter: 40, holeCount: 2, holeDiameter: 3, pitchDiameter: 75,
  startAngleDegrees: 0, direction: 'counterclockwise', thickness: 16,
} as const
const taperPin = { face: 'front', datum: 'small', ratio: 50, specification: '按图', original } as const
const parent = { id: randomUUID(), ...group, taperPin }
const edit = { parentId: parent.id, holeCount: 2 }

function section(text: string) {
  const plan = flangeSection(text)
  if (plan?.route !== 'flange-section') throw new Error('缺少法兰剖视路由')
  return plan
}

function reply(plan: FlangeSection | undefined, answer: string) {
  const result = plan && sectionAnswer(plan, answer)
  if (result?.route !== 'flange-section') throw new Error('未识别补答 ' + answer)
  return result
}

function call(flange: object) {
  return { kind: 'manifest', input: JSON.stringify({ flange }) }
}

type Revision = Extract<DrawingRequest, { route: 'flange-revision' }>
function revision(text: string, prior: NonNullable<Revision['parent']> = parent): Revision {
  expect(drawingRoute(text)).toBe('flange-revision')
  const changes = revisedFlange(text)
  if (!changes) throw new Error('未识别改图 ' + text)
  return { route: 'flange-revision', changes, parent: prior }
}

it('按原句路由并锁定标称端、规格和原注法，拒绝通孔替代', () => {
  expect(drawingRoute(full)).toBe('flange-section')
  expect(flangeEndView(subject.replace('和A-A全剖', ''))).toBeUndefined()
  const plan = section(full)
  expect(sectionRecipe(plan)).toEqual({ ...group, taperPin })
  expect(drawingViolation(plan, call({ ...group, taperPin }))).toBeUndefined()
  expect(drawingViolation(plan, call(group))).toBeDefined()
  for (const patch of [{ datum: 'large' }, { ratio: 5 }, { specification: '自定' }, { original: undefined }]) {
    expect(drawingViolation(plan, call({ ...group, taperPin: { ...taperPin, ...patch } }))).toBeDefined()
  }
})

it.each([
  ['基体净厚16，', '基体净厚', '16'], ['正面大端，', '加工面', '正面'], ['小端基准，', '基准', '小端'],
  ['锥度1:50，', '锥度', '1:50'], ['，规格按图', '引用规格', '按图'],
])('缺少 %s 时仅追问对应字段', (field, label, answer) => {
  const pending = section(full.replace(field, ''))
  const question = sectionQuestion(pending)
  expect(question.question).toContain(label)
  expect(sectionQuestionId({ questions: [question] }, pending)).toBe('flange_taper_pin')
  expect(sectionRecipe(pending)).toBeUndefined()
  expect(sectionAnswer(pending, '只出端视草稿')).toBeUndefined()
  expect(sectionRecipe(reply(pending, answer))).toMatchObject({ ...group, taperPin: { face: 'front', datum: 'small', ratio: 50, specification: '按图' } })
})

it('从图纸原注法读取数量和标称径，支持补充分度圆并保留原文', () => {
  const text = full.replace('2个Ø3锥销孔', '2×锥销孔 Ø3')
  const expected = { ...group, taperPin: { ...taperPin, original: '2×锥销孔 Ø3，' + original } }
  expect(sectionRecipe(section(text))).toEqual({
    ...group, taperPin: { ...taperPin, original: '2×锥销孔 Ø3均布在Ø75分度圆上，' + original },
  })
  expect(sectionRecipe(section(text.replace('均布', '，均布')))).toEqual(expected)
  const pending = section(text.replace('均布在Ø75分度圆上', ''))
  expect(sectionQuestion(pending).question).toContain('均布孔的分度圆直径')
  expect(sectionQuestion(pending).question).not.toContain('孔数')
  expect(sectionRecipe(pending)).toBeUndefined()
  expect(sectionRecipe(reply(pending, '均布在Ø75分度圆上'))).toEqual(expected)
})

it('保留引用规格内部空格和斜线，支持多轮补充端视、净厚及两端定义', () => {
  const plan = section(subject.replace('，内孔40', ''))
  const first = reply(plan, '内孔40，背面大端')
  const second = reply(first, '大端基准，锥度1：50，规格GB/T 123')
  expect(sectionRecipe(reply(second, '基体净厚16'))).toMatchObject({
    ...group, taperPin: { face: 'back', datum: 'large', ratio: 50, specification: 'GB/T 123' },
  })
  expect(drawingRoute(full.replace('按图', 'GB/T 123'))).toBe('flange-section')
  expect(sectionRecipe(reply(section(full.replace('，规格按图', '')), 'GB/T 123'))).toMatchObject({
    taperPin: { specification: 'GB/T 123' },
  })
})

it.each(['锥度1:0', '锥度1:-5', '锥度2:50', '锥度1:Infinity'])('拦截无效比例 %s 并可纠正', (value) => {
  const plan = section(full.replace('锥度1:50', value))
  expect(sectionRecipe(plan)).toBeUndefined()
  expect(sectionRecipe(reply(plan, '锥度1:50'))).toMatchObject({ taperPin: { ratio: 50 } })
})

it.each(['默认', '待定', 'A'.repeat(41), 'A\nB'])('拒绝无效引用规格 %s', (value) => {
  expect(sectionRecipe(section(full.replace('按图', value)))).toBeUndefined()
})

it.each(['盲孔圆柱深5', '背面锥形沉孔Ø6×90°', '正面圆柱沉孔Ø6深3', '背面大端'])('同组混用或重复 %s 时拒绝出图', (extra) => {
  expect(needsSectionAnswer(section(full + '，' + extra))).toBe(true)
})

it('大端基准时小端须为正，RF 按所在面的实际开口判定', () => {
  const large = full.replace('小端基准', '大端基准')
  for (const ratio of [4, 50]) {
    const plan = section(large.replace('1:50', '1:' + String(ratio)))
    const issue = taperPinIssue({ ...taperPin, datum: 'large', ratio }, 3, 16)
    expect(needsSectionAnswer(plan)).toBe(!!issue)
  }
  expect(needsSectionAnswer(section(full + '，正面凸台密封面Ø71.8高1'))).toBe(true)
  expect(needsSectionAnswer(section(full + '，背面凸台密封面Ø71.8高1'))).toBe(false)
})

it.each([
  ['把锥销孔大端改到背面', { face: 'back' }], ['锥销孔基准改为大端', { datum: 'large' }],
  ['锥销孔锥度改为1:20', { ratio: 20 }], ['把锥销孔规格改为GB/T 123', { specification: 'GB/T 123' }],
] as const)('改图 %s 合并原版，拒绝局部对象', (text, patch) => {
  const plan = revision(text)
  expect(drawingViolation(plan, call({ ...edit, taperPin: { ...taperPin, ...patch } }))).toBeUndefined()
  expect(drawingViolation(plan, call({ ...edit, taperPin: patch }))).toBeDefined()
})

it('改孔数时继承，取消传 null，原孔型不匹配时拦截', () => {
  const count = revision('锥销孔数改为4')
  expect(drawingViolation(count, call({ ...edit, holeCount: 4 }))).toBeUndefined()
  expect(drawingViolation(count, call({ ...edit, holeCount: 4, taperPin: null }))).toBeDefined()
  expect(drawingViolation(revision('锥销孔直径改为Ø4'), call({ ...edit, holeDiameter: 4 }))).toBeUndefined()
  expect(drawingViolation(revision('取消锥销孔'), call({ ...edit, taperPin: null }))).toBeUndefined()
  expect(missingDrawingContext(revision('取消锥销孔', { ...group, id: parent.id }))).toContain('没有锥销孔')
  expect(missingDrawingContext(revision('把通孔直径改为Ø5'))).toContain('锥销孔')
})

it('切换盲孔后补答保留显式清除，反向切换同样清除锥销孔', () => {
  const prior = { id: parent.id, ...group, blindHole: { face: 'front', depth: 8, tipDepth: 0 } } as const
  const text = '把盲孔改为锥销孔'
  const pending = pendingSectionEdit(revision(text, prior))
  expect(sectionRecipe(reply(pending, original))).toEqual({ ...edit, blindHole: null, taperPin: { ...taperPin, original: text } })
  const reverse = '锥销孔改成正面盲孔圆柱深8，平底'
  const expected = call({ ...edit, taperPin: null, blindHole: { ...prior.blindHole, original: reverse } })
  expect(drawingViolation(revision(reverse), expected)).toBeUndefined()
})

it.each([
  ['圆柱沉孔', 'counterbore', '正面圆柱沉孔Ø6深3', { face: 'front', diameter: 6, depth: 3 }],
  ['锥形沉孔', 'countersink', '正面锥形沉孔Ø6×90°', { face: 'front', diameter: 6, angleDegrees: 90 }],
] as const)('显式切换 %s 时同步清除旧字段', (name, key, note, value) => {
  const prior = { id: parent.id, ...group, [key]: value }
  const text = '把' + name + '改为锥销孔，' + original
  const changed = { ...edit, [key]: null, taperPin: { ...taperPin, original: text } }
  expect(drawingViolation(revision(text, prior), call(changed))).toBeUndefined()
  expect(drawingViolation(revision('锥销孔改为' + note), call({ ...edit, taperPin: null, [key]: value }))).toBeUndefined()
  expect(missingDrawingContext(revision('增加锥销孔，' + original, prior))).toContain('沉孔')
})

it('沿成功交付链继承锥销孔，清除后不再恢复', async () => {
  const events: object[] = []
  async function save(id: string, flange: object) {
    const data = { turn: events.length + 1, step: 1 }
    events.push({ type: 'tool/call', data: { ...data, name: 'halv_cad_draft', callId: id, arguments: JSON.stringify(call(flange)) } })
    const message = { toolCallId: id, content: [{ type: 'text', text: '法兰版本 ID: ' + id }] }
    events.push({ type: 'tool/result', data: { ...data, message } })
    return savedDrawing({ readEvents: async () => events } as never, '法兰')
  }
  await save(parent.id, { ...group, taperPin })
  const next = randomUUID()
  expect(await save(next, { ...edit, holeCount: 4 })).toMatchObject({ taperPin, holeCount: 4 })
  const cleared = await save(randomUUID(), { parentId: next, holeCount: 4, taperPin: null })
  expect(cleared).toMatchObject({ holeCount: 4, holeDiameter: 3, thickness: 16 })
  expect(cleared).not.toHaveProperty('taperPin')
})

it('路由在补齐规格前禁用绘图，补答后只允许一次完整调用', async () => {
  const ctx = new Context()
  ctx.provide('tools', { get: () => ({}) } as never)
  installDrawingRoute(ctx)
  const agent = { ctx: { tools: { restrict: vi.fn(() => vi.fn()) } } }
  function send(text: string, turn: number) {
    const message = { source: { kind: 'user' }, content: [{ type: 'text', text }] }
    ctx.emit('agent/inbox/claimed', { agent, turn, message } as never)
  }
  function draw(flange: object) {
    const exec = { agent, name: 'halv_cad_draft', token: Symbol(), arguments: call(flange) }
    return ctx.waterfall('tools/pre-execute', exec as never, async () => ({ kind: 'allow' as const }))
  }
  send(full.replace('，规格按图', ''), 1)
  expect(await draw(group)).toMatchObject({ kind: 'deny', info: { code: 'CAD_FLANGE_TAPER_PIN_REQUIRED' } })
  send('只出端视草稿', 2)
  expect(await draw(group)).toMatchObject({ kind: 'deny' })
  send('按图', 3)
  const confirmed = { ...group, taperPin: { ...taperPin, original: original.replace('，规格按图', '') } }
  expect(await draw(group)).toMatchObject({ kind: 'deny' })
  expect(await draw(confirmed)).toEqual({ kind: 'allow' })
  expect(await draw(confirmed)).toMatchObject({ kind: 'deny' })
})
