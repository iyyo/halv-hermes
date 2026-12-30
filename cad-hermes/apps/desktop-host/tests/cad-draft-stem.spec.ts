/** B103/B107 host routing and Main input compatibility, without model calls or CAD export. */
import { Context } from '@deepseek-ai/cordis'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { expect, it, vi } from 'vitest'
import { resolvePart } from '../../desktop/src/cad-part-version.ts'
import { drawingRoute, installDrawingRoute } from '../src/cad-draft-routing.ts'
import { drawingInstructions, drawingViolation } from '../src/cad-draft-parameters.ts'
import { prepareStem, stemAnswer, stemDraftInput } from '../src/cad-draft-stem.ts'

const shaft = '画阶梯阀杆，单位mm，从左到右Ø30长50、Ø40 k6长90、Ø24长40'
const square = '左端方头□14长18转角0°'
const slot = '第2段正面轴向长圆键槽宽8总长36深4距段左端20'
const hole = '右端内螺纹M8×1.25-6H右旋有效深12底孔Ø6.8深16平底'
const sample = [shaft, square, slot, hole].join('，') + '。'
const plain = [{ diameter: 30, length: 50 }, { diameter: 40, length: 90, designation: 'k6' }, { diameter: 24, length: 40 }]
const thread = {
  kind: 'internal', diameter: 8, pitch: 1.25, grade: '6H', hand: 'right', length: 12,
  drillDiameter: 6.8, drillDepth: 16, tipDepth: 0, original: hole,
}
const segments = [
  { ...plain[0], square: { side: 14, length: 18, angleDegrees: 0, original: square } },
  { ...plain[1], slot: { width: 8, totalLength: 36, depth: 4, offset: 20, face: 'front', original: slot } },
  { ...plain[2], thread },
]
const expected = { stem: { units: 'mm', segments } }

function input(text: string, parent?: Parameters<typeof stemDraftInput>[1]) {
  const result = stemDraftInput(text, parent)
  if (!result) throw new Error('Expected confirmed input for ' + text)
  return result
}

function args(data: object) {
  return { kind: 'manifest', input: JSON.stringify(data) }
}

it('routes the literal three-feature sample and its middle segment revision through Main', async () => {
  expect(drawingRoute(sample)).toBe('stem')
  const created = input(sample)
  expect(created).toEqual(expected)
  const id = randomUUID()
  const first = await resolvePart(created, 'session', id)
  expect(first.stem?.recipe).toEqual(expected.stem)
  for (const text of ['改版中段Ø42长100。', '把阀杆第二段直径改成42，长度改为100，其他不变。']) {
    expect(drawingRoute(text)).toBe('stem-revision')
    const revised = input(text, { id, stem: created.stem })
    const updated = [segments[0], { ...segments[1], diameter: 42, length: 100 }, segments[2]]
    expect(revised.stem).toEqual({ units: 'mm', parentId: id, segments: updated })
    const next = await resolvePart(revised, 'session', randomUUID(), async () => first)
    expect(next.stem?.recipe.segments).toEqual(updated)
  }
})

it('keeps the original square notation, fractional angle and complete external left-hand thread', () => {
  const head = '左端方头14×14长18转角22.5°'
  const end = '右端外螺纹M24×2-6g左旋有效长度16小径Ø21.5'
  const result = input([shaft, head, end].join('，'))
  expect(result.stem.segments[0]?.square).toEqual({ side: 14, length: 18, angleDegrees: 22.5, original: head })
  expect(result.stem.segments[2]?.thread).toEqual({
    kind: 'external', diameter: 24, pitch: 2, hand: 'left', grade: '6g', length: 16, rootDiameter: 21.5, original: end,
  })
})

it('keeps punctuation, units and the stated direction in the machining callout', () => {
  const head = '左端方头对边 14 mm, 长 18 mm；沿+X方向看逆时针转角 12.5°'
  const result = input(shaft + '，' + head)
  expect(result.stem.segments[0]?.square).toEqual({ side: 14, length: 18, angleDegrees: 12.5, original: head })
})

it('asks for missing units and segment order before resuming the same job', () => {
  const pending = prepareStem(sample.replace('单位mm，从左到右', ''))
  if (pending?.route !== 'stem-question') throw new Error('Missing unit confirmation')
  expect(pending.fields).toEqual(['单位', '轴段排列方向'])
  const confirmed = stemAnswer(pending, '单位mm，从左至右')
  if (confirmed?.route !== 'stem') throw new Error('Expected the confirmed recipe')
  expect(confirmed.expected).toEqual(expected.stem)
})

it('keeps an additional relief groove on a dimension edit out of the ordinary revision route', () => {
  expect(drawingRoute('把阀杆第二段长度改为100，另开退刀槽宽3')).toBe('complex-stem')
})

