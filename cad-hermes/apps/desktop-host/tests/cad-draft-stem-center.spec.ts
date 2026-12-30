import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { drawingViolation } from '../src/cad-draft-parameters.ts'
import { drawingRoute } from '../src/cad-draft-routing.ts'
import { prepareStem, stemAnswer } from '../src/cad-draft-stem.ts'
import { checkStem, effectiveStem } from '../src/cad-draft-stem-input.ts'

const base = '画阶梯阀杆，单位mm，从左到右Ø30长50、Ø40长90、Ø24长40，'
const note = '2×B2.5/8 中心孔，工作锥大径6.3，端面至圆柱末端深7，钻尖深0.75'
const hole = { form: 'B', diameter: 2.5, outerDiameter: 8, seatDiameter: 6.3, depth: 7, tipDepth: 0.75, original: note }

function created() {
  const request = prepareStem(base + note)
  if (request?.route !== 'stem') throw new Error('Expected B center holes')
  return request
}

function manifest(stem: unknown) {
  return { kind: 'manifest', input: JSON.stringify({ stem }) }
}

it('routes the slash as B dimensions and preserves both annotations', () => {
  expect(drawingRoute(base + note)).toBe('stem')
  const plan = created()
  expect(plan.expected.segments.map(item => item.centerHole)).toEqual([hole, undefined, hole])
  expect(drawingViolation(plan, manifest(plan.expected))).toBeUndefined()
  const changed = structuredClone(plan.expected)
  delete changed.segments[0]?.centerHole
  expect(drawingViolation(plan, manifest(changed))).toBeDefined()
})

it('asks for end and missing dimensions without inferring a drill size', () => {
  const start = prepareStem(base + 'B2.5/8 中心孔')
  if (start?.route !== 'stem-question') throw new Error('Expected end question')
  expect(drawingViolation(start, manifest(created().expected))).toBeDefined()
  const next = stemAnswer(start, '右端')
  if (next?.route !== 'stem-question') throw new Error('Expected missing sizes')
  expect(next.fields).toEqual(['工作锥大径', '端面至圆柱末端深', '钻尖深'])
  const last = stemAnswer(next, '工作锥大径6.3，端面至圆柱末端深7')
  if (last?.route !== 'stem-question') throw new Error('Expected drill tip')
  const plan = stemAnswer(last, '0.75')
  if (plan?.route !== 'stem') throw new Error('Expected single B center')
  expect(plan.expected.segments[0]?.centerHole).toBeUndefined()
  expect(plan.expected.segments[2]?.centerHole?.tipDepth).toBe(0.75)
})

it('keeps roughness independent and blocks conflicting cuts', () => {
  const right = note.replace('2×', '右端')
  const plan = prepareStem(base + right + '，外圆粗糙度Ra1.6μm')
  if (plan?.route !== 'stem') throw new Error('Expected surface and B center')
  expect(plan.expected.segments[2]).toMatchObject({ roughness: { value: 1.6 }, centerHole: { original: right } })
  expect(drawingRoute(base + right + '，右端方头□14长18转角0°')).toBe('stem-question')
  expect(drawingRoute(base + note.replace('2×', '中段'))).toBe('stem-question')
})

it.each([{ diameter: 6.3 }, { outerDiameter: 24 }, { seatDiameter: 8 }, { depth: 3 },
  { depth: 39.25 }, { tipDepth: 0 }, { diameter: 2.5001 }, { form: 'A' }])('blocks invalid tool data %j', (patch) => {
  const plan = created()
  const stem = structuredClone(plan.expected)
  Object.assign(stem.segments[2]?.centerHole ?? {}, patch)
  expect(checkStem({ stem }, plan.text, undefined, stem)).toBeDefined()
})

