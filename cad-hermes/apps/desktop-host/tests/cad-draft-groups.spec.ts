/** B102 independent flange patterns through the desktop host. */
import { randomUUID } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import type { FlangeHoleGroup } from '../../desktop/src/cad-flange.ts'
import { flangeRecipe } from '../../desktop/src/cad-flange-manifest.ts'
import { resolvePart } from '../../desktop/src/cad-part-version.ts'
import { revisedFlange } from '../src/cad-draft-flange.ts'
import {
  drawingInstructions, drawingViolation, pendingSectionEdit, savedDrawing, type DrawingRequest,
} from '../src/cad-draft-parameters.ts'
import { drawingRoute, installDrawingRoute } from '../src/cad-draft-routing.ts'
import { flangeSection, sectionAnswer, sectionRecipe } from '../src/cad-draft-section.ts'

const example = '法兰 外径200 内孔60 厚20 第一组4×Ø12 PCD160 首孔0逆时针，第二组g2 6×Ø8 PCD110 首孔30顺时针 背面盲孔圆柱深8钻尖深2'
const blindHole = { face: 'back', depth: 8, tipDepth: 2, original: '背面盲孔圆柱深8钻尖深2' } as const
const second = { id: 'g2', holeCount: 6, holeDiameter: 8, pitchDiameter: 110, startAngleDegrees: 30,
  direction: 'clockwise', blindHole } as const satisfies FlangeHoleGroup
const third = { id: 'g9', holeCount: 2, holeDiameter: 4, pitchDiameter: 80,
  startAngleDegrees: 45, direction: 'counterclockwise' } as const satisfies FlangeHoleGroup
const recipe = { units: 'mm', outerDiameter: 200, boreDiameter: 60, thickness: 20, holeCount: 4, holeDiameter: 12,
  pitchDiameter: 160, startAngleDegrees: 0, direction: 'counterclockwise', additionalGroups: [second] }
const parent = { ...recipe, id: randomUUID(), additionalGroups: [second, third] }
const edit = { parentId: parent.id, holeCount: 4, additionalGroups: parent.additionalGroups }

function plan(text: string) {
  const request = flangeSection(text)
  if (request?.route !== 'flange-section') throw new Error(text)
  return request
}
function call(flange: object) {
  return { kind: 'manifest', input: JSON.stringify({ flange }) }
}
function revision(text: string): DrawingRequest {
  expect(drawingRoute(text)).toBe('flange-revision')
  const changes = revisedFlange(text)
  if (!changes) throw new Error(text)
  return { route: 'flange-revision', changes, parent }
}

it('按原句保留独立方向、角度、盲孔，拦截缺组或串组', () => {
  expect(drawingRoute('画' + example)).toBe('flange-section')
  const request = plan(example)
  expect(sectionRecipe(request)).toEqual(recipe)
  expect(flangeRecipe.parse(sectionRecipe(request))).toEqual(recipe)
  expect(drawingViolation(request, call(recipe))).toBeUndefined()
  expect(drawingViolation(request, call({ ...recipe, additionalGroups: [] }))).toBeDefined()
  expect(drawingViolation(request, call({ ...recipe, blindHole }))).toBeDefined()
})

it('支持长句分度圆、轴向首孔及第三组非连续 ID', () => {
  const text = '法兰端视图和A-A全剖，单位mm，外径200，内孔60，第一组，4个Ø12通孔均布在Ø160分度圆上，首孔在正X轴，逆时针编号，'
    + '第二组，6个Ø8盲孔均布在Ø110分度圆上，首孔角度30°，顺时针编号，背面，圆柱深8，平底，'
    + '第三组g9，2×Ø4，PCD80，首孔45，逆时针，基体净厚20'
  expect(sectionRecipe(plan(text))).toMatchObject({ ...recipe, additionalGroups: [
    { ...second, blindHole: { face: 'back', depth: 8, tipDepth: 0 } }, third,
  ] })
})

it.each([
  ['PCD110', 'PCD', '第二组PCD110'], ['首孔30', '首孔角度', '30'], ['顺时针', '编号方向', 'g2顺时针'],
  ['钻尖深2', '钻尖深', '钻尖深2'], ['背面', '加工面', '第二组背面'], ['厚20', '厚度', '20'],
])('缺少 %s 时仅补对应参数', (omit, field, answer) => {
  const request = plan(example.replace(omit, ''))
  expect(drawingInstructions(request)).toContain(field)
  expect(drawingViolation(request, call(recipe))).toBeDefined()
  const result = sectionAnswer(request, answer)
  if (result?.route !== 'flange-section') throw new Error(answer)
  expect(sectionRecipe(result)).toMatchObject({ ...recipe, additionalGroups: [
    { ...second, blindHole: { face: 'back', depth: 8, tipDepth: 2 } },
  ] })
})