it.each([
  ['×1.25', '螺距', '1.25'], ['-6H', '精度等级', '6H'], ['右旋', '旋向', '右旋'],
  ['有效深12', '有效深度', '有效深12'], ['深16', '底孔圆柱深度', '底孔深16'], ['平底', '钻尖', '平底'],
  ['正面', '加工面', '正面'], ['转角0°', '转角', '0°'], ['距段左端20', '左端', '距段左端20'],
])('asks only for missing %s and restores all supplied features', (omit, label, answer) => {
  const text = sample.replace(omit, '')
  const pending = prepareStem(text)
  if (pending?.route !== 'stem-question') throw new Error('Missing clarification for ' + omit)
  expect(pending.question.question).toContain(label)
  expect(stemDraftInput(text)).toBeUndefined()
  expect(drawingViolation(pending, args(expected))).toBeDefined()
  const next = stemAnswer(pending, answer)
  if (next?.route !== 'stem') throw new Error('Missing recipe after ' + answer)
  expect(next.expected.segments[0]?.square).toMatchObject({ side: 14, length: 18, angleDegrees: 0 })
  expect(next.expected.segments[1]?.slot).toMatchObject({ face: 'front', totalLength: 36, offset: 20 })
  expect(next.expected.segments[2]?.thread).toMatchObject({ pitch: 1.25, length: 12, drillDepth: 16, grade: '6H', tipDepth: 0 })
})

it.each(['圆心距28', '长36', '中心距28'])('requires explicit total length for %s', (notation) => {
  const pending = prepareStem(sample.replace('总长36', notation))
  if (pending?.route !== 'stem-question') throw new Error('Expected a total length question')
  expect(pending.question.question).toContain('总长')
  const result = stemAnswer(pending, '总长36')
  if (result?.route !== 'stem') throw new Error('Expected a complete recipe')
  expect(result.expected.segments[1]?.slot?.totalLength).toBe(36)
  expect(result.expected.segments[1]?.slot?.original).toContain(notation)
})

it.each([
  ['转角0°', '转角90°'], ['□14', '□22'], ['长18', '长50'], ['总长36', '总长8'],
  ['总长36', '总长36圆心距36'], ['深4', '深20'], ['深4', '深0.1'], ['距段左端20', '距段左端54'],
  ['距段左端20', '距段左端0'], ['有效深12', '有效深16'], ['平底', '钻尖深24'], ['Ø6.8', 'Ø8'],
  ['Ø6.8', 'Ø6.8001'], ['M8', 'M24'], ['6H', '6g'], ['第2段', '左端'],
])('blocks %s changed to %s before any recipe submission', (before, after) => {
  const text = sample.replace(before, after)
  expect(stemDraftInput(text)).toBeUndefined()
  expect(drawingRoute(text)).not.toBe('stem')
})

it.each(['退刀槽宽3', '中心孔Ø4', '左端方头14×16长18转角0°', '第2段背面长圆槽宽8深4'])(
  'keeps unsupported %s on the generic path', (extra) => {
    const plan = prepareStem(shaft + '，' + extra)
    if (plan?.route !== 'complex-stem') throw new Error('Expected a generic manifest')
    expect(drawingInstructions(plan)).toContain('通用')
    expect(drawingViolation(plan, args(expected))).toBeDefined()
  })

it('requires all labelled M8 data on an existing stem, including an independent non-flat drill tip', () => {
  const parent = { id: randomUUID(), ...input(shaft) }
  const pending = prepareStem('在阀杆右端新增M8孔', parent)
  if (pending?.route !== 'stem-question') throw new Error('Missing hole details')
  expect(pending.fields).toEqual(['螺距', '螺纹精度等级', '旋向', '有效深度', '底孔直径', '底孔圆柱深度（不含钻尖）', '钻尖深度或明确平底'])
  const next = stemAnswer(pending, '螺距1.25，精度6H，右旋，有效深12，底孔Ø6.8深16，钻尖深2')
  if (next?.route !== 'stem-revision') throw new Error('Missing M8 revision')
  expect(next.expected.parentId).toBe(parent.id)
  expect(next.expected.segments[2]?.thread).toMatchObject({ diameter: 8, drillDiameter: 6.8, drillDepth: 16, tipDepth: 2 })
})

it('adds a fully specified M8 hole on the right-hand end of an existing drawing', async () => {
  const id = randomUUID()
  const parent = { id, ...input(shaft) }
  const text = '给上一版阀杆右端新增M8孔，螺距1.25，公差等级6H，右旋，有效深12，底孔Ø6.8深16，平底'
  expect(drawingRoute(text)).toBe('stem-revision')
  const initial = await resolvePart({ stem: parent.stem }, 'session', id)
  const edit = input(text, parent)
  const result = await resolvePart(edit, 'session', randomUUID(), async () => initial)
  expect(result.stem?.recipe.segments[2]?.thread).toEqual({ ...thread, original: text })
  expect(result.stem?.recipe.segments.slice(0, 2)).toEqual(plain.slice(0, 2))
})

