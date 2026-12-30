/** B102/S02 同组盲孔的宿主路由、补答与法兰改版。 */
import { randomUUID } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { flangeRecipe } from '../../desktop/src/cad-flange-manifest.ts'
import { resolvePart } from '../../desktop/src/cad-part-version.ts'
import { flangeEndView, revisedFlange } from '../src/cad-draft-flange.ts'
import {
  drawingInstructions, drawingViolation, missingDrawingContext, pendingSectionEdit, type DrawingRequest,
} from '../src/cad-draft-parameters.ts'
import { drawingRoute, installDrawingRoute } from '../src/cad-draft-routing.ts'
import { sectionQuestion } from '../src/cad-draft-section-question.ts'
import {
  flangeSection, needsSectionAnswer, sectionAnswer, sectionQuestionId, sectionRecipe, type FlangeSection,
} from '../src/cad-draft-section.ts'

const subject = '带内孔法兰端视图和A-A全剖，单位mm，外径100，内孔40，4个Ø8盲孔均布在Ø75分度圆上，首孔在正X轴，逆时针编号'
const base = subject + '，基体净厚16，'
const original = '正面盲孔圆柱深8，钻尖深2'
const full = base + original + '，正面凸台密封面Ø50高1'
const group = {
  units: 'mm', outerDiameter: 100, boreDiameter: 40, holeCount: 4, holeDiameter: 8, pitchDiameter: 75,
  startAngleDegrees: 0, direction: 'counterclockwise', thickness: 16,
} as const
const blindHole = { face: 'front', depth: 8, tipDepth: 2, original } as const
const raisedFace = { face: 'front', diameter: 50, height: 1 } as const
const parent = { id: randomUUID(), ...group, blindHole }
const edit = { parentId: parent.id, holeCount: 4 }

function section(text: string) {
  const plan = flangeSection(text)
  if (plan?.route !== 'flange-section') throw new Error('缺少法兰剖视路由：' + text)
  return plan
}

function reply(plan: FlangeSection, answer: string) {
  const result = sectionAnswer(plan, answer)
  if (result?.route !== 'flange-section') throw new Error('缺少补答后的剖视参数：' + answer)
  return result
}

function call(flange: object) {
  return { kind: 'manifest', input: JSON.stringify({ flange }) }
}

type Revision = Extract<DrawingRequest, { route: 'flange-revision' }>
function revision(text: string, prior: NonNullable<Revision['parent']> = parent): Revision {
  expect(drawingRoute(text)).toBe('flange-revision')
  const changes = revisedFlange(text)
  if (!changes) throw new Error('缺少改图参数：' + text)
  return { route: 'flange-revision', changes, parent: prior }
}

it('按验收原句生成同组盲孔及 RF，拒绝通孔、盲法兰替代和原注法丢失', () => {
  expect(drawingRoute(full)).toBe('flange-section')
  expect(drawingRoute('画' + full)).toBe('flange-section')
  expect(flangeEndView(subject.replace('和A-A全剖', ''))).toBeUndefined()
  const plan = section(full)
  const expected = { ...group, raisedFace, blindHole }
  expect(sectionRecipe(plan)).toEqual(expected)
  expect(flangeRecipe.parse(sectionRecipe(plan))).toEqual(expected)
  expect(drawingViolation(plan, call(expected))).toBeUndefined()
  for (const wrong of [
    { ...group, raisedFace }, { ...expected, kind: 'blind', boreDiameter: 0 },
    { ...expected, blindHole: { ...blindHole, original: undefined } }, { ...expected, blindHole: { ...blindHole, tipDepth: 0 } },
    { ...expected, counterbore: { diameter: 12, depth: 2, face: 'front' } },
  ]) expect(drawingViolation(plan, call(wrong))).toBeDefined()
})

it('盲法兰可用背面平底盲孔，保留原文，异面 RF 不受孔组开口限制', () => {
  const note = '背面盲孔 有效圆柱深 8.125 mm, 平底'
  const text = base.replace('带内孔', '盲').replace('内孔40，', '') + note + '，正面RFØ70高1'
  const expected = { ...group, kind: 'blind', boreDiameter: 0, raisedFace: { ...raisedFace, diameter: 70 },
    blindHole: { face: 'back', depth: 8.125, tipDepth: 0, original: note } }
  expect(flangeRecipe.parse(sectionRecipe(section(text)))).toEqual(expected)
  expect(sectionRecipe(section(text.replace('背面', '正面')))).toBeUndefined()
})

