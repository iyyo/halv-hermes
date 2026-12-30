import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { resolvePart } from '../../desktop/src/cad-part-version.ts'
import { drawingInstructions, drawingViolation, savedDrawing } from '../src/cad-draft-parameters.ts'
import { drawingRoute } from '../src/cad-draft-routing.ts'
import { prepareStem, stemAnswer, stemDraftInput } from '../src/cad-draft-stem.ts'
import { effectiveStem, stemInput, type StemParent } from '../src/cad-draft-stem-input.ts'

const shaft = '画阶梯阀杆，单位 mm，从左到右 Ø30长50、Ø40k6长90、Ø24长40'
const labels = '设计基准左端面，测量基准轴肩1，装配基准右端面'
const datums = { design: 'left', measurement: 'shoulder-1', assembly: 'right' }
const segments = [{ diameter: 30, length: 50 }, { diameter: 40, length: 90, designation: 'k6' }, { diameter: 24, length: 40 }]
const stem = { units: 'mm', segments, datums } as const
const parent = { id: randomUUID(), stem }

function args(recipe: object) {
  return { kind: 'manifest', input: JSON.stringify({ stem: recipe }) }
}

function ready(text: string, previous?: StemParent) {
  const plan = prepareStem(text, previous)
  if (!plan || !('expected' in plan)) throw new Error('未解析 ' + text)
  expect(drawingRoute(text)).toBe(plan.route)
  expect(drawingViolation(plan, args(plan.expected))).toBeUndefined()
  expect(drawingInstructions(plan)).toContain(JSON.stringify({ stem: plan.expected }))
  return plan
}

it('三类基准随轴段、公差及加工要求传递，拦截替换、漏项、空对象和越界', async () => {
  const plan = ready(shaft + '，' + labels)
  expect(plan.expected).toEqual(stem)
  const result = await resolvePart({ stem: plan.expected }, 'session', parent.id)
  expect(result.stem?.recipe).toEqual(stem)
  const combined = ready(shaft + '，第2段外圆粗糙度Ra1.6μm，测量基准第1轴肩')
  expect(combined.expected.datums).toEqual({ measurement: 'shoulder-1' })
  expect(combined.expected.segments[1]?.roughness?.value).toBe(1.6)
  for (const value of [undefined, null, {}, { design: 'right' }, { ...datums, assembly: 'left' }]) {
    expect(drawingViolation(plan, args({ ...stem, datums: value }))).toBeDefined()
  }
  for (const value of [null, {}, { unknown: 'left' }, { design: null }, { measurement: 'shoulder-0' },
    { design: 'shoulder-3' }, { design: 'shoulder-01' }, { design: '左端面' }]) {
    expect(stemInput.safeParse({ stem: { ...stem, datums: value } }).success).toBe(false)
  }
  expect(drawingViolation(ready(shaft), args(stem))).toBeDefined()
})

it.each(['测量基准', '测量基准轴肩', '测量基准轴肩3', '测量基准轴肩0', '测量基准第-1轴肩',
  '测量基准轴肩1.5', '测量基准左端面或右端面', '测量基准右端面，测量基准左端面', '基准轴肩1'])(
  '拒绝猜测并只补答缺失或冲突的基准 %s', (extra) => {
    const text = shaft + '，设计基准左端面，' + extra + '，装配基准右端面'
    expect(drawingRoute(text)).toBe('stem-question')
    expect(stemDraftInput(text)).toBeUndefined()
    const pending = prepareStem(text)
    if (pending?.route !== 'stem-question') throw new Error('缺少补问')
    expect(stemAnswer(pending, '默认')?.route).not.toBe('stem')
    expect(stemAnswer(pending, '测量基准第1轴肩')).toMatchObject({ route: 'stem', expected: stem })
  })