it('inherits omitted holes, revises both ends and removes only the selected end', () => {
  const parent = { id: randomUUID(), stem: created().expected }
  const text = '两端中心孔钻尖深改为1'
  expect(drawingRoute(text)).toBe('stem-revision')
  const edit = prepareStem(text, parent)
  if (edit?.route !== 'stem-revision') throw new Error('Expected revision')
  expect(edit.expected.segments.map(item => item.centerHole?.tipDepth)).toEqual([1, undefined, 1])
  const removal = prepareStem('取消左端中心孔', parent)
  if (removal?.route !== 'stem-revision') throw new Error('Expected removal')
  expect(removal.expected.segments[0]?.centerHole).toBeNull()
  delete removal.expected.segments[2]?.centerHole
  expect(drawingViolation(removal, manifest(removal.expected))).toBeUndefined()
  expect(effectiveStem(removal.expected, parent.stem).segments[2]?.centerHole).toEqual(hole)
})

it('reads the old and new sizes separately and rejects conflicting or joined values', () => {
  const parent = { id: randomUUID(), stem: created().expected }
  const right = parent.stem.segments[2]?.centerHole
  if (!right) throw new Error('Expected a right center hole')
  right.tipDepth = 1
  for (const value of ['1改为2', '1mm调整为2毫米']) {
    const edit = prepareStem('右端中心孔钻尖深' + value, parent)
    if (edit?.route !== 'stem-revision') throw new Error('Expected revision')
    expect(edit.expected.segments[2]?.centerHole).toEqual({ ...right, tipDepth: 2 })
    expect(drawingViolation(edit, manifest(edit.expected))).toBeUndefined()
  }
  for (const value of ['3改为2', '1.2毫米5', '1mm2', '1改为2改为3']) {
    expect(prepareStem('右端中心孔钻尖深' + value, parent)?.route).toBe('stem-question')
  }
})

it.each([0, 2])('applies missing sizes only to the new hole at index %i', (index) => {
  const parent = { id: randomUUID(), stem: created().expected }
  const target = parent.stem.segments[index]
  if (!target) throw new Error('Expected end segment')
  delete target.centerHole
  const pending = prepareStem('两端中心孔钻尖深改为1', parent)
  if (pending?.route !== 'stem-question') throw new Error('Expected missing sizes')
  expect(pending.question.question).toContain(index === 0 ? '左端' : '右端')
  const edit = stemAnswer(pending, 'B型，小径3，保护锥大径9，工作锥大径7，端面至圆柱末端深8')
  if (edit?.route !== 'stem-revision') throw new Error('Expected revision')
  expect(edit.expected.segments[index]?.centerHole).toMatchObject({
    diameter: 3, outerDiameter: 9, seatDiameter: 7, depth: 8, tipDepth: 1,
  })
  expect(edit.expected.segments[2 - index]?.centerHole).toEqual({ ...hole, tipDepth: 1 })
  expect(drawingViolation(edit, manifest(edit.expected))).toBeUndefined()
})

it('retries invalid drill tip replies without losing prior answers or retaining rejected dimensions', () => {
  const start = prepareStem(base + '右端B2.5/8 中心孔')
  if (start?.route !== 'stem-question') throw new Error('Expected missing sizes')
  let pending = stemAnswer(start, '工作锥大径6.3，端面至圆柱末端深7')
  for (const answer of ['0', '33', '0.7501']) {
    if (pending?.route !== 'stem-question') throw new Error('Expected a drill tip question')
    pending = stemAnswer(pending, answer)
    if (pending?.route !== 'stem-question') throw new Error('Expected a retry')
    expect(pending.fields).toEqual(['钻尖深'])
    expect(drawingViolation(pending, manifest(created().expected))).toBeDefined()
  }
  if (pending?.route !== 'stem-question') throw new Error('Expected a retry')
  const plan = stemAnswer(pending, '0.75')
  if (plan?.route !== 'stem') throw new Error('Expected a corrected center hole')
  expect(plan.expected.segments[2]?.centerHole).toEqual({ ...hole, original: '右端B2.5/8 中心孔，工作锥大径6.3，端面至圆柱末端深7，0.75' })
  expect(drawingViolation(plan, manifest(plan.expected))).toBeUndefined()
})
