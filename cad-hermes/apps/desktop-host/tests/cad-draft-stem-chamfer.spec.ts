import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
// Load the mock local drawing channel before the route imports the CAD tool.
import { conversation } from './cad-draft-conversation.fixture.ts'
import { manifest } from './cad-draft-adapter.fixture.ts'
import { drawingViolation } from '../src/cad-draft-parameters.ts'
import { drawingRoute } from '../src/cad-draft-routing.ts'
import { prepareStem, stemAnswer, stemDraftInput } from '../src/cad-draft-stem.ts'
import { checkStem, effectiveStem, type Stem } from '../src/cad-draft-stem-input.ts'

const shaft = '画阶梯阀杆，单位mm，从左到右Ø30长50、Ø40 k6长90、Ø24长40'
const left = { diameter: 30, length: 50 }
const middle = { diameter: 40, length: 90, designation: 'k6' }
const right = { diameter: 24, length: 40 }
const base: Stem = { units: 'mm', segments: [left, middle, right] }
const chamfer = { size: 2, angleDegrees: 45, original: 'C2' } as const
const original: Stem = { ...base, segments: [{ ...left, chamfer }, middle, right] }
const parent = { id: randomUUID(), stem: original }

it('首末段分别接受 C 和乘角注法，保留公差及独立的外圆粗糙度', () => {
  const text = shaft + '，首段外圆倒角 C2，外圆粗糙度 Ra1.6μm，末段 1.5×45°'
  expect(drawingRoute(text)).toBe('stem')
  const result = stemDraftInput(text)
  expect(result?.stem.segments).toMatchObject([
    { ...left, chamfer, roughness: { parameter: 'Ra', value: 1.6 } },
    middle,
    { ...right, chamfer: { size: 1.5, angleDegrees: 45, original: '1.5×45°' } },
  ])
  expect(stemDraftInput(shaft.replace('k6', 'c2'))?.stem.segments[1]?.designation).toBe('c2')
})

it('原来进入通用绘图的无位置倒角必须补答端位，不能直接出图', () => {
  const pending = prepareStem(shaft + '，倒角2×45°')
  if (pending?.route !== 'stem-question') throw new Error('缺少端位追问')
  expect(drawingViolation(pending, manifest({ stem: original }))).toBeDefined()
  expect(drawingViolation(pending, manifest({ entities: [] }))).toBeDefined()
  expect(stemAnswer(pending, '中段')?.route).toBe('stem-question')
  const plan = stemAnswer(pending, '右端')
  if (plan?.route !== 'stem') throw new Error('缺少右端倒角')
  expect(plan.expected.segments[2]?.chamfer).toEqual({ ...chamfer, original: '2×45°' })
})

it.each([
  '中段倒角C2', '第4段C2', '首段内孔倒角C2', '末段倒角2×30°', '左端1×60°', '首段倒角2',
  '首段C0', '末段C12', '左端C0.0001', '左端倒角C2或C3', '左端C2，首段C3', '两端倒角C2',
  '左端方头□14长18转角0°，左端C2', '右端C2，末段方头□14长18转角0°', '左端倒角C2，另加圆角',
])('拒绝越界、冲突或含糊的新绘要求 %s', (detail) => {
  const text = shaft + '，' + detail
  expect(drawingRoute(text)).toBe('stem-question')
  expect(stemDraftInput(text)).toBeUndefined()
})

it.each([
  ['末段长度改为45并加外圆倒角2×45°', '2×45°'],
  ['末段改长到45加倒角C2', 'C2'],
  ['第三段长改成45并将末段右端外圆倒角设为C2', 'C2'],
  ['把阀杆第三段长从40改为45，右端加C2倒角', 'C2'],
  ['右端C2，末段长度改为45mm', 'C2'],
])('改段长和加倒角共用原版，保留另一端 %s', (text, note) => {
  expect(drawingRoute(text)).toBe('stem-revision')
  const plan = prepareStem(text, parent)
  if (plan?.route !== 'stem-revision') throw new Error('缺少合并改图')
  const tail = { ...right, length: 45, chamfer: { ...chamfer, original: note } }
  expect(plan.expected.segments).toEqual([{ ...left, chamfer }, middle, tail])
  const stem = { ...base, parentId: parent.id, segments: [left, middle, tail] }
  expect(drawingViolation(plan, manifest({ stem }))).toBeUndefined()
  expect(drawingViolation(plan, manifest({ stem: { ...stem, segments: [left, middle, right] } }))).toBeDefined()
})