it('改版只替换指定基准，改尺寸省略继承，最后一个取消传 null', async () => {
  const first = await resolvePart({ stem }, 'session', parent.id)
  const changed = ready('把阀杆测量基准改为第2轴肩', parent)
  expect(changed.expected.datums).toEqual({ ...datums, measurement: 'shoulder-2' })
  expect(drawingViolation(changed, args({ ...changed.expected, datums: { measurement: 'shoulder-2' } }))).toBeDefined()
  const next = await resolvePart({ stem: changed.expected }, 'session', randomUUID(), async () => first)
  expect(next.stem?.recipe.datums).toEqual(changed.expected.datums)
  const length = ready('把第2段长度改为96', parent)
  expect(ready('只改第2段长度为96', parent).expected).toEqual(length.expected)
  expect(length.expected).not.toHaveProperty('datums')
  expect(effectiveStem(length.expected, stem).datums).toEqual(datums)
  expect(drawingViolation(length, args({ ...length.expected, datums: null }))).toBeDefined()
  expect(ready('取消测量基准', parent).expected.datums).toEqual({ design: 'left', assembly: 'right' })
  expect(ready('取消全部基准', parent).expected.datums).toBeNull()
  const last = { id: parent.id, stem: { ...stem, datums: { assembly: 'right' } } }
  expect(ready('取消装配基准', last).expected.datums).toBeNull()
  const mixed = ready('第2段长度改为96，取消设计基准，装配基准改为轴肩2', parent)
  expect(mixed.expected.segments[1]?.length).toBe(96)
  expect(mixed.expected.datums).toEqual({ measurement: 'shoulder-1', assembly: 'shoulder-2' })
  expect(ready('第2段长度改为96并取消设计基准和装配基准改为轴肩2', parent).expected).toEqual(mixed.expected)
  expect(ready(shaft + '，' + labels.replaceAll('，', '')).expected).toEqual(stem)
})

it('改版补答沿用父版并拦截错误用途、不存在的取消和冲突操作', () => {
  const pending = prepareStem('测量基准改为轴肩', parent)
  if (pending?.route !== 'stem-question') throw new Error('缺失轴肩序号')
  expect(stemAnswer(pending, '装配基准右端面')?.route).toBe('stem-question')
  expect(stemAnswer(pending, '默认')).toEqual(pending)
  expect(stemAnswer(pending, '2')).toMatchObject({ route: 'stem-revision',
    expected: { parentId: parent.id, datums: { ...datums, measurement: 'shoulder-2' } } })
  expect(stemDraftInput('取消全部基准，测量基准轴肩2', parent)).toBeUndefined()
  expect(stemDraftInput('取消设计基准', { id: parent.id, stem: { units: 'mm', segments } })).toBeUndefined()
})

function events(id: string, recipe: object, suffix = '') {
  const message = { toolCallId: id, content: [{ type: 'text', text: '阀杆版本 ID: ' + id + '\n' + suffix }] }
  return [
    { type: 'tool/call', data: { name: 'halv_cad_draft', callId: id, arguments: JSON.stringify(args(recipe)) } },
    { type: 'tool/result', data: { message } },
  ]
}

it('按成功回执中的版本 ID 重建企标、继承、替换与清空，断链不可猜测', async () => {
  const scoped = [{ ...segments[0], square: { length: 10, angleDegrees: 0 } }, ...segments.slice(1)]
  const history = events(parent.id, { ...stem, segments: scoped, ruleScope: { series: 'X', operation: 'Y', end: 'left' } },
    '方头企标: 左端 □12 mm · 版本 1')
  const read = () => savedDrawing({ readEvents: () => history } as never, '阀杆')
  const next = randomUUID()
  const revised = { units: 'mm', segments: segments.map((s, i) => i === 1 ? { ...s, length: 96 } : s) }
  history.push(...events(next, { ...revised, parentId: parent.id }))
  const saved = await read()
  expect(saved?.stem?.segments[0]?.square?.side).toBe(12)
  expect(saved?.stem?.datums).toEqual(datums)
  const third = randomUUID()
  history.push(...events(third, { ...revised, parentId: next, datums: { design: 'right' } }))
  expect((await read())?.stem?.datums).toEqual({ design: 'right' })
  history.push(...events(randomUUID(), { ...revised, parentId: third, datums: null }))
  expect((await read())?.stem).not.toHaveProperty('datums')
  history.push(...events(randomUUID(), { ...revised, segments: segments.slice(1), parentId: next }))
  expect(await read()).toBeUndefined()
  history.push(...events(randomUUID(), { ...revised, parentId: randomUUID() }))
  expect(await read()).toBeUndefined()
})
