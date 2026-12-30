import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { flangeRecipe } from '../../desktop/src/cad-flange-manifest.ts'
import { resolvePart } from '../../desktop/src/cad-part-version.ts'
import { flatnessSchema } from '../src/cad-draft-flatness.ts'
import { revisedFlange } from '../src/cad-draft-flange.ts'
import {
  drawingInstructions, drawingViolation, flangeParent, pendingSectionEdit, type DrawingRequest, type Parent,
} from '../src/cad-draft-parameters.ts'
import { drawingRoute } from '../src/cad-draft-routing.ts'
import { sectionQuestion } from '../src/cad-draft-section-question.ts'
import {
  flangeSection, needsSectionAnswer, sectionAnswer, sectionQuestionId, sectionRecipe, type FlangeSection,
} from '../src/cad-draft-section.ts'

const end = '带内孔法兰端视图和A-A全剖，单位mm，外径200，内孔100，4个Ø18通孔均布在Ø150分度圆上，首孔在正X轴，逆时针编号'
const base = end + '，基体净厚24，'
const original = '基体正面平面度0.02 mm'
const flatness = { face: 'front', tolerance: 0.02, original } as const
const body = {
  units: 'mm', outerDiameter: 200, boreDiameter: 100, holeCount: 4, holeDiameter: 18,
  pitchDiameter: 150, startAngleDegrees: 0, direction: 'counterclockwise', thickness: 24,
} as const
const recipe = { ...body, flatness }
const parent = { id: randomUUID(), ...recipe }
const edit = { parentId: parent.id, holeCount: 4 }

function section(plan: ReturnType<typeof flangeSection>) {
  if (plan?.route !== 'flange-section') throw new Error('缺少法兰剖视参数')
  return plan
}

function reply(request: FlangeSection, answer: string) {
  return section(sectionAnswer(request, answer))
}

function call(flange: object) {
  return { kind: 'manifest', input: JSON.stringify({ flange }) }
}

function revision(text: string, prior: Parent = parent): DrawingRequest {
  expect(drawingRoute(text)).toBe('flange-revision')
  const changes = revisedFlange(text)
  if (!changes) throw new Error(text)
  return { route: 'flange-revision', changes, parent: prior }
}

it('首版原句只生成基体正面无基准平面度，公差、面和原文逐项核对', () => {
  const text = base + original + '。'
  expect(drawingRoute('画' + text)).toBe('flange-section')
  const plan = section(flangeSection(text))
  expect(flangeRecipe.parse(sectionRecipe(plan))).toEqual(recipe)
  expect(drawingViolation(plan, call(recipe))).toBeUndefined()
  for (const wrong of [
    body, { ...recipe, thickness: 0.02 }, { ...recipe, flatness: { ...flatness, face: 'back' } },
    { ...recipe, flatness: { ...flatness, tolerance: 0.2 } }, { ...recipe, flatness: { ...flatness, datum: 'A' } },
    { ...recipe, flatness: { ...flatness, original: undefined } },
  ]) expect(drawingViolation(plan, call(wrong))).toBeDefined()
})

it.each([
  ['基体正面平面度 0.000001 mm', 0.000001], ['基体正面平面度公差为1000000毫米', 1e6],
  ['基体正面无基准平面度0.125', 0.125], ['基体正面平面度0.02（无基准）', 0.02],
  ['基体正面平面度0.02 mm，无基准', 0.02], ['基体正面，平面度0.02 mm', 0.02],
  ['基体正面, 平面度 0.02 mm', 0.02],
] as const)('保留注法 %s', (note, tolerance) => {
  const plan = section(flangeSection(base + note))
  expect(sectionRecipe(plan)).toEqual({ ...body, flatness: { face: 'front', tolerance, original: note } })
})

