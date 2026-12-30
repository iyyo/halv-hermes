/** B104/S03 flange callouts through the host and the desktop recipe parser. */
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { flangeRecipe } from '../../desktop/src/cad-flange-manifest.ts'
import { resolvePart } from '../../desktop/src/cad-part-version.ts'
import { revisedFlange } from '../src/cad-draft-flange.ts'
import {
  drawingInstructions, drawingViolation, flangeParent, pendingSectionEdit, type DrawingRequest, type Parent,
} from '../src/cad-draft-parameters.ts'
import { positionSchema, type Position } from '../src/cad-draft-position.ts'
import { drawingRoute } from '../src/cad-draft-routing.ts'
import { sectionQuestion } from '../src/cad-draft-section-question.ts'
import { flangeSection, sectionAnswer, sectionQuestionId, sectionRecipe, type FlangeSection } from '../src/cad-draft-section.ts'
import { manifest } from './cad-draft-adapter.fixture.ts'

const end = '法兰端视图和A-A全剖，单位mm，外径200，内孔100，孔数4，均布，PCD150，首孔0，逆时针，孔径18'
const base = end + '，基体净厚24，'
const refs = '基准A基体正面、B内孔轴线'
const original = 'G1孔组位置度Ø0.1 mm，' + refs
const body = {
  units: 'mm', outerDiameter: 200, boreDiameter: 100, holeCount: 4, holeDiameter: 18,
  pitchDiameter: 150, startAngleDegrees: 0, direction: 'counterclockwise', thickness: 24,
} as const
const datums: Position['datums'] = [{ label: 'A', feature: 'front' }, { label: 'B', feature: 'boreAxis' }]
const control = { groupId: 'g1', tolerance: 0.1, datums }
const position = { ...control, original }
const recipe = { ...body, position }
const parent = { id: randomUUID(), ...recipe }
const edit = { parentId: parent.id, holeCount: 4 }
const grouped = '法兰 外径200 内孔60 基体净厚20 第一组4×Ø12 PCD160 首孔0逆时针，第二组g7 1×Ø8 PCD110 首孔30顺时针'
const flatness = { face: 'back', tolerance: 0.02, original: '基体背面平面度0.02 mm' }

function section(plan: ReturnType<typeof flangeSection>) {
  if (plan?.route !== 'flange-section') throw new Error('缺少法兰剖视请求')
  return plan
}

function reply(request: FlangeSection, text: string) {
  return section(sectionAnswer(request, text))
}

function revision(text: string, prior: Parent = parent): DrawingRequest {
  expect(drawingRoute(text)).toBe('flange-revision')
  const changes = revisedFlange(text)
  if (!changes) throw new Error(text)
  return { route: 'flange-revision', changes, parent: prior }
}

it('首版准确分离孔组、原注法与基准格，校验遗漏、改序、替换和伪造', () => {
  const text = base + original + '。'
  expect(drawingRoute('画' + text)).toBe('flange-section')
  const request = section(flangeSection(text))
  expect(flangeRecipe.parse(sectionRecipe(request))).toEqual(recipe)
  expect(drawingViolation(request, manifest({ flange: recipe }))).toBeUndefined()
  expect(drawingInstructions(request)).toContain('待工程复核')
  for (const wrong of [
    body, { ...recipe, thickness: 0.1 }, { ...recipe, position: control }, { ...recipe, position: null },
    ...[{ datums: datums.toReversed() }, { datums: datums.slice(1) }, { groupId: 'g7' }, { tolerance: 0.2 },
      { original: '改写' }, { extra: true }].map(change => ({ ...body, position: { ...position, ...change } })),
  ]) expect(drawingViolation(request, manifest({ flange: wrong }))).toContain(original)
  expect(drawingViolation(request, manifest({ entities: [] }))).toBeDefined()
})

