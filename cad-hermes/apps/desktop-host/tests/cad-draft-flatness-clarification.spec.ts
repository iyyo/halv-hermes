import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { conversation } from './cad-draft-conversation.fixture.ts'
import { manifest } from './cad-draft-adapter.fixture.ts'
import { revisedFlange } from '../src/cad-draft-flange.ts'
import { drawingInstructions, drawingViolation, pendingSectionEdit, type DrawingRequest } from '../src/cad-draft-parameters.ts'
import { drawingRoute } from '../src/cad-draft-routing.ts'
import { sectionQuestion } from '../src/cad-draft-section-question.ts'
import { flangeSection, sectionAnswer, sectionRecipe, type FlangeSection } from '../src/cad-draft-section.ts'

const end = '法兰端视图和A-A全剖，单位mm，外径200，内孔100，孔数4，均布，PCD150，首孔0，逆时针'
const base = end + '，孔径18，基体净厚24'
const note = '基体正面平面度0.02 mm'
const body = {
  units: 'mm', outerDiameter: 200, boreDiameter: 100, holeCount: 4, holeDiameter: 18,
  pitchDiameter: 150, startAngleDegrees: 0, direction: 'counterclockwise', thickness: 24,
} as const
const flatness = { face: 'front', tolerance: 0.02, original: note } as const
const recipe = { ...body, flatness }
const raisedFace = { face: 'back', diameter: 120, height: 2 }
const parent = { id: randomUUID(), ...recipe }

function section(request: ReturnType<typeof flangeSection>): FlangeSection {
  if (request?.route !== 'flange-section') throw new Error('缺少法兰剖视请求')
  return request
}

function revision(text: string, prior: { id: string; holeCount: number } = parent): DrawingRequest {
  expect(drawingRoute(text)).toBe('flange-revision')
  const changes = revisedFlange(text)
  if (!changes) throw new Error(text)
  return { route: 'flange-revision', changes, parent: prior }
}

it('首版空格分隔的公差、凸台和孔径各自进入对应字段，出图拦截漏项', async () => {
  const { submit, saved } = await conversation()
  const flange = { ...recipe, raisedFace }
  const result = await submit('画' + end + '，基体净厚24 ' + note + ' 背面RFØ120高2，孔径18',
    manifest({ flange: recipe }), manifest({ flange }))
  expect(result.errors).toEqual(['CAD_ROUTE_MISMATCH', undefined])
  expect([...saved.values()][0]?.flange?.recipe).toEqual(flange)
})

it('问答补齐净厚、孔径、凸台和受控面，保留缺项期间已确认的参数', () => {
  const pending = section(flangeSection(end + '，平面度0.02 mm'))
  const next = section(sectionAnswer(pending, '基体净厚24，基体正面，背面RFØ120高2'))
  expect(sectionQuestion(next).question).toContain('通孔直径')
  expect(sectionRecipe(section(sectionAnswer(next, '孔径18')))).toEqual({
    ...body, raisedFace, flatness: { ...flatness, original: '平面度0.02 mm' },
  })
})

it('追问时能同时补公差与孔径，数值不串入厚度', () => {
  const pending = section(flangeSection(end + '，基体净厚24，基体正面平面度'))
  const next = section(sectionAnswer(pending, '平面度0.02 mm 孔径18'))
  expect(sectionRecipe(next)).toMatchObject({ ...body, flatness: { face: 'front', tolerance: 0.02 } })
})

it.each(['孔组位置度Ø0.1，基准A/B/C', note + '，位置度Ø0.1 A/B/C'])('首版明确追问 %s', (control) => {
  const text = base + '，' + control
  expect(drawingRoute('画' + text)).toBe('flange-section')
  const pending = section(flangeSection(text))
  expect(sectionQuestion(pending).question).toMatch(/位置度.*基准/u)
  expect(drawingViolation(pending, manifest({ flange: recipe }))).toBeDefined()
  expect(sectionRecipe(pending)).toBeUndefined()
})

it('追问期间追加位置度后，单独补厚度不能放行', async () => {
  const { submit, saved } = await conversation()
  await submit('画' + end + '，孔径18，' + note, manifest({ flange: recipe }))
  const blocked = await submit('孔组位置度Ø0.1，基准A/B/C', manifest({ flange: recipe }))
  expect(blocked.reminder).toContain('位置度')
  expect((await submit('基体净厚24', manifest({ flange: recipe }))).reminder).toContain('位置度')
  expect(saved.size).toBe(0)
  expect((await submit('取消位置度', manifest({ flange: recipe }))).errors).toEqual([undefined])
  expect([...saved.values()][0]?.flange?.recipe).toEqual(recipe)
})