it.each([
  ['基体双面平面度0.02', '一个基体端面'], ['基体正面和背面平面度0.02', '一个基体端面'],
  ['基体正面/背面平面度0.02', '一个基体端面'], ['基体正面平面度0.02，基体背面平面度0.03', '一个基体端面'],
  ['基体正面、基体背面平面度0.02', '一个基体端面'], ['基体正面平面度0.02，A', '无基准'],
  ['基体正面平面度0.02，基准A', '无基准'], ['基体正面平面度0.02相对基准A', '无基准'],
  ['基体正面平面度0.02，带基准A', '无基准'],
  ['基体正面平面度0.02|A', '无基准'], ['基体正面平面度0.02 A', '无基准'],
  ['正面凸台平面度0.02', '凸台'], ['RF密封面平面度0.02', '密封面'],
  ['基体正面平面度0', '大于 0'], ['基体正面平面度-0.02', '大于 0'],
  ['基体正面平面度1000001', '1000000'], ['基体正面平面度0.1234567', '6 位小数'],
  ['基体正面平面度0.0200000000000000001', '6 位小数'], ['基体正面平面度0.02μm', 'mm'],
  ['基体正面平面度0.02 24', '公差值'], ['基体正面平面度' + ' '.repeat(250) + '0.02', '256'],
])('拦截 %s 并允许重新明确一项基体平面度', (note, issue) => {
  expect(drawingRoute('画' + base + note)).toBe('flange-section')
  const request = section(flangeSection(base + note))
  expect(drawingInstructions(request)).toContain(issue)
  expect(sectionRecipe(request)).toBeUndefined()
  expect(drawingViolation(request, call(recipe))).toBeDefined()
  expect(sectionAnswer(request, '只出端视草稿')).toBeUndefined()
  expect(sectionRecipe(reply(request, original))).toEqual(recipe)
})

it('缺面、公差和净厚时不猜测裸数，补齐后再生成全剖', () => {
  const pending = section(flangeSection(end.replace('和A-A全剖', '') + '，平面度'))
  const question = sectionQuestion(pending)
  expect(question.question).toMatch(/基体端面.*公差值.*基体净厚/u)
  expect(sectionQuestionId({ questions: [question] }, pending)).toBe('flange_flatness')
  expect(sectionAnswer(pending, '0.02')).toBeUndefined()
  const withValue = reply(pending, '平面度0.02 mm')
  expect(withValue.thickness).toBeUndefined()
  const withThickness = reply(withValue, '基体净厚24')
  expect(sectionQuestion(withThickness).options).toEqual([{ label: '基体正面' }, { label: '基体背面' }])
  expect(sectionRecipe(reply(withThickness, '基体背面'))).toMatchObject({
    ...body, flatness: { face: 'back', tolerance: 0.02 },
  })
})

it('缺净厚时保留公差，缺公差时保留净厚，均禁止降为端视草图', () => {
  const pending = section(flangeSection(end + '，' + original))
  expect(drawingInstructions(pending)).toContain('基体净厚')
  expect(sectionAnswer(pending, '只出端视草稿')).toBeUndefined()
  expect(sectionRecipe(reply(pending, '24'))).toEqual(recipe)
  const missing = section(flangeSection(base + '基体正面平面度'))
  expect(sectionRecipe(reply(missing, '0.02 mm'))).toMatchObject({
    ...body, flatness: { face: 'front', tolerance: 0.02 },
  })
  const ordinary = section(flangeSection(end))
  expect(sectionRecipe(reply(ordinary, original + '，基体净厚24'))).toEqual(recipe)
})

it('平面度分句及补答中的公差只进入 tolerance', () => {
  const pending = section(flangeSection(end + '，平面度'))
  const value = reply(pending, '基体正面平面度，0.02 mm')
  expect(value.flatness?.tolerance).toBe(0.02)
  expect(value.thickness).toBeUndefined()
  expect(sectionAnswer(pending, original + '，24')).toBeUndefined()
  expect(sectionRecipe(reply(pending, '基体正面，公差0.02 mm，基体净厚24'))).toMatchObject({
    ...body, flatness: { face: 'front', tolerance: 0.02 },
  })
  const size = section(flangeSection(base + '基体背面平面度0.0000001 mm'))
  expect(sectionRecipe(reply(size, '0.03 mm'))).toEqual({ ...body, flatness: { face: 'back', tolerance: 0.03 } })
})