it.each([
  ['G1孔组位置度Ø0.1 mm', '基准'], ['孔组位置度Ø0.1，' + refs, '受控'], ['G1孔组位置度，' + refs, '公差带直径'],
  ['G1孔组位置度Ø0.1，基准A/B/C', '对应特征'], ['G1孔组位置度Ø0.1，基准a基体背面', '大写'],
  ['G1孔组位置度Ø0.1，基准ABC基体正面', '大写'], ['G1孔组位置度Ø0.1，基准A基体正面、A内孔轴线', '重复'],
  [original + '、C基体背面', '基体端面'], [original + '、C外圆轴线', '回转轴线'],
  [original + '、C G1定位孔轴线', '不同'], [original + '、C G8定位孔轴线', '独立'],
  [original + '、C G2定位孔轴线、D G3定位孔轴线', '1～3'], [original.replace('G1', 'G2'), '不存在'],
  [original + '，' + original, '一个'], [original.replace('0.1', '0'), '大于 0'], [original.replace('0.1', '-1'), '大于 0'],
  [original.replace('0.1', '1000001'), '1000000'], [original.replace('0.1', '0.1234567'), '6 位小数'],
  [original.replace('0.1', '0.1000000000000001'), '6 位小数'], [original.replace('mm', 'μm'), 'mm'],
  [original.replace(' mm', ' '.repeat(256) + 'mm'), '256'],
])('缺依据或冲突时拦截并允许整条纠正 %s', (note, issue) => {
  const request = section(flangeSection(base + note))
  const question = sectionQuestion(request)
  expect(question.question).toContain(issue)
  expect(sectionQuestionId({ questions: [question] }, request)).toBe('flange_position')
  expect(sectionRecipe(request)).toBeUndefined()
  expect(drawingViolation(request, manifest({ flange: recipe }))).toBeDefined()
  expect(sectionAnswer(request, '只出端视草稿')).toBeUndefined()
  expect(sectionRecipe(reply(request, original))).toMatchObject({ ...body, position: control })
})

it('位置度按字母和特征照录，盲法兰只接受实际存在的轴线', () => {
  const blind = base.replace('法兰', '盲法兰').replace('内孔100', '无中心孔')
  const request = section(flangeSection(blind + original))
  expect(sectionQuestion(request).question).toContain('盲法兰')
  const next = reply(request, '基准ZX 外圆轴线、H 基体背面')
  expect(sectionRecipe(next)).toMatchObject({ kind: 'blind', boreDiameter: 0,
    position: { datums: [{ label: 'ZX', feature: 'outerAxis' }, { label: 'H', feature: 'back' }] } })
})

it('缺孔径、净厚、受控孔组、公差值和基准时逐次补答，数值不串入其他字段', () => {
  const pending = section(flangeSection(end.replace('，孔径18', '') + '，位置度'))
  expect(sectionAnswer(pending, '0.1')).toBeUndefined()
  const sized = reply(pending, '孔径18，G1孔组位置度Ø0.1 mm')
  expect(sized.thickness).toBeUndefined()
  const ready = reply(sized, '基体净厚24，' + refs)
  expect(sectionRecipe(ready)).toMatchObject({ ...body, position: control })
  const partial = section(flangeSection(base + '孔组位置度，' + refs))
  expect(sectionRecipe(reply(reply(partial, '受控孔组G1'), 'Ø0.1 mm'))).toMatchObject({ ...body, position: control })
})

it('平面度、位置度、凸台与孔径分别保留，撤回位置度只撤回这一项', () => {
  const setup = base + '背面RFØ120高2，'
  const other = { ...body, raisedFace: { face: 'back', diameter: 120, height: 2 }, flatness }
  for (const pair of [original + '，' + flatness.original, flatness.original + '，' + original]) {
    const request = section(flangeSection(setup + pair))
    expect(sectionRecipe(request)).toEqual({ ...other, position })
    expect(sectionRecipe(reply(request, '取消位置度'))).toEqual(other)
  }
})

it('保留空格分隔的凸台、孔口特征和位置度原文，拒绝截断附加要求', () => {
  const note = 'G1 孔组位置度 ⌀0.1 mm，基准 A 基体正面 B 内孔轴线'
  const source = base + note + ' 背面RFØ120高2'
  const request = section(flangeSection(source.replace(/\s+/gu, ''), '画' + source))
  expect(sectionRecipe(request)).toEqual({
    ...body, position: { ...position, original: note }, raisedFace: { face: 'back', diameter: 120, height: 2 },
  })
  const blind = '背面盲孔 有效圆柱深 8.125 mm, 平底'
  const text = base.replace('孔数4，均布，PCD150，首孔0，逆时针，孔径18', '4个Ø18盲孔均布在Ø150分度圆上，首孔0，逆时针')
  expect(sectionRecipe(section(flangeSection(text + blind + '，' + original)))).toEqual({
    ...recipe, blindHole: { face: 'back', depth: 8.125, tipDepth: 0, original: blind },
  })
  for (const extra of ['，另加键槽', '，表面粗糙度Ra3.2', '，孔数8', '，第二组g2 3×Ø5', '，位置度Ø0.3']) {
    const pending = section(flangeSection(base + original + extra))
    expect(sectionRecipe(pending)).toBeUndefined()
    expect(drawingViolation(pending, manifest({ flange: recipe }))).toBeDefined()
  }
})

