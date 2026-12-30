import { expect, it } from 'vitest'
import { sectionQuestion } from '../src/cad-draft-section-question.ts'
import { flangeSection, needsSectionAnswer, sectionAnswer, sectionRecipe } from '../src/cad-draft-section.ts'

const dimensions = '单位mm，外径200，内孔100，4个Ø18通孔均布在Ø150分度圆上'
const full = '法兰端视图和A-A全剖视图，' + dimensions
const end = '法兰端视图，' + dimensions
const flange = {
  units: 'mm', outerDiameter: 200, boreDiameter: 100, holeCount: 4,
  holeDiameter: 18, pitchDiameter: 150, startAngleDegrees: 90, direction: 'clockwise',
}

function section(request: ReturnType<typeof flangeSection>) {
  if (request?.route !== 'flange-section') throw new Error('Expected a flange section request')
  return request
}

function pending(request: ReturnType<typeof flangeSection>) {
  const current = section(request)
  expect(needsSectionAnswer(current)).toBe(true)
  expect(sectionRecipe(current)).toBeUndefined()
  return current
}

it('asks for all missing full-section fields together and retains each partial answer', () => {
  const initial = pending(flangeSection(full))
  const question = sectionQuestion(initial).question
  expect(question).toContain('首孔方向')
  expect(question).toContain('编号方向')
  expect(question).toContain('厚度')
  expect(question).not.toMatch(/外径|内孔|孔数|通孔直径|分度圆/u)

  const sized = pending(sectionAnswer(initial, '法兰厚度为22.5mm'))
  const directions = sectionQuestion(sized).question
  expect(directions).toContain('首孔方向')
  expect(directions).toContain('编号方向')
  expect(directions).not.toContain('厚度')

  const oriented = pending(sectionAnswer(sized, '首孔在正Y方向'))
  const numbering = sectionQuestion(oriented).question
  expect(numbering).toContain('编号方向')
  expect(numbering).not.toMatch(/首孔|起始角|厚度/u)

  const complete = section(sectionAnswer(oriented, '顺时针编号'))
  expect(needsSectionAnswer(complete)).toBe(false)
  expect(complete.generic).toBe(false)
  expect(sectionRecipe(complete)).toEqual({ ...flange, thickness: 22.5 })
})

it('keeps the full section parametric when thickness is supplied last', () => {
  const initial = pending(flangeSection(full))
  const oriented = pending(sectionAnswer(initial, '首孔在正Y方向，顺时针编号'))
  const question = sectionQuestion(oriented).question
  expect(question).toContain('厚度')
  expect(question).not.toMatch(/首孔|编号/u)
  const complete = section(sectionAnswer(oriented, '厚度22'))
  expect(complete.generic).toBe(false)
  expect(sectionRecipe(complete)).toEqual({ ...flange, thickness: 22 })
})

it('asks only for numbering on an end view and resumes as a flange draft', () => {
  const initial = pending(flangeSection(end + '，首孔在正Y方向'))
  const question = sectionQuestion(initial).question
  expect(question).toContain('编号方向')
  expect(question).not.toMatch(/厚|首孔|起始角|外径|内孔|孔数|通孔直径|分度圆/u)
  expect(sectionAnswer(initial, '顺时针编号')).toEqual({ route: 'flange-draft', flange })
})

it.each([
  '首孔在正X方向，首孔在正Y方向，顺时针编号，厚度22',
  '首孔在正Y方向，顺时针编号，逆时针编号，厚度22',
  '首孔在正Y方向，顺时针编号，厚度22，厚度24',
])('blocks drawing when a clarification contains conflicting values: %s', (answer) => {
  const initial = pending(flangeSection(full))
  pending(sectionAnswer(initial, answer) ?? initial)
})