it('多组端视加平面度时必须补齐基体净厚，已有孔组维持原顺序', () => {
  const text = '法兰 外径200 内孔60 第一组4×Ø12 PCD160 首孔0逆时针，第二组g2 6×Ø8 PCD110 首孔30顺时针'
  const plan = section(flangeSection(text + '，' + original))
  expect(sectionRecipe(plan)).toBeUndefined()
  expect(sectionQuestion(plan).question).toContain('基体净厚')
  const next = reply(plan, '基体净厚20')
  expect(sectionRecipe(reply(plan, '20'))).toEqual(sectionRecipe(next))
  const flange = flangeRecipe.parse(sectionRecipe(next))
  expect(flange.flatness).toEqual(flatness)
  expect(flange.thickness).toBe(20)
  const prior = flangeParent(parent.id, flange)
  if (!prior) throw new Error('缺少多组版本')
  const change = { ...edit, additionalGroups: flange.additionalGroups, flatness: null }
  expect(drawingViolation(revision('删除平面度', prior), call(change))).toBeUndefined()
})

it('缺孔径或盲孔深度时平面度及其受控面不串入孔组', () => {
  const missing = section(flangeSection(base.replace('4个Ø18通孔均布在Ø150分度圆上', '孔数4，均布，PCD150') + original))
  expect(sectionQuestion(missing).question).toContain('通孔直径')
  expect(sectionRecipe(reply(missing, '孔径18'))).toEqual(recipe)
  const blind = section(flangeSection(base.replace('通孔', '盲孔') + '背面盲孔，平底，基体正面平面度'))
  expect(sectionAnswer(blind, '0.02')).toBeUndefined()
  const next = reply(blind, '平面度0.02 mm')
  expect(sectionQuestion(next).question).toContain('圆柱深')
  expect(sectionRecipe(reply(next, '圆柱深8'))).toMatchObject({
    ...body, blindHole: { face: 'back', depth: 8, tipDepth: 0 }, flatness: { face: 'front', tolerance: 0.02 },
  })
})

it('凸台工作面、附加组和基体受控面相互独立', () => {
  expect(sectionRecipe(section(flangeSection(base + '背面RFØ120高2，' + original)))).toEqual({
    ...recipe, raisedFace: { face: 'back', diameter: 120, height: 2 },
  })
  const text = '法兰 外径200 内孔60 基体净厚20 第一组4×Ø12 PCD160 首孔0逆时针，第二组g2 6×Ø8 PCD110 首孔30顺时针 背面盲孔圆柱深8钻尖深2'
  const groups = section(flangeSection(text))
  const both = section(flangeSection(text + ' ' + original))
  expect(flangeRecipe.parse(sectionRecipe(both))).toEqual({ ...sectionRecipe(groups), flatness })
  const incomplete = section(flangeSection(text.replace('PCD110', '') + '，' + original))
  expect(sectionRecipe(reply(incomplete, '第二组PCD110'))).toEqual(sectionRecipe(both))
})

it('单独保留盲孔和基体平面度的空格与标点', () => {
  const note = '背面盲孔 有效圆柱深 8.125 mm, 平底'
  const plan = section(flangeSection(base.replace('通孔', '盲孔') + note + '，' + original))
  expect(sectionRecipe(plan)).toEqual({
    ...recipe, blindHole: { face: 'back', depth: 8.125, tipDepth: 0, original: note },
  })
})