it.each([
  ['首孔在正X轴，', '首孔方向', '首孔在正X轴'], ['逆时针编号，', '编号方向', '逆时针编号'],
  ['基体净厚16，', '基体净厚', '16'], ['正面盲孔', '加工面', '正面'],
  ['圆柱深8', '圆柱深', '有效深8'], ['，钻尖深2', '钻尖深', '钻尖深2'],
])('缺少 %s 时拦截出图，补答后保留其余要求', (omit, field, answer) => {
  const pending = section(full.replace(omit, ''))
  expect(drawingInstructions(pending)).toContain(field)
  expect(needsSectionAnswer(pending)).toBe(true)
  expect(sectionRecipe(pending)).toBeUndefined()
  expect(sectionAnswer(pending, '只出端视草稿')).toBeUndefined()
  expect(drawingViolation(pending, call(group))).toBeDefined()
  const question = sectionQuestion(pending)
  expect(question.options).not.toContainEqual({ label: '只出端视草稿' })
  expect(sectionQuestionId({ questions: [question] }, pending)).toBe('flange_blind_hole')
  expect(sectionRecipe(reply(pending, answer))).toMatchObject({
    ...group, raisedFace, blindHole: { face: 'front', depth: 8, tipDepth: 2 },
  })
})

it.each([100, 101])('异面盲孔的 RF 直径 %s 达到或超过法兰外径时追问，补答后保留孔组', (diameter) => {
  const pending = section(base + original + `，背面RFØ${diameter}高1`)
  expect(needsSectionAnswer(pending)).toBe(true)
  expect(sectionQuestion(pending).question).toContain('小于法兰外径')
  expect(sectionRecipe(pending)).toBeUndefined()
  expect(sectionRecipe(reply(pending, '凸台直径99'))).toEqual({
    ...group, blindHole, raisedFace: { face: 'back', diameter: 99, height: 1 },
  })
})

it('区分 RF 工作面与盲孔加工面，保留多轮补答', () => {
  const pending = section(subject + '，凸台密封面Ø50高1')
  expect(sectionAnswer(pending, '正面')).toBeUndefined()
  expect(sectionAnswer(pending, '8')).toBeUndefined()
  const next = reply(pending, '加工面背面，工作面正面，基体净厚16，圆柱深8')
  expect(sectionRecipe(next)).toBeUndefined()
  expect(sectionRecipe(reply(next, '平底'))).toMatchObject({
    ...group, raisedFace, blindHole: { face: 'back', depth: 8, tipDepth: 0 },
  })
})

it.each([
  '正面盲孔深8，钻尖深2', '正面盲孔总深10，钻尖深2', '正面盲孔圆柱深8，钻尖角118°',
  '正面盲孔圆柱深8，钻尖深0', '正面盲孔圆柱深8.0001，平底', '正面盲孔圆柱深8，钻尖深2.0001',
  '正面盲孔圆柱深0，平底', '正面盲孔圆柱深16，平底', '正面盲孔圆柱深15.999，钻尖深0.001',
  original + '，背面', original + '，平底', original + '，正面沉孔Ø12深2', original + '，背面锥形沉孔Ø12×90°',
])('禁止自动推算或忽略 %s', (note) => {
  const plan = section(base + note)
  expect(needsSectionAnswer(plan)).toBe(true)
  expect(sectionRecipe(plan)).toBeUndefined()
  expect(drawingViolation(plan, call(group))).toBeDefined()
})

it('拒绝通孔与盲孔混述，模糊深度只接受明确的圆柱深补答', () => {
  expect(sectionRecipe(section(full.replace('Ø8盲孔', 'Ø8通孔')))).toBeUndefined()
  const pending = section(full.replace('圆柱深8', '总深10'))
  expect(sectionAnswer(pending, '8')).toBeUndefined()
  expect(sectionRecipe(reply(pending, '圆柱深8'))).toMatchObject({ blindHole: { depth: 8, tipDepth: 2 } })
})