it.each(['左端方头', '第2段键槽', '右端内螺纹', '右端M8孔'])('only clears the explicitly removed %s', async (name) => {
  const id = randomUUID()
  const parent = { id, ...input(sample) }
  const first = await resolvePart(expected, 'session', id)
  const edit = input('去掉' + name, parent)
  const fields = edit.stem.segments.map(segment => [segment.square, segment.slot, segment.thread])
  expect(fields.flat().filter(field => field === null)).toHaveLength(1)
  const next = await resolvePart(edit, 'session', randomUUID(), async () => first)
  expect(next.stem?.recipe.segments.flatMap(segment => [segment.square, segment.slot, segment.thread]).filter(Boolean)).toHaveLength(2)
})

function conversation() {
  const ctx = new Context()
  ctx.provide('tools', { get: () => ({}) } as never)
  installDrawingRoute(ctx)
  const events: object[] = []
  const agent = {
    ctx: { tools: { restrict: vi.fn(() => vi.fn()) } },
    session: { inheritedEventCount: 0, readEvents: async () => events },
  }
  let turn = 0
  async function send(text: string) {
    turn++
    const message = { source: { kind: 'user' }, content: [{ type: 'text', text }] }
    ctx.emit('agent/inbox/claimed', { agent, turn, message } as never)
    await ctx.waterfall('agent/pre-step', { agent, messages: [message] } as never, async () => ({ kind: 'enter' as const, messages: [] }))
  }
  function tool(name: string, data: object, token = Symbol()) {
    const exec = { agent, name, arguments: data, token }
    return ctx.waterfall('tools/pre-execute', exec as never, async () => ({ kind: 'allow' as const }))
  }
  function answer(token: symbol, custom: string) {
    const value = { answers: [{ id: 'stem_feature', selected: [], custom }] }
    ctx.emit('tools/result', { agent, token, name: 'ask_user_question' } as never, { isError: false, value } as never)
  }
  function save(data: object, receipt = '') {
    const id = randomUUID()
    const callId = randomUUID()
    events.push({ type: 'tool/call', data: { turn, step: 1, callId, name: 'halv_cad_draft', arguments: JSON.stringify(args(data)) } })
    const message = { toolCallId: callId, content: [{ type: 'text', text: '阀杆版本 ID: ' + id + receipt }] }
    events.push({ type: 'tool/result', data: { turn, step: 1, message } })
    return id
  }
  return { send, tool, answer, save, events, draw: (data: object) => tool('halv_cad_draft', args(data)) }
}

it('binds a located surface answer to the pending stem and replays the saved finish on edits', async () => {
  const chat = conversation()
  const text = shaft + '，' + slot + '，第2段外圆粗糙度Ra1.6'
  const reply = '第2段外圆粗糙度Ra1.6μm'
  const pending = prepareStem(text)
  if (pending?.route !== 'stem-question') throw new Error('Missing surface question')
  await chat.send(text)
  expect(await chat.draw(input(shaft + '，' + slot))).toMatchObject({ kind: 'deny' })
  await chat.send(reply)
  const confirmed = stemAnswer(pending, reply)
  if (confirmed?.route !== 'stem') throw new Error('Missing confirmed surface')
  const recipe = { stem: confirmed.expected }
  expect(await chat.draw(recipe)).toEqual({ kind: 'allow' })
  const id = chat.save(recipe)
  const edit = '把阀杆第2段外圆粗糙度改为Rz6.3μm'
  await chat.send(edit)
  const revised = input(edit, { id, stem: recipe.stem })
  expect(await chat.draw({ stem: { ...recipe.stem, parentId: id } })).toMatchObject({ kind: 'deny' })
  expect(await chat.draw(revised)).toEqual({ kind: 'allow' })
})

it('preserves the scoped size returned by Main across later stem edits', async () => {
  const chat = conversation()
  const head = '左端方头按企标长18转角0°'
  const text = [shaft, '系列V1', '工序精铣', head].join('，')
  const recipe = input(text)
  expect(recipe.stem.ruleScope).toEqual({ series: 'V1', operation: '精铣', end: 'left' })
  expect(recipe.stem.segments[0]?.square).not.toHaveProperty('side')
  await chat.send(text)
  expect(await chat.draw({ stem: { ...recipe.stem, ruleScope: undefined } })).toMatchObject({ kind: 'deny' })
  expect(await chat.draw(recipe)).toEqual({ kind: 'allow' })
  const parentId = chat.save(recipe, '\n方头企标: 左端 □14.5 mm · 版本 2\nDWG: example.dwg')
  await chat.send('改版中段Ø42长100')
  const revised = [{ ...plain[0], square: { side: 14.5, length: 18, angleDegrees: 0, original: head } },
    { ...plain[1], diameter: 42, length: 100 }, plain[2]]
  const revision = { stem: { units: 'mm', parentId, segments: revised } }
  expect(await chat.draw(revision)).toEqual({ kind: 'allow' })
})