it('两组同时缺参时拒绝无组名的补答', () => {
  const request = plan(example.replace('PCD110', '').replace('PCD160', ''))
  expect(sectionAnswer(request, 'PCD110')).toBeUndefined()
  const together = sectionAnswer(request, '第一组PCD160，第二组PCD110')
  if (together?.route !== 'flange-section') throw new Error()
  expect(sectionRecipe(together)).toEqual(recipe)
  const partial = sectionAnswer(request, '第二组PCD110')
  if (partial?.route !== 'flange-section') throw new Error()
  expect(sectionRecipe(partial)).toBeUndefined()
  expect(sectionAnswer(partial, '第二组PCD160')).toBeUndefined()
  const done = sectionAnswer(partial, '第一组PCD160')
  if (done?.route !== 'flange-section') throw new Error()
  expect(sectionRecipe(done)).toEqual(recipe)
})

it('新建保留各组盲孔原注法中的标点与空格', () => {
  const note = '背面盲孔 圆柱深 8 mm，钻尖深 2'
  const request = plan(example.replace(blindHole.original, note).replace('逆时针', '逆时针 正面盲孔圆柱深6，平底'))
  expect(sectionRecipe(request)).toEqual({ ...recipe,
    blindHole: { face: 'front', depth: 6, tipDepth: 0, original: '正面盲孔圆柱深6，平底' },
    additionalGroups: [{ ...second, blindHole: { ...blindHole, original: note } }],
  })
})

it.each(['g1', 'g02', 'g1000000'])('拒绝非法附加 ID %s', (id) => {
  expect(sectionRecipe(plan(example.replace('g2', id)))).toBeUndefined()
})
it('总孔数和重复 ID 在出图前拦截', () => {
  expect(sectionRecipe(plan(example.replace('6×', '1991×')))).toBeUndefined()
  expect(sectionRecipe(plan(example + '，第三组g2 2×Ø4 PCD80 首孔45逆时针'))).toBeUndefined()
})

it.each([
  ['把第二组孔数改为8', { holeCount: 8 }], ['g2孔径改为Ø10', { holeDiameter: 10 }],
  ['第二组分度圆改为120', { pitchDiameter: 120 }], ['第二组首孔改为0', { startAngleDegrees: 0 }],
  ['g2方向改为逆时针', { direction: 'counterclockwise' }], ['第二组盲孔改为通孔', { blindHole: undefined }],
  ['第二组盲孔圆柱深改为9', { blindHole: { ...blindHole, depth: 9 } }],
])('改版 %s 保留完整数组及第一组', (text, patch) => {
  const request = revision(text)
  const changed = { ...second, ...patch }
  expect(drawingViolation(request, call({ ...edit, additionalGroups: [changed, third] }))).toBeUndefined()
  expect(drawingViolation(request, call({ ...edit, additionalGroups: [changed] }))).toBeDefined()
  expect(drawingViolation(request, call({ ...edit, ...patch }))).toBeDefined()
})

it('第一组及非连续 ID 按各自位置修改，拒绝未知、歧义及超限修改', () => {
  expect(drawingViolation(revision('第一组孔数改为5'), call({ ...edit, holeCount: 5 }))).toBeUndefined()
  for (const text of ['第三组孔径改为5', 'g9孔径改为5']) {
    expect(drawingViolation(revision(text), call({ ...edit, additionalGroups: [second, { ...third, holeDiameter: 5 }] }))).toBeUndefined()
  }
  for (const text of ['g3孔数改为3', '孔数改为3', '第二组g9孔数改为3', '第二组孔数改为1990']) {
    expect(drawingInstructions(revision(text))).toContain('只询问')
  }
})

it.each([
  ['第一组首孔角改为-22.5°', { startAngleDegrees: -22.5 }],
  ['首组编号方向改为顺时针', { direction: 'clockwise' }],
  ['把第一组首孔改为30，编号方向改为顺时针', { startAngleDegrees: 30, direction: 'clockwise' }],
  ['第一组孔径改为10', { holeDiameter: 10 }],
])('首组改版 %s 仅提交指定顶层字段及完整附加数组', (text, patch) => {
  const request = revision(text)
  const expected = { ...edit, ...patch }
  expect(drawingViolation(request, call(expected))).toBeUndefined()
  const instructions = drawingInstructions(request)
  expect(JSON.parse(instructions.slice(instructions.indexOf('{')))).toEqual({ flange: expected })
  expect(drawingViolation(request, call({ ...expected, additionalGroups: [second] }))).toBeDefined()
  expect(drawingViolation(request, call({ ...expected, additionalGroups: [third, second] }))).toBeDefined()
  if (!('direction' in patch)) expect(drawingViolation(request, call({ ...expected, direction: parent.direction }))).toBeDefined()
  if (!('startAngleDegrees' in patch)) expect(drawingViolation(request, call({ ...expected, startAngleDegrees: 0 }))).toBeDefined()
})

