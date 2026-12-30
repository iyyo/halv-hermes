/** B102 additional cylindrical and conical recesses, including tool-call enforcement. */
import { randomUUID } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { flangeRecipe } from '../../desktop/src/cad-flange-manifest.ts'
import { resolvePart } from '../../desktop/src/cad-part-version.ts'
import { revisedFlange } from '../src/cad-draft-flange.ts'
import type { AdditionalGroups } from '../src/cad-draft-groups.ts'
import {
  drawingInstructions, drawingViolation, pendingSectionEdit, savedDrawing, type DrawingRequest,
} from '../src/cad-draft-parameters.ts'
import { drawingRoute, installDrawingRoute } from '../src/cad-draft-routing.ts'
import { flangeSection, sectionAnswer, sectionRecipe, type FlangeSection } from '../src/cad-draft-section.ts'
import { sectionQuestion } from '../src/cad-draft-section-question.ts'

const base = '法兰 外径200 内孔60 厚20 第一组4×Ø12 PCD160 首孔0逆时针，第二组g2 6×Ø8 PCD110 首孔2顺时针 '
const cylinder = '背面圆柱沉孔直径16深5'
const cone = '正面锥形沉孔大端直径16全角90°'
const main = { units: 'mm', outerDiameter: 200, boreDiameter: 60, thickness: 20, holeCount: 4, holeDiameter: 12,
  pitchDiameter: 160, startAngleDegrees: 0, direction: 'counterclockwise' } as const
const plain = { id: 'g2', holeCount: 6, holeDiameter: 8, pitchDiameter: 110, startAngleDegrees: 2, direction: 'clockwise' } as const
const counterbore = { face: 'back', diameter: 16, depth: 5, original: cylinder } as const
const countersink = { face: 'front', diameter: 16, angleDegrees: 90, original: cone } as const
const bored = { ...plain, counterbore }
const sunk = { ...plain, countersink }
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

function reply(request: FlangeSection, answer: string) {
  const result = sectionAnswer(request, answer)
  if (result?.route !== 'flange-section') throw new Error(answer)
  return result
}

function revision(text: string, group: AdditionalGroups[number]): DrawingRequest {
  expect(drawingRoute(text)).toBe('flange-revision')
  const changes = revisedFlange(text)
  if (!changes) throw new Error(text)
  return { route: 'flange-revision', changes, parent: { id: parentId, ...main, additionalGroups: [group, third] } }
}

function edit(group: AdditionalGroups[number]) {
  return { parentId, holeCount: main.holeCount, additionalGroups: [group, third] }
}

it.each([[cylinder, bored], [cone, sunk]] as const)('新建 %s，通孔直径与沉孔大径独立', (note, group) => {
  expect(drawingRoute(base + note)).toBe('flange-section')
  expect(drawingRoute('画' + base + note)).toBe('flange-section')
  const request = plan(base + note)
  const expected = { ...main, additionalGroups: [group] }
  expect(sectionRecipe(request)).toEqual(expected)
  expect(flangeRecipe.parse(expected)).toEqual(expected)
  expect(drawingViolation(request, call(expected))).toBeUndefined()
  for (const wrong of [
    { ...main, additionalGroups: [plain] },
    { ...expected, counterbore },
    { ...main, additionalGroups: [{ ...group, holeDiameter: 16 }] },
    { ...main, additionalGroups: [{ ...group, counterbore, countersink }] },
  ]) expect(drawingViolation(request, call(wrong))).toBeDefined()
})

it('同图分组使用两种沉孔，保留锥形原注法和主组参数', () => {
  const original = '正面锥形沉孔 Ø10 × 90°'
  const request = plan(base + cylinder + '，第三组g9 2×Ø4 PCD80 首孔45逆时针 ' + original)
  expect(sectionRecipe(request)).toEqual({ ...main, additionalGroups: [
    bored, { ...third, direction: 'counterclockwise', countersink: { ...countersink, diameter: 10, original } },
  ] })
})

it.each([
  ['圆柱沉孔直径16深5', '加工面', '第二组背面', bored],
  ['背面圆柱沉孔深5', '直径', '16', bored],
  ['背面圆柱沉孔直径16', '深度', 'g2深5', bored],
  ['正面锥形沉孔大端直径16', '全角', '第二组90°', sunk],
  ['正面锥形沉孔全角90°', '大径', '大径16', sunk],
  ['锥形沉孔大端直径16全角90°', '加工面', '正面', sunk],
] as const)('缺项 %s 只向目标组补答', (note, field, answer, group) => {
  const request = plan(base + note)
  expect(sectionQuestion(request).question).toContain('g2')
  expect(sectionQuestion(request).question).toContain(field)
  expect(sectionRecipe(request)).toBeUndefined()
  expect(sectionAnswer(request, '第一组背面')).toBeUndefined()
  const expected = group === sunk ? { ...sunk, countersink: { ...countersink, original: note } }
    : { ...bored, counterbore: { ...counterbore, original: note } }
  expect(sectionRecipe(reply(request, answer))).toEqual({ ...main, additionalGroups: [expected] })
})

it.each([cone, cylinder])('缺厚度时保留 %s', (note) => {
  const request = plan(base.replace('厚20', '') + note)
  expect(sectionQuestion(request).question).toContain('厚度')
  expect(sectionRecipe(reply(request, '20'))).toEqual({ ...main, additionalGroups: [note === cone ? sunk : bored] })
})