it('补答公差和孔径不互相代填；旧版补厚度时拒绝夹带新特征', () => {
  const pending = section(flangeSection(base.replace('，孔径18', '') + original))
  expect(sectionAnswer(pending, 'Ø18')).toBeUndefined()
  expect(sectionRecipe(reply(pending, '孔径18'))).toEqual(recipe)
  const prior = { id: parent.id, holeCount: 4, boreDiameter: 100 }
  const revisionPlan = section(pendingSectionEdit(revision('增加' + original, prior)))
  expect(sectionAnswer(revisionPlan, '基体净厚24，背面RFØ120高2')).toBeUndefined()
  expect(sectionAnswer(revisionPlan, '基体净厚24，' + flatness.original)).toBeUndefined()
})

it('短答只更新明示的公差、受控孔组和基准，平面度也缺值时要求指明哪一项', () => {
  const request = section(flangeSection(end + '，孔组位置度，基准A/B'))
  const sized = reply(request, '公差值为0.1 mm，基体净厚24')
  const grouped = reply(sized, '受控孔组为G1')
  expect(sectionRecipe(grouped)).toBeUndefined()
  const ready = reply(grouped, '基准改为A基体正面、B内孔轴线')
  expect(sectionRecipe(ready)).toMatchObject({ ...body, position: control })
  const both = section(flangeSection(base + '基体背面平面度，G1孔组位置度，' + refs))
  expect(sectionAnswer(both, '公差0.1')).toBeUndefined()
  const complete = reply(reply(both, '位置度Ø0.1 mm'), '平面度0.02 mm')
  expect(sectionRecipe(complete)).toMatchObject({ ...body, position: control, flatness: { face: 'back', tolerance: 0.02 } })
})

it('撤回待确认位置度后，原有多组端视请求仍可按既有尺寸出图', () => {
  const text = grouped.replace('基体净厚20', '')
  const expected = sectionRecipe(section(flangeSection(text)))
  expect(expected).toBeDefined()
  const pending = section(flangeSection(text + '，' + original))
  expect(sectionQuestion(pending).question).toContain('基体净厚')
  expect(sectionRecipe(reply(pending, '取消位置度'))).toEqual(expected)
})

it('补齐多组净厚和孔组参数，角向基准只能取独立单孔通孔组的原 ID', () => {
  const note = original + '、C G7定位孔轴线'
  const pending = section(flangeSection(grouped.replace('基体净厚20', '').replace('PCD110', '') + '，' + note))
  const sized = reply(pending, '基体净厚20')
  const request = reply(sized, '第二组PCD110')
  const flange = flangeRecipe.parse(sectionRecipe(request))
  expect(flange.position).toEqual({ ...position, original: note, datums: [...datums, { label: 'C', feature: 'holeAxis', groupId: 'g7' }] })
  expect(flange.additionalGroups).toEqual([{ id: 'g7', holeCount: 1, holeDiameter: 8,
    pitchDiameter: 110, startAngleDegrees: 30, direction: 'clockwise' }])
  for (const invalid of [grouped.replace('1×', '2×'), grouped + ' 背面盲孔圆柱深8平底',
    grouped + ' 正面圆柱沉孔直径12深4', grouped + ' 正面大端 小端基准 锥度1:20 规格按图']) {
    expect(sectionRecipe(section(flangeSection(invalid + '，' + note)))).toBeUndefined()
  }
  const prior = flangeParent(parent.id, flange)
  if (!prior) throw new Error('缺少定位孔版本')
  expect(drawingInstructions(revision('第二组孔数改为2', prior))).toContain('定位孔')
  expect(flangeParent(randomUUID(), { ...edit, additionalGroups: [] }, prior)).toBeUndefined()
})

it('按原 ID 改受控组，不按数组序号另造 ID，禁止控制锥销孔', () => {
  const note = original.replace('G1', 'G7')
  const flange = flangeRecipe.parse(sectionRecipe(section(flangeSection(grouped + '，' + note))))
  expect(flange.position).toEqual({ ...position, groupId: 'g7', original: note })
  const prior = flangeParent(parent.id, flange)
  if (!prior) throw new Error('缺少孔组版本')
  const change = { ...edit, additionalGroups: flange.additionalGroups, position: control }
  expect(drawingViolation(revision('把G7孔组位置度改到G1孔组', prior), manifest({ flange: change }))).toBeUndefined()
  const taper = section(flangeSection(grouped + ' 正面大端 小端基准 锥度1:20 规格按图，' + note))
  expect(sectionQuestion(taper).question).toContain('锥销孔')
})

