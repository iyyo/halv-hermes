/** B102/S02 host recognition, clarification and exact model input. */
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { expect, it } from 'vitest'
import { countersinkDepth } from '../../desktop/src/cad-flange.ts'
import { flangeRecipe } from '../../desktop/src/cad-flange-manifest.ts'
import { countersinkSchema, sinkQuestions } from '../src/cad-draft-countersink.ts'
import { revisedFlange } from '../src/cad-draft-flange.ts'
import {
  drawingInstructions, drawingViolation, missingDrawingContext, pendingSectionEdit, type DrawingRequest,
} from '../src/cad-draft-parameters.ts'
import { drawingRoute } from '../src/cad-draft-routing.ts'
import {
  flangeSection, needsSectionAnswer, sectionAnswer, sectionQuestionId, sectionRecipe, type FlangeSection,
} from '../src/cad-draft-section.ts'

const subject = '法兰端视图和A-A全剖，单位mm，外径100，内孔30，4个Ø8通孔均布在Ø70分度圆上，首孔起始角30°，逆时针编号'
const end = {
  units: 'mm', outerDiameter: 100, boreDiameter: 30, holeCount: 4, holeDiameter: 8, pitchDiameter: 70,
  startAngleDegrees: 30, direction: 'counterclockwise',
} as const
const original = '正面锥形沉孔Ø12.8×90°'
const sink = { diameter: 12.8, angleDegrees: 90, face: 'front' } as const
const parent = { id: randomUUID(), holeCount: 4, holeDiameter: 8, thickness: 10, countersink: { ...sink, original } }

function section(detail: string, base = subject) {
  const request = flangeSection(base + '，' + detail)
  if (request?.route !== 'flange-section') throw new Error('Expected flange section for ' + detail)
  return request
}

function answer(request: FlangeSection, text: string) {
  const next = sectionAnswer(request, text)
  if (next?.route !== 'flange-section') throw new Error('Expected section reply for ' + text)
  return next
}

function call(flange: object) {
  return { kind: 'manifest', input: JSON.stringify({ flange }) }
}

function revision(text: string): DrawingRequest {
  const changes = revisedFlange(text)
  if (!changes) throw new Error('Missing edit for ' + text)
  return { route: 'flange-revision', parent, changes }
}

it.each([
  [original, 'front'],
  ['背面沉头孔 Φ12.8 x 90度', 'back'],
  ['各通孔正面加工⌵⌀12.8×90°', 'front'],
  ['⌵ Ø12.8 × 90°（背面）', 'back'],
  ['反面沉孔Ø12.8×90°', 'back'],
  ['锥形沉孔大径12.8mm，锥角90°，加工面为正面', 'front'],
  ['背面沉头孔 ∅12.8, 全角 90°', 'back'],
])('binds the exact note %s to one hole group and waits for thickness', (note, face) => {
  expect(drawingRoute('画' + subject + '，' + note)).toBe('flange-section')
  const pending = section(note)
  expect(drawingInstructions(pending)).toContain('只询问法兰厚度')
  expect(sectionRecipe(pending)).toBeUndefined()
  const request = answer(pending, '厚度10')
  const countersink = { ...sink, face, original: note }
  const expected = { ...end, thickness: 10, countersink }
  expect(sectionRecipe(request)).toEqual(expected)
  expect(flangeRecipe.parse(sectionRecipe(request))).toEqual(expected)
  expect(drawingViolation(request, call(expected))).toBeUndefined()
  for (const wrong of [{ ...sink, face }, { ...countersink, angleDegrees: 45 }, { ...countersink, depth: 90 }]) {
    expect(drawingViolation(request, call({ ...expected, countersink: wrong }))).toBeDefined()
  }
  expect(drawingViolation(request, call({ ...end, thickness: 10, counterbore: { diameter: 12.8, face, depth: 90 } }))).toBeDefined()
})

it('asks for the face after the formerly generic cone acquires its thickness', () => {
  const note = '锥形沉孔Ø28×90°'
  const pending = answer(section(note), '法兰厚度为22.5mm')
  const item = { id: 'flange_countersink', question: '锥形沉孔加工面是正面还是背面？', options: [{ label: '正面' }, { label: '背面' }] }
  expect(sectionQuestionId({ questions: [item] }, pending)).toBe(item.id)
  expect(sectionQuestionId({ questions: [{ ...item, question: '沉孔深度是多少？' }] }, pending)).toBeUndefined()
  expect(sectionRecipe(pending)).toBeUndefined()
  expect(sectionRecipe(answer(pending, '背面'))).toEqual({
    ...end, thickness: 22.5, countersink: { diameter: 28, angleDegrees: 90, face: 'back', original: note },
  })
})