it('首版明确取消孔组位置度后保留平面度、孔组和凸台', () => {
  const pending = section(flangeSection(base + '，' + note + '，孔组位置度Ø0.1，基准A/B/C，背面RFØ120高2'))
  expect(sectionRecipe(section(sectionAnswer(pending, '取消位置度')))).toEqual({ ...recipe, raisedFace })
})

it('已有平面度时补答位置度和孔径，只撤回位置度后保留孔径', () => {
  const pending = section(flangeSection(end + '，基体净厚24，' + note))
  const next = section(sectionAnswer(pending, '孔径18，位置度Ø0.1，基准A/B/C'))
  expect(sectionRecipe(next)).toBeUndefined()
  expect(sectionRecipe(section(sectionAnswer(next, '取消位置度')))).toEqual(recipe)
})

it('旧图补平面度时公差非法，修正公差沿用已确认的净厚和受控面', () => {
  const request = revision('增加基体背面平面度0，基体净厚24', { id: parent.id, holeCount: 4 })
  const pending = section(pendingSectionEdit(request))
  expect(sectionRecipe(section(sectionAnswer(pending, '0.03')))).toEqual({
    parentId: parent.id, holeCount: 4, thickness: 24, flatness: { face: 'back', tolerance: 0.03 },
  })
})

it('带基准的平面度补答必须提示无基准，并能明确纠正', () => {
  const pending = section(flangeSection(base + '，平面度0.02 mm'))
  const next = section(sectionAnswer(pending, '基体正面，参照A/B/C'))
  expect(sectionQuestion(next).question).toContain('无基准')
  expect(sectionRecipe(next)).toBeUndefined()
  expect(sectionRecipe(section(sectionAnswer(next, note)))).toMatchObject({ ...body, flatness })
})

it.each(['增加孔组位置度Ø0.1，基准A/B/C', '平面度改为0.03，孔组位置度Ø0.1，基准A'])('改版提示位置度依据 %s', (text) => {
  const request = revision(text)
  expect(drawingInstructions(request)).toMatch(/位置度.*基准/u)
  expect(drawingViolation(request, manifest({ flange: { parentId: parent.id, holeCount: 4 } }))).toBeDefined()
})

it('旧图补答夹带凸台时不能只提交厚度和平面度', () => {
  const request = revision('增加' + note, { id: parent.id, holeCount: 4 })
  const pending = section(pendingSectionEdit(request))
  const next = sectionAnswer(pending, note + '，基体净厚24，背面RFØ120高2')
  if (next) expect(sectionRecipe(section(next))).toBeUndefined()
  expect(sectionRecipe(section(sectionAnswer(pending, '基体净厚24')))).toMatchObject({
    parentId: parent.id, holeCount: 4, thickness: 24, flatness: { face: 'front', tolerance: 0.02 },
  })
})

it('改版无效公差仍核对指定原面', () => {
  expect(drawingInstructions(revision('把基体背面平面度改为0'))).toContain('原版不符')
})

it('前置修改指令核对原受控面', () => {
  expect(drawingInstructions(revision('修改基体背面平面度为0.03'))).toContain('原版不符')
})

it('取消修改不等于删除原面要求', () => {
  const remove = manifest({ flange: { parentId: parent.id, holeCount: 4, flatness: null } })
  expect(drawingViolation(revision('取消修改基体正面平面度'), remove)).toBeDefined()
  expect(drawingViolation(revision('删除基体正面平面度'), remove)).toBeUndefined()
})

it('新图待补净厚时取消平面度，不能删上一版的要求', async () => {
  const { submit, saved } = await conversation()
  await submit('画' + base + '，' + note, manifest({ flange: recipe }))
  const [parentId] = saved.keys()
  await submit('画' + end + '，孔径18，基体背面平面度0.04', manifest({ flange: recipe }))
  const reply = await submit('取消平面度', manifest({ flange: { parentId, holeCount: 4, flatness: null } }))
  expect(saved.size).toBe(1)
  expect(reply.reminder).toContain('厚度')
})