it.each(['左端倒角从C2改为C1', '首段C2改为1×45°', '首段倒角尺寸从2mm改为1mm'])('调整尺寸沿用原注法 %s', (text) => {
  const plan = prepareStem('首段长改为1.5，' + text, parent)
  if (plan?.route !== 'stem-revision') throw new Error('缺少改倒角')
  expect(plan.expected.segments[0]).toEqual({ ...left, length: 1.5, chamfer: { ...chamfer, size: 1 } })
  const head = { ...left, length: 1.5, chamfer: { size: 1, angleDegrees: 45 } }
  const stem = { ...plan.expected, segments: [head, middle, right] }
  expect(drawingViolation(plan, manifest({ stem }))).toBeUndefined()
  expect(effectiveStem(plan.expected, original).segments[0]?.chamfer?.original).toBe('C2')
  expect(original.segments[0]?.chamfer?.size).toBe(2)
})

it.each(['取消左端倒角', '首段去掉外圆倒角', '清除首段的外圆倒角', '取消阀杆左端倒角'])('仅明确清除时传 null %s', (text) => {
  expect(drawingRoute(text)).toBe('stem-revision')
  const plan = prepareStem(text, parent)
  if (plan?.route !== 'stem-revision') throw new Error('缺少清除倒角')
  expect(plan.expected.segments[0]?.chamfer).toBeNull()
  expect(effectiveStem(plan.expected, original)).toEqual(base)
  expect(drawingViolation(plan, manifest({ stem: plan.expected }))).toBeUndefined()
  expect(drawingViolation(plan, manifest({ stem: { ...base, parentId: parent.id } }))).toBeDefined()
})

it.each([
  '第二段长度改为100，右端倒角2×30°', '第二段长度改为100，加倒角C2', '首段倒角从C3改为C1',
  '首段右端倒角C3', '首段加B型中心孔', '首段外圆倒角从改为C3', '左端方头□14长18转角0°',
  '末段长从41改为45并加C2倒角', '移除右端倒角', '左端长度改为2', '左端倒角改为C3，首段倒角改为C4',
  '左端倒角C1，末段外圆倒角C3或C4', '右端倒角C2，末段长改为2',
])('拒绝部分执行或猜测改版参数 %s', (text) => {
  expect(prepareStem(text, parent)?.route).toBe('stem-question')
})

it('倒角位置追问保留尺寸冲突，放行无关操作', () => {
  const pending = prepareStem('第二段长度改为100，加倒角C2', parent)
  if (pending?.route !== 'stem-question') throw new Error('缺少倒角位置追问')
  expect(pending.fields).toEqual(['倒角位置'])
  expect(stemAnswer(pending, '右端C3')).toBe(pending)
  expect(stemAnswer(pending, '导出检验表')).toBeUndefined()
})

it.each([
  ['加倒角C2', '右端C2', 'C2'],
  ['加倒角C2', '右端倒角C2', 'C2'],
  ['加倒角2×45°', '右端C2', '2×45°'],
  ['加倒角', '右端倒角C2', 'C2'],
])('改长并%s，补答%s保留原注法和段长修改', (clause, answer, note) => {
  const pending = prepareStem('第二段长度改为100，' + clause, parent)
  if (pending?.route !== 'stem-question') throw new Error('缺少倒角位置追问')
  const plan = stemAnswer(pending, answer)
  if (plan?.route !== 'stem-revision') throw new Error('缺少改长和倒角的合并改版')
  expect(plan.expected.segments).toEqual([
    { ...left, chamfer }, { ...middle, length: 100 }, { ...right, chamfer: { ...chamfer, original: note } },
  ])
})