it.each([
  ['把G1孔组位置度改为Ø0.2 mm', { ...control, tolerance: 0.2 }],
  ['修改位置度为0.000001', { ...control, tolerance: 0.000001 }],
  ['位置度改为Ø1000000', { ...control, tolerance: 1e6 }],
  ['位置度基准改为B内孔轴线、A基体正面', { ...control, datums: datums.toReversed() }],
] as const)('改版仅修改明确字段并从父版继承原文 %s', async (text, next) => {
  const request = revision(text)
  const flange = { ...edit, position: next }
  expect(drawingViolation(request, manifest({ flange }))).toBeUndefined()
  expect(drawingViolation(request, manifest({ flange: { ...flange, position: { ...next, original } } }))).toBeDefined()
  const first = await resolvePart({ flange: recipe }, 'session', parent.id)
  const updated = await resolvePart({ flange }, 'session', randomUUID(), async () => first)
  expect(updated.flange?.recipe.position).toEqual({ ...next, original })
  expect(flangeParent(randomUUID(), flange, parent)?.position).toEqual({ ...next, original })
})

it('改孔继承位置度，显式删除才传 null，保护其他孔组与父版原文', () => {
  expect(drawingViolation(revision('把孔数改为6'), manifest({ flange: { ...edit, holeCount: 6 } }))).toBeUndefined()
  expect(flangeParent(randomUUID(), edit, parent)?.position).toEqual(position)
  const clear = { ...edit, position: null }
  expect(drawingViolation(revision('删除G1孔组位置度'), manifest({ flange: clear }))).toBeUndefined()
  expect(flangeParent(randomUUID(), clear, parent)?.position).toBeUndefined()
  for (const text of ['取消修改位置度', '删除G2孔组位置度', '把G2孔组位置度改为0.2', '再增加' + original,
    '位置度改为0.2，孔径改为20', '取消位置度，同时删除平面度']) {
    expect(drawingViolation(revision(text), manifest({ flange: clear }))).toBeDefined()
    expect(drawingViolation(revision(text), manifest({ flange: { ...edit, position: { ...control, tolerance: 0.2 } } }))).toBeDefined()
  }
  expect(drawingInstructions(revision('取消位置度', { id: parent.id, holeCount: 4 }))).toContain('没有位置度')
})

it('旧版补位置度时只补必要尺寸，错误公差不能回落到原值', () => {
  const command = '增加' + original
  const pending = section(pendingSectionEdit(revision(command, { id: parent.id, holeCount: 4, boreDiameter: 100 })))
  expect(sectionRecipe(reply(pending, '基体净厚24'))).toEqual({
    ...edit, thickness: 24, position: { ...position, original: command },
  })
  const correction = section(pendingSectionEdit(revision('位置度改为0')))
  expect(sectionRecipe(correction)).toBeUndefined()
  expect(sectionRecipe(reply(correction, '0.12'))).toEqual({ ...edit, position: { ...control, tolerance: 0.12 } })
})

it('回放严格校验位置度字段、基准唯一性、组引用与原文长度', () => {
  expect(positionSchema.parse({ ...position, original: '  原注  ' }).original).toBe('原注')
  expect(positionSchema.parse(control)).toEqual(control)
  for (const change of [{ tolerance: -1 }, { tolerance: 1e6 + 1 }, { tolerance: 1e-7 }, { original: '' },
    { original: '字'.repeat(257) }, { groupId: 'G1' }, { datums: [] }, { datums: [datums[0], datums[0]] },
    { datums: [{ label: 'C', feature: 'front', groupId: 'g7' }] }, { datums: [{ label: 'C', feature: 'holeAxis' }] },
    { datums: [{ label: 'C', feature: 'holeAxis', groupId: 'g1' }] }, { datum: 'ABC' }]) {
    expect(positionSchema.safeParse({ ...position, ...change }).success).toBe(false)
  }
  expect(flangeParent(randomUUID(), { holeCount: 4, position })).toBeUndefined()
  expect(flangeParent(randomUUID(), { ...recipe, boreDiameter: 0 })).toBeUndefined()
})