it.each([
  cylinder + '，' + cone, cone + '，背面盲孔圆柱深5平底', cylinder + '，正面盲孔圆柱深5平底',
  '正面锥形沉孔Ø16×180°', '正面锥形沉孔Ø16×10°', '背面圆柱沉孔直径8深5', '背面圆柱沉孔直径16深20',
])('拦截混合加工或冲突尺寸 %s', (note) => {
  const request = plan(base + note)
  expect(sectionRecipe(request)).toBeUndefined()
  expect(drawingViolation(request, call({ ...main, additionalGroups: [plain] }))).toBeDefined()
})

it.each([
  ['把第二组圆柱沉孔深度改为6', bored, { ...plain, counterbore: { ...counterbore, depth: 6 } }],
  ['g2圆柱沉孔直径改为18', bored, { ...plain, counterbore: { ...counterbore, diameter: 18 } }],
  ['第二组锥形沉孔全角改为100°', sunk, { ...plain, countersink: { ...countersink, angleDegrees: 100 } }],
  ['第二组锥形沉孔改到背面', sunk, { ...plain, countersink: { ...countersink, face: 'back' } }],
  ['取消第二组圆柱沉孔', bored, plain],
  ['第二组取消锥形沉孔', sunk, plain],
  ['第二组改为通孔', bored, plain],
  ['g2恢复为通孔', sunk, plain],
  ['第二组圆柱沉孔改为' + cone, bored, sunk],
  ['第二组锥形沉孔改为' + cylinder, sunk, bored],
] as const)('指定组改版 %s 传完整数组，保留其他组', async (text, prior, expected) => {
  const request = revision(text, prior)
  const flange = edit(expected)
  expect(drawingViolation(request, call(flange))).toBeUndefined()
  expect(drawingViolation(request, call({ ...flange, additionalGroups: [expected] }))).toBeDefined()
  expect(drawingViolation(request, call({ ...flange, counterbore: null }))).toBeDefined()
  const first = await resolvePart({ flange: { ...main, additionalGroups: [prior, third] } }, 'session', parentId)
  const next = await resolvePart({ flange }, 'session', randomUUID(), async () => first)
  expect(next.flange?.recipe.additionalGroups).toEqual([expected, third])
})

it.each([
  ['第二组增加背面圆柱沉孔直径16', '第二组深5', { ...bored, counterbore: { ...counterbore, original: '背面圆柱沉孔直径16' } }],
  ['第二组改为正面锥形沉孔大端直径16', '全角90°', { ...sunk, countersink: { ...countersink, original: '正面锥形沉孔大端直径16' } }],
] as const)('改版 %s 补答绑定父版和目标组', (text, answer, expected) => {
  const pending = pendingSectionEdit(revision(text, plain))
  if (!pending) throw new Error(text)
  expect(drawingInstructions(pending)).toContain('g2')
  expect(sectionAnswer(pending, 'g9深5')).toBeUndefined()
  const updated = reply(pending, answer)
  expect(sectionRecipe(updated)).toEqual(edit(expected))
  expect(drawingViolation(updated, call(edit(expected)))).toBeUndefined()
})

it('原组加工未明确取消时拦截混用，改通孔径和厚度重新校验沉孔', () => {
  for (const request of [
    revision('第二组增加' + cone, bored), revision('第二组孔径改为16', sunk),
    revision('基体净厚改为5', bored), revision('第二组取消圆柱沉孔', sunk),
  ]) expect(drawingInstructions(request)).toContain('只询问')
})

it('历史工具结果回放保留两种沉孔，拒绝同组叠加', async () => {
  async function replay(group: object) {
    const args = call({ ...main, additionalGroups: [group] })
    const session = { readEvents: () => [
      { type: 'tool/call', data: { name: 'halv_cad_draft', callId: parentId, arguments: JSON.stringify(args) } },
      { type: 'tool/result', data: { message: { toolCallId: parentId, content: [{ type: 'text', text: '法兰版本 ID: ' + parentId }] } } },
    ] }
    return savedDrawing(session as never, '法兰')
  }
  for (const item of [bored, sunk]) expect(await replay(item)).toMatchObject({ additionalGroups: [item] })
  expect(await replay({ ...bored, countersink })).toBeUndefined()
})

it.each([[cylinder, '深5', bored], [cone, '全角90°', sunk]] as const)('宿主路由补答 %s 后只放行完整工具参数', async (note, field, group) => {
  const ctx = new Context()
  ctx.provide('tools', { get: () => ({}) } as never)
  installDrawingRoute(ctx)
  const agent = { ctx: { tools: { restrict: vi.fn(() => vi.fn()) } } }
  function send(text: string, turn: number) {
    const message = { source: { kind: 'user' }, content: [{ type: 'text', text }] }
    ctx.emit('agent/inbox/claimed', { agent, turn, message } as never)
  }
  function draw(item: object) {
    const args = call({ ...main, additionalGroups: [item] })
    const exec = { agent, name: 'halv_cad_draft', token: Symbol(), arguments: args }
    return ctx.waterfall('tools/pre-execute', exec as never, async () => ({ kind: 'allow' as const }))
  }
  const partial = note.replace(field, '')
  send('画' + base + partial, 1)
  expect(await draw(group)).toMatchObject({ kind: 'deny' })
  send('第二组' + field, 2)
  expect(await draw(plain)).toMatchObject({ kind: 'deny' })
  const expected = group === sunk ? { ...sunk, countersink: { ...countersink, original: partial } }
    : { ...bored, counterbore: { ...counterbore, original: partial } }
  expect(await draw(expected)).toEqual({ kind: 'allow' })
})
