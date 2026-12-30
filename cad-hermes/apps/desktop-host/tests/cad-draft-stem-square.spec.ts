import { expect, it } from 'vitest'
import { drawingRoute } from '../src/cad-draft-routing.ts'
import { prepareStem, stemAnswer } from '../src/cad-draft-stem.ts'
import { featureMarker } from '../src/cad-draft-stem-features.ts'

const shaft = '画阶梯阀杆，单位mm，从左到右Ø30长50、Ø40 k6长90、Ø24长40，'
const external = '右端外螺纹M24×2-6g左旋'

function question(clause: string) {
  const plan = prepareStem(shaft + clause)
  if (plan?.route !== 'stem-question') throw new Error('未追问 ' + clause)
  return plan
}

it.each([
  ['左端14×14长18', '确认转角0°', 0],
  ['左端14x14长18', '沿+X看逆时针25°', 25],
  ['左端方头□14长18', '确认方头转角12.5°', 12.5],
  ['左端方头14×14长18', '沿+X方向看逆时针转角25°', 25],
] as const)('旧注法 %s 追问角度，保留原注法和补答', (head, answer, angleDegrees) => {
  expect(drawingRoute(shaft + head)).toBe('stem-question')
  const pending = question(head)
  expect(pending.fields).toEqual(['转角'])
  expect(pending.question.question).toContain('沿 +X 看逆时针')
  expect(pending.question.question).toContain('0°')
  expect(stemAnswer(pending, '确认')?.route).not.toBe('stem')
  expect(stemAnswer(pending, '方头14')?.route).not.toBe('stem')
  const plan = stemAnswer(pending, answer)
  if (plan?.route !== 'stem') throw new Error('角度补答失败')
  expect(plan.expected.segments[0]?.square).toEqual({ side: 14, length: 18, angleDegrees, original: head + '，' + answer })
})

it.each(['左端14×16长18', '左端方头14×16长18转角0°'])('不等边 %s 交由复杂结构处理', (head) => {
  expect(featureMarker.test(head)).toBe(true)
  expect(prepareStem(shaft + head)?.route).toBe('complex-stem')
  expect(drawingRoute(shaft + head)).toBe('complex-stem')
})

it.each(['左端22×22长18', '左端方头□22', '左端14×14长50', '左端方头长51'])('缺角时先拦截越界尺寸 %s', (head) => {
  const pending = question(head)
  expect(pending.fields).not.toContain('转角')
  expect(pending.question.question).toMatch(/对角线|段长/u)
})

it('补方头边长超径后允许重新填写，再明确零度', () => {
  const pending = question('左端方头长18')
  const invalid = stemAnswer(pending, '对边22')
  if (invalid?.route !== 'stem-question') throw new Error('应拒绝超径方头')
  expect(invalid.fields).toContain('方头对边边长')
  const corrected = stemAnswer(invalid, '方头对边边长14')
  if (corrected?.route !== 'stem-question') throw new Error('应继续追问转角')
  expect(corrected.fields).toEqual(['转角'])
  const plan = stemAnswer(corrected, '0°')
  if (plan?.route !== 'stem') throw new Error('方头补答失败')
  expect(plan.expected.segments[0]?.square?.original).toBe('左端方头长18，方头对边边长14，0°')
})

it.each([
  ['有效长16', 'Ø21'], ['有效长16', '外螺纹小径21'], ['小径21', '确认外螺纹有效长度16'],
  ['', '外螺纹小径Ø21，有效长度16'], ['', '有效长度16，外螺纹小径Ø21'],
])('外螺纹 %s 按追问文案补答 %s', (given, answer) => {
  const plan = stemAnswer(question(external + given), answer)
  if (plan?.route !== 'stem') throw new Error('外螺纹补答失败')
  expect(plan.expected.segments[2]?.thread).toEqual({
    kind: 'external', diameter: 24, pitch: 2, grade: '6g', hand: 'left', rootDiameter: 21,
    length: 16, original: external + given + '，' + answer,
  })
})