it.each([
  ['首孔角度改为0度', { startAngleDegrees: 0 }],
  ['编号方向改成逆时针', { direction: 'counterclockwise' }],
  ['起始角改为-360，方向改为逆时针', { startAngleDegrees: -360, direction: 'counterclockwise' }],
  ['孔数改为6', { holeCount: 6 }],
])('单组改版 %s 兼容旧参数，省略附加数组', (text, patch) => {
  const prior = { id: parent.id, holeCount: 4, startAngleDegrees: 30, direction: 'clockwise' }
  const request = { ...revision(text), parent: prior }
  const expected = { parentId: prior.id, holeCount: 4, ...patch }
  expect(drawingViolation(request, call(expected))).toBeUndefined()
  expect(drawingViolation(request, call({ ...expected, additionalGroups: [] }))).toBeDefined()
})

it('连续改版通过桌面版本解析，零角度和方向逐项继承，附加组不变', async () => {
  const first = await resolvePart({ flange: { ...recipe, startAngleDegrees: 45,
    additionalGroups: parent.additionalGroups } }, 'session', parent.id)
  let prior = first
  let parentId = parent.id
  for (const [text, patch, direction] of [
    ['第一组首孔角改为0', { startAngleDegrees: 0 }, 'counterclockwise'],
    ['第一组编号方向改为顺时针', { direction: 'clockwise' }, 'clockwise'],
    ['第一组孔数改为5', { holeCount: 5 }, 'clockwise'],
  ] as const) {
    const request = { ...revision(text), parent: { ...parent, id: parentId } }
    const flange = { ...edit, parentId, ...patch }
    expect(drawingViolation(request, call(flange))).toBeUndefined()
    const id = randomUUID()
    const next = await resolvePart({ flange }, 'session', id, async () => prior)
    expect(next.flange?.recipe).toMatchObject({ startAngleDegrees: 0, direction,
      holeCount: flange.holeCount, additionalGroups: parent.additionalGroups })
    prior = next
    parentId = id
  }
})

it('多组未指定目标、角度越界或同字段重复时禁止改版', () => {
  for (const text of ['首孔角改为30', '方向改为顺时针', '第一组首孔改为361', '第一组首孔改为30，首孔改为20']) {
    expect(drawingInstructions(revision(text))).toContain('只询问')
  }
})

it('同一组多项改版经过桌面版本解析，未选组和原注法保留', async () => {
  const request = revision('把第二组孔数改为8，孔径改为9，首孔角度改为20，其他组不变')
  const changed = { ...second, holeCount: 8, holeDiameter: 9, startAngleDegrees: 20 }
  const flange = { ...edit, additionalGroups: [changed, third] }
  expect(drawingViolation(request, call(flange))).toBeUndefined()
  const first = await resolvePart({ flange: { ...recipe, additionalGroups: parent.additionalGroups } }, 'session', parent.id)
  const next = await resolvePart({ flange }, 'session', randomUUID(), async () => first)
  expect(next.flange?.recipe).toMatchObject({ ...recipe, additionalGroups: [changed, third] })
})

it('改版补答绑定到指定组，拒绝串组', () => {
  const request = pendingSectionEdit(revision('第三组改为正面盲孔圆柱深5'))
  if (!request) throw new Error()
  expect(sectionAnswer(request, '第二组平底')).toBeUndefined()
  const done = sectionAnswer(request, 'g9平底')
  if (done?.route !== 'flange-section') throw new Error()
  expect(sectionRecipe(done)).toMatchObject({ ...edit, additionalGroups: [second,
    { ...third, blindHole: { face: 'front', depth: 5, tipDepth: 0 } }] })
})

it('从成功工具结果回放完整数组，旧式省略继承最近父版', async () => {
  const id = randomUUID()
  function events(version: string, flange: object) {
    return [
      { type: 'tool/call', data: { name: 'halv_cad_draft', callId: version, arguments: JSON.stringify(call(flange)) } },
      { type: 'tool/result', data: { message: { toolCallId: version, content: [{ type: 'text', text: '法兰版本 ID: ' + version }] } } },
    ]
  }
  const session = { readEvents: () => [...events(parent.id, recipe), ...events(id, { parentId: parent.id, holeCount: 5 })] }
  expect(await savedDrawing(session as never, '法兰')).toMatchObject({ id, holeCount: 5, additionalGroups: [second] })
})

it('真实路由补答只允许完整数组', async () => {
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
  send('画' + example.replace('PCD110', ''), 1)
  expect(await draw(recipe)).toMatchObject({ kind: 'deny' })
  send('第二组PCD110', 2)
  expect(await draw({ ...recipe, additionalGroups: [] })).toMatchObject({ kind: 'deny' })
  expect(await draw(recipe)).toEqual({ kind: 'allow' })
})