it.each(['加倒角C2', '加倒角'])('%s 补答右端C2不能覆盖已有右端C1', (clause) => {
  const tail = { ...right, chamfer: { ...chamfer, size: 1, original: 'C1' } }
  const prior = { ...parent, stem: { ...base, segments: [left, middle, tail] } }
  const pending = prepareStem('第二段长度改为100，' + clause, prior)
  if (pending?.route !== 'stem-question') throw new Error('缺少倒角位置追问')
  const retry = stemAnswer(pending, '右端C2')
  if (retry?.route !== 'stem-question') throw new Error('已有倒角须重新确认')
  expect(retry.question.question).toContain('原倒角')
})

it('原段长不符或角度不符时，分次补答后才合并两项', () => {
  const pending = prepareStem('第二段长从80改为100，右端倒角2×30°', parent)
  if (pending?.route !== 'stem-question') throw new Error('缺少段长追问')
  const angle = stemAnswer(pending, '100mm')
  if (angle?.route !== 'stem-question') throw new Error('缺少倒角追问')
  expect(angle.question.question).toContain('45°')
  expect(stemAnswer(angle, '2')?.route).toBe('stem-question')
  expect(stemAnswer(angle, '2×60°')?.route).toBe('stem-question')
  const fixed = stemAnswer(angle, '2×45°')
  if (fixed?.route !== 'stem-revision') throw new Error('缺少改版')
  expect(fixed.expected.segments).toEqual([
    { ...left, chamfer }, { ...middle, length: 100 }, { ...right, chamfer: { ...chamfer, original: '2×45°' } },
  ])
})

it('工具调用拦截新绘 null、错角度、非端段、同段冲突和未授权删除', () => {
  const invalid = [
    [{ ...left, chamfer: null }, middle, right],
    [{ ...left, chamfer: { ...chamfer, angleDegrees: 30 } }, middle, right],
    [left, { ...middle, chamfer }, right],
    [{ ...left, chamfer, square: { side: 14, length: 18, angleDegrees: 0 } }, middle, right],
  ]
  for (const segments of invalid) {
    expect(checkStem({ stem: { ...base, segments } }, shaft, undefined, original)).toBeDefined()
  }
  const plan = prepareStem('第二段长改为100', parent)
  if (plan?.route !== 'stem-revision') throw new Error('缺少改长')
  const stem = { ...plan.expected, segments: [left, { ...middle, length: 100 }, right] }
  expect(drawingViolation(plan, manifest({ stem }))).toBeUndefined()
  const cleared = { ...stem, segments: [{ ...left, chamfer: null }, ...stem.segments.slice(1)] }
  expect(drawingViolation(plan, manifest({ stem: cleared }))).toBeDefined()
})

it('同会话补答只改指定端，后续版本继承、改尺寸、清除均通过桌面参数路径', async () => {
  const { submit, saved } = await conversation()
  expect((await submit(shaft, manifest({ stem: base }))).errors).toEqual([undefined])
  const first = [...saved.keys()].at(-1)
  const body = { ...middle, length: 100 }
  const draw = manifest({ stem: { ...base, parentId: first, segments: [left, body, { ...right, chamfer }] } })
  const pending = await submit('把阀杆第二段长度改为100，右端加外圆倒角', draw)
  expect(pending.reminder).toContain('倒角')
  expect(pending.errors).toEqual(['CAD_STEM_FEATURE_REQUIRED'])
  expect((await submit('左端C2', draw)).errors).toEqual(['CAD_STEM_FEATURE_REQUIRED'])
  expect((await submit('右端C2', draw)).errors).toEqual([undefined])
  const added = [...saved.keys()].at(-1)
  const next = { ...base, parentId: added, segments: [left, body, { ...right, chamfer: { size: 3, angleDegrees: 45 } }] }
  expect((await submit('右端倒角改为C3', manifest({ stem: next }))).errors).toEqual([undefined])
  expect([...saved.values()].at(-1)?.stem?.recipe.segments[2]?.chamfer).toEqual({ ...chamfer, size: 3 })
  const cleared = { ...base, parentId: [...saved.keys()].at(-1), segments: [left, body, { ...right, chamfer: null }] }
  expect((await submit('清除右端倒角', manifest({ stem: cleared }))).errors).toEqual([undefined])
  expect([...saved.values()].at(-1)?.stem?.recipe.segments).toEqual([left, body, right])
  expect(saved.size).toBe(4)
})