it.each([
  ['正面锥形沉孔Ø12.8', '全角', '90°'],
  ['正面沉头孔Ø12.8×0°', '全角', '90'],
  ['正面⌵Ø12.8×180°', '全角', '锥角90度'],
  ['正面锥形沉孔Ø12.8×-30°', '全角', '全角90°'],
  ['正面锥形沉孔Ø12.8×90.123456789°', '8 位小数', '全角90°'],
  ['正面锥形沉孔90°', '大径', 'Ø12.8'],
  ['正面锥形沉孔Ø8×90°', '大径', '12.8mm'],
  ['正面锥形沉孔Ø12.8×15°', '穿透', '角度90°'],
])('only asks about the unresolved dimension of %s', (note, field, reply) => {
  const pending = section('厚10，' + note)
  expect(drawingInstructions(pending)).toContain(field)
  expect(sectionRecipe(pending)).toBeUndefined()
  expect(sectionAnswer(pending, '深度5')).toBeUndefined()
  expect(sectionRecipe(answer(pending, reply))).toEqual({ ...end, thickness: 10, countersink: { ...sink, original: note } })
})

it('requires explicit units to disambiguate a missing angle and thickness', () => {
  const pending = section('背面沉头孔Ø12.8')
  expect(sectionAnswer(pending, '90')).toBeUndefined()
  expect(sectionAnswer(section('厚10，背面沉头孔Ø12.8'), '90mm')).toBeUndefined()
  const request = answer(pending, '厚度10，90°')
  expect(sectionRecipe(request)).toMatchObject({ thickness: 10, countersink: { ...sink, face: 'back' } })
})

it('厚度超精度时要求更正，保留原锥形沉孔', () => {
  const pending = section('厚10.123456789，' + original)
  expect(drawingInstructions(pending)).toContain('8 位小数')
  expect(sectionRecipe(pending)).toBeUndefined()
  expect(sectionRecipe(answer(pending, '10.12345678'))).toMatchObject({ thickness: 10.12345678, countersink: sink })
})

it.each([60, 82.5, 90, 120])('agrees with Main at the %d° penetration limit', (angleDegrees) => {
  const countersink = { ...sink, angleDegrees }
  const depth = countersinkDepth(countersink, end.holeDiameter)
  const above = (Math.floor(depth * 1e8) + 1) / 1e8
  for (const thickness of [depth / 2, depth, depth + Number.EPSILON * depth / 2, depth + 0.01, above]) {
    const allowed = flangeRecipe.safeParse({ ...end, thickness, countersink }).success
    expect(sinkQuestions(countersink, end.holeDiameter, thickness).length === 0).toBe(allowed)
  }
})

it.each([
  '背面圆柱沉孔Ø15深2，' + original,
  '正面圆柱沉孔Ø12.8×90°',
  '正面锥形沉孔Ø12.8深2',
  original + '，背面',
  original + '，锥角60°',
  original + '，沉孔深度2',
  original + '，大径16',
])('blocks mixed or conflicting notes until explicitly replaced: %s', (note) => {
  const pending = section('厚10，' + note)
  expect(needsSectionAnswer(pending)).toBe(true)
  expect(drawingInstructions(pending)).toContain('冲突')
  expect(drawingViolation(pending, call({ ...end, thickness: 10 }))).toBeDefined()
  expect(sectionAnswer(pending, '厚10')).toBeUndefined()
  expect(sectionRecipe(answer(pending, original))).toEqual({ ...end, thickness: 10, countersink: { ...sink, original } })
})

it('preserves whitespace up to the note limit without truncating or accepting a blank note', () => {
  const exact = original.replace('Ø', ' '.repeat(256 - original.length) + 'Ø')
  expect(sectionRecipe(section('厚10，' + exact))).toMatchObject({ countersink: { original: exact } })
  expect(sectionRecipe(section('厚10，' + exact.replace('Ø', ' Ø')))).toBeUndefined()
  expect(countersinkSchema.safeParse({ ...sink, original: ' ' }).success).toBe(false)
})

it('checks the raised face against the opening on its own side', () => {
  const body = '基体厚10，正面RFØ60高2，'
  expect(sectionRecipe(section(body + original))).toBeUndefined()
  expect(sectionRecipe(section(body + original.replace('正面', '背面')))).toMatchObject({ countersink: { face: 'back' } })
})

it.each([
  ['把锥形沉孔改到背面', { ...sink, face: 'back' }],
  ['沉头孔全角改为120°', { ...sink, angleDegrees: 120 }],
  ['把锥形沉孔大径改成Ø14', { ...sink, diameter: 14 }],
  ['取消沉头孔', null],
  ['取消沉孔', null],
])('binds %s to the parent and leaves original inheritance to Main', (text, countersink) => {
  const request = revision(text)
  const edit = { parentId: parent.id, holeCount: 4, countersink }
  expect(drawingViolation(request, call(edit))).toBeUndefined()
  expect(drawingViolation(request, call({ ...edit, countersink: { ...sink, original } }))).toBeDefined()
  expect(drawingViolation(request, call({ ...edit, parentId: randomUUID() }))).toBeDefined()
})

it('blocks a cylinder depth edit, inherited hole conflict and penetrating cone revisions', () => {
  expect(missingDrawingContext(revision('沉孔深度改成2'))).toContain('沉孔')
  expect(missingDrawingContext(revision('孔径改成13'))).toContain('冲突')
  const pending = pendingSectionEdit(revision('把沉头孔全角改为10°'))
  if (!pending) throw new Error('Missing clarification for penetration')
  expect(drawingInstructions(pending)).toContain('穿透')
  expect(sectionRecipe(answer(pending, '全角100°'))).toEqual({
    parentId: parent.id, holeCount: 4, countersink: { ...sink, angleDegrees: 100 },
  })
})