it.each([
  ['把盲孔改到背面', { ...blindHole, face: 'back' }], ['盲孔有效深改成9', { ...blindHole, depth: 9 }],
  ['盲孔钻尖深改为1.5', { ...blindHole, tipDepth: 1.5 }], ['盲孔改为平底', { ...blindHole, tipDepth: 0 }],
  ['取消盲孔', null], ['把盲孔改为通孔', null],
] as const)('改图 %s 只接受指定字段和完整盲孔对象', async (text, value) => {
  const request = revision(text)
  const flange = { ...edit, blindHole: value }
  expect(drawingViolation(request, call(flange))).toBeUndefined()
  expect(drawingViolation(request, call(edit))).toBeDefined()
  const first = await resolvePart({ flange: { ...group, blindHole } }, 'session', parent.id)
  const next = await resolvePart({ flange }, 'session', randomUUID(), async () => first)
  expect(next.flange?.recipe.blindHole).toEqual(value ?? undefined)
})

it('改孔数继承盲孔，厚度或孔型冲突先询问', () => {
  const count = revision('把盲孔数改为6')
  expect(drawingViolation(count, call({ ...edit, holeCount: 6 }))).toBeUndefined()
  expect(drawingViolation(count, call({ ...edit, holeCount: 6, blindHole: null }))).toBeDefined()
  expect(missingDrawingContext(revision('基体净厚改为10'))).toContain('净厚')
  expect(missingDrawingContext(revision('把通孔直径改为Ø10'))).toContain('盲孔')
  const pending = pendingSectionEdit(revision('把盲孔圆柱深改为14'))
  if (!pending) throw new Error('缺少穿透检查')
  expect(sectionRecipe(reply(pending, '钻尖深1'))).toEqual({ ...edit, blindHole: { ...blindHole, depth: 14, tipDepth: 1 } })
})

it('从圆柱沉孔切换到盲孔并补齐底部要求，显式清除父版沉孔', () => {
  const prior = { id: parent.id, ...group, counterbore: { face: 'front' as const, diameter: 12, depth: 3 } }
  const text = '把圆柱沉孔改为背面盲孔圆柱深8'
  const pending = pendingSectionEdit(revision(text, prior))
  if (!pending) throw new Error('缺少孔底追问')
  const plan = reply(pending, '平底')
  const expected = { ...edit, counterbore: null, blindHole: { face: 'back', depth: 8, tipDepth: 0, original: text } }
  expect(sectionRecipe(plan)).toEqual(expected)
  expect(drawingViolation(plan, call({ ...expected, counterbore: undefined }))).toBeDefined()
  expect(drawingViolation(revision('把盲孔改为正面圆柱沉孔Ø12深3'), call({ ...edit, blindHole: null, counterbore: prior.counterbore }))).toBeUndefined()
})

it('切换锥形沉孔时双向清除原加工，拒绝叠加', () => {
  const countersink = { face: 'front' as const, diameter: 12, angleDegrees: 90 }
  const prior = { id: parent.id, ...group, countersink }
  const text = '把锥形沉孔改为正面盲孔圆柱深8，钻尖深2'
  const request = revision(text, prior)
  const updated = { ...edit, blindHole: { ...blindHole, original: text } }
  expect(drawingViolation(request, call(updated))).toBeDefined()
  expect(drawingViolation(request, call({ ...updated, countersink: null }))).toBeUndefined()
  expect(missingDrawingContext(revision('增加正面盲孔圆柱深8，平底', prior))).toContain('沉孔')
  const reverse = revision('把盲孔改为正面锥形沉孔Ø12×90°')
  expect(drawingViolation(reverse, call({ ...edit, countersink, blindHole: null }))).toBeUndefined()
})

it('宿主拦截缺项和通孔替代，补答后仅放行一次完整盲孔清单', async () => {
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
  send(base + '正面盲孔圆柱深8', 1)
  expect(await draw(group)).toMatchObject({ kind: 'deny', info: { code: 'CAD_FLANGE_BLIND_HOLE_REQUIRED' } })
  send('只出端视草稿', 2)
  expect(await draw(group)).toMatchObject({ kind: 'deny' })
  send('平底', 3)
  expect(await draw(group)).toMatchObject({ kind: 'deny' })
  const confirmed = { ...group, blindHole: { ...blindHole, tipDepth: 0, original: '正面盲孔圆柱深8' } }
  expect(await draw(confirmed)).toEqual({ kind: 'allow' })
  expect(await draw(confirmed)).toMatchObject({ kind: 'deny' })
})