it.each([
  ['把基体正面平面度改为0.03 mm', { face: 'front', tolerance: 0.03 }],
  ['平面度改到基体背面', { face: 'back', tolerance: 0.02 }],
  ['把基体正面平面度改为基体背面0.04', { face: 'back', tolerance: 0.04 }],
] as const)('改版 %s 只传面和值，原文从父版继承', async (command, change) => {
  const request = revision(command)
  const flange = { ...edit, flatness: change }
  expect(drawingViolation(request, call(flange))).toBeUndefined()
  expect(drawingViolation(request, call({ ...edit, flatness: { ...change, original } }))).toBeDefined()
  const first = await resolvePart({ flange: recipe }, 'session', parent.id)
  const updated = await resolvePart({ flange }, 'session', randomUUID(), async () => first)
  expect(updated.flange?.recipe.flatness).toEqual({ ...change, original })
  expect(flangeParent(randomUUID(), flange, parent)?.flatness).toEqual({ ...change, original })
})

it('旧端视图补平面度时追问净厚，其他改动省略沿用，明确取消传 null', () => {
  const command = '增加' + original
  const pending = pendingSectionEdit(revision(command, { id: parent.id, holeCount: 4 }))
  if (!pending) throw new Error('缺少净厚追问')
  expect(needsSectionAnswer(pending)).toBe(true)
  expect(sectionRecipe(reply(pending, '基体净厚24'))).toEqual({
    ...edit, thickness: 24, flatness: { ...flatness, original: command },
  })
  expect(drawingViolation(revision('把孔数改为6'), call({ ...edit, holeCount: 6 }))).toBeUndefined()
  expect(flangeParent(randomUUID(), edit, parent)?.flatness).toEqual(flatness)
  expect(drawingViolation(revision('取消平面度'), call({ ...edit, flatness: null }))).toBeUndefined()
  expect(flangeParent(randomUUID(), { ...edit, flatness: null }, parent)?.flatness).toBeUndefined()
  expect(drawingInstructions(revision('取消基体背面平面度'))).toContain('原版不符')
  expect(drawingInstructions(revision('取消平面度', { id: parent.id, holeCount: 4 }))).toContain('没有平面度')
})

it('旧图非法改动不回落到原公差，修正后仍只提交面和值', () => {
  for (const text of ['把旧图的平面度改成0', '把平面度改为双面0.02', '增加凸台平面度0.02', '平面度改为0.03，基准A']) {
    const request = revision(text)
    const pending = pendingSectionEdit(request)
    if (!pending) throw new Error(text)
    expect(drawingInstructions(request)).toContain('平面度')
    expect(drawingViolation(request, call(edit))).toBeDefined()
    expect(sectionRecipe(reply(pending, '基体背面平面度0.05'))).toEqual({
      ...edit, flatness: { face: 'back', tolerance: 0.05 },
    })
  }
})

it('旧图已有受控面时拦截再加一面，无原文的旧版改值也只传面和值', () => {
  const add = revision('再增加基体背面平面度0.03 mm')
  expect(drawingInstructions(add)).toContain('已有平面度')
  expect(drawingViolation(add, call({ ...edit, flatness: { face: 'back', tolerance: 0.03 } }))).toBeDefined()
  const old = { ...parent, flatness: { face: 'front', tolerance: 0.02 } } as const
  const update = revision('平面度改为0.03', old)
  expect(drawingViolation(update, call({ ...edit, flatness: { face: 'front', tolerance: 0.03 } }))).toBeUndefined()
})

it('回放严格校验面、公差、原文和基体厚度', () => {
  expect(flatnessSchema.parse({ ...flatness, original: '  注法  ' }).original).toBe('注法')
  for (const invalid of [
    { datum: 'A' }, { tolerance: 0 }, { tolerance: 0.0000001 }, { tolerance: 1e6 + 1 },
    { face: 'both' }, { original: ' ' }, { original: '正'.repeat(257) },
  ]) expect(flatnessSchema.safeParse({ ...flatness, ...invalid }).success).toBe(false)
  expect(flangeParent(randomUUID(), { holeCount: 4, flatness })).toBeUndefined()
})