it('asks for missing rule parameters and retains explicit measurements and the chosen end', () => {
  const pending = prepareStem(shaft + '，右端方头□14长18转角0°，按照企业标准')
  if (pending?.route !== 'stem-question') throw new Error('Missing rule question')
  expect(pending.fields).toEqual(['系列', '工序'])
  const plan = stemAnswer(pending, '系列 V 1，工序：精铣')
  if (plan?.route !== 'stem') throw new Error('Expected confirmed scope')
  expect(plan.expected.ruleScope).toEqual({ series: 'V 1', operation: '精铣', end: 'right' })
  expect(plan.expected.segments[2]?.square?.side).toBe(14)
  const other = { ...plan.expected, ruleScope: { ...plan.expected.ruleScope, end: 'left' } }
  expect(drawingViolation(plan, args({ stem: other }))).toBeDefined()
})

it.each(['左端方头长18转角0°，右端方头长18转角0°，按企标', '系列V2，左端方头按企标长18转角0°',
  '左端方头按企标长18转角0°，右端方头长18转角0°', '按企标，左端螺纹'])('requires clarification for %s', (extra) => {
  expect(drawingRoute(shaft + '，系列V1，工序精铣，' + extra)).toBe('stem-question')
})

it('binds a successful question reply to its own feature and rejects invented tool input', async () => {
  const chat = conversation()
  const text = sample.replace('×1.25', '')
  const pending = prepareStem(text)
  if (pending?.route !== 'stem-question') throw new Error('Missing pitch question')
  await chat.send(text)
  expect(await chat.draw(expected)).toMatchObject({ kind: 'deny' })
  const token = Symbol()
  expect(await chat.tool('ask_user_question', { questions: [pending.question] }, token)).toEqual({ kind: 'allow' })
  chat.answer(token, '螺距1.25')
  expect(await chat.draw({ stem: { units: 'mm', segments: plain } })).toMatchObject({ kind: 'deny' })
  const result = stemAnswer(pending, '螺距1.25')
  if (result?.route !== 'stem') throw new Error('Missing confirmed recipe')
  expect(await chat.draw({ stem: result.expected })).toEqual({ kind: 'allow' })
})

it('replays inherited features through an omitted edit, null removal, M8 addition and upload switch', async () => {
  const chat = conversation()
  await chat.send(sample)
  expect(await chat.draw(expected)).toEqual({ kind: 'allow' })
  const first = chat.save(expected)
  await chat.send('改版中段Ø42长100')
  const updated = [plain[0], { ...plain[1], diameter: 42, length: 100 }, plain[2]]
  const omitted = { stem: { parentId: first, units: 'mm', segments: updated } }
  const dropped = [{ ...plain[0], square: null }, updated[1], updated[2]]
  expect(await chat.draw({ stem: { ...omitted.stem, segments: dropped } })).toMatchObject({ kind: 'deny' })
  expect(await chat.draw(omitted)).toEqual({ kind: 'allow' })
  const second = chat.save(omitted)
  await chat.send('去掉右端内螺纹')
  const remove = { stem: { ...omitted.stem, parentId: second, segments: [updated[0], updated[1], { ...updated[2], thread: null }] } }
  expect(await chat.draw(remove)).toEqual({ kind: 'allow' })
  const third = chat.save(remove)
  await chat.send('右端新增M8孔')
  expect(await chat.draw(expected)).toMatchObject({ kind: 'deny' })
  const detail = '螺距1.25，精度6H，右旋，有效深12，底孔Ø6.8深16，平底'
  await chat.send(detail)
  const added = { ...thread, original: '右端新增M8孔，' + detail }
  const final = [segments[0], { ...segments[1], ...updated[1] }, { ...plain[2], thread: added }]
  expect(await chat.draw({ stem: { units: 'mm', parentId: second, segments: final } })).toMatchObject({ kind: 'deny' })
  expect(await chat.draw({ stem: { units: 'mm', parentId: third, segments: final } })).toEqual({ kind: 'allow' })
  chat.events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'file' }] } })
  await chat.send('改版中段Ø44长110')
  expect(await chat.draw(omitted)).toMatchObject({ kind: 'deny' })
})
