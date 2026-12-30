import { expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { conversation } from './cad-draft-conversation.fixture.ts'
import { manifest } from './cad-draft-adapter.fixture.ts'
import { requestLocalCad } from '../src/cad-local-request.ts'
import { prepareStem, stemAnswer } from '../src/cad-draft-stem.ts'

const shaft = '画阶梯阀杆，单位mm，从左到右Ø30长50、Ø40 k6长90、Ø24长40'
const slot = '第2段正面轴向长圆键槽宽 8、圆心距 28、深 4、距本段左端 20'
const prompt = shaft + '，' + slot
const equation = '槽宽 8 mm + 圆心距 28 mm = 槽总长 36 mm'
const left = { diameter: 30, length: 50 }
const middle = { diameter: 40, designation: 'k6', length: 90 }
const right = { diameter: 24, length: 40 }
const blank = { units: 'mm', segments: [left, middle, right] }

function drawing(original: string, totalLength = 36, parentId?: string) {
  const cut = { width: 8, totalLength, face: 'front', depth: 4, offset: 20, original }
  return { units: 'mm', parentId, segments: [left, { ...middle, slot: cut }, right] as const }
}

it.each(['确认总长36', '总长36', '确认槽总长 36 mm'])('实际对话仅确认槽总长并保留原注与轴段：%s', async (answer) => {
  const { submit, saved } = await conversation()
  const expected = drawing(slot + '，' + answer)
  const draw = manifest({ stem: expected })
  const first = await submit(prompt, draw)
  expect(first.reminder).toContain(equation)
  expect(first.reminder).toContain('两端最外缘')
  expect(requestLocalCad).not.toHaveBeenCalled()
  const result = await submit(answer, manifest({ stem: blank }), manifest({ stem: drawing(slot, 35) }), draw)
  expect(result.errors).toEqual(['CAD_ROUTE_MISMATCH', 'CAD_ROUTE_MISMATCH', undefined])
  expect(requestLocalCad).toHaveBeenCalledTimes(1)
  expect([...saved.values()][0]?.stem?.recipe.segments[1]?.slot).toEqual(expected.segments[1].slot)
})

it('长36、冲突、亚微米或夹带改动均不得出图，更正后只保留有效回复', async () => {
  const { submit } = await conversation()
  await submit(prompt)
  const draw = manifest({ stem: drawing(slot + '，总长36') })
  for (const answer of ['长36', '确认', '确认总长35.999', '总长36.0001', '总长3 6', '总长36，深5']) {
    const result = await submit(answer, draw)
    expect(result.reminder).toContain('总长')
    if (answer === '确认总长35.999') expect(result.reminder).toContain(equation)
  }
  expect(requestLocalCad).not.toHaveBeenCalled()
  expect((await submit('总长36', draw)).errors).toEqual([undefined])
})

it('初始长36没有明确外缘或圆心定义，等待用户确认', async () => {
  const { submit } = await conversation()
  const ambiguous = slot.replace('圆心距 28', '长36')
  const draw = manifest({ stem: drawing(ambiguous + '，确认总长36') })
  const asked = await submit(shaft + '，' + ambiguous, draw)
  expect(asked.reminder).toContain('两端最外缘')
  expect(asked.reminder).not.toContain(equation)
  expect(requestLocalCad).not.toHaveBeenCalled()
  expect((await submit('确认总长36', draw)).errors).toEqual([undefined])
})

it('改版通过问答工具补总长时保留父版和槽参数', async () => {
  const { submit, saved, adapter } = await conversation({ id: 'stem_feature', selected: [], custom: '确认总长36' })
  await submit(shaft, manifest({ stem: blank }))
  const [parentId] = saved.keys()
  if (!parentId) throw new Error('缺少轴段父版')
  const command = slot.replace('第2段', '第2段新增')
  const pending = prepareStem(command, { id: parentId, stem: { ...blank, units: 'mm' } })
  if (pending?.route !== 'stem-question') throw new Error('缺少总长追问')
  adapter.question = { questions: [pending.question] }
  const expected = drawing(command + '，确认总长36', 36, parentId)
  const result = await submit(command, manifest({ stem: expected }))
  expect(result.reminder).toContain(equation)
  expect(result.errors).toEqual([undefined, undefined])
  expect([...saved.values()].at(-1)?.stem?.parentId).toBe(parentId)
})

it('整微米相加后换回毫米，避免浮点尾数，保留其他加工特征', () => {
  const text = prompt.replace('宽 8', '宽 8.001').replace('圆心距 28', '中心距 28.002') + '，左端方头□14长18转角0°'
  const pending = prepareStem(text)
  if (pending?.route !== 'stem-question') throw new Error('缺少总长追问')
  expect(pending.question.question).toContain('槽宽 8.001 mm + 圆心距 28.002 mm = 槽总长 36.003 mm')
  expect(pending.question.options).toEqual([{ label: '确认总长 36.003 mm' }])
  const done = stemAnswer(pending, '总长36.0030')
  if (done?.route !== 'stem') throw new Error('整微米补答失败')
  expect(done.expected.segments[0]?.square?.side).toBe(14)
  expect(done.expected.segments[1]?.slot).toMatchObject({ width: 8.001, totalLength: 36.003 })
})

it.each(['28.0001', '28.000000000000001', '0', '27.999'])('原始圆心距 %s 不得舍入为匹配', (value) => {
  const result = prepareStem(prompt.replace('圆心距 28', '圆心距' + value + '总长36'))
  expect(result?.route).toBe('stem-question')
})

it.each(['解释一下轴段长度公差', '长江有多长', '取消'])('切换话题后旧总长回复失效，新轴段只采用本次圆心距 %s', async (topic) => {
  const { submit } = await conversation()
  await submit(prompt)
  expect((await submit(topic)).reminder).toBe('')
  expect((await submit('确认总长36')).reminder).toBe('')
  const next = await submit(prompt.replace('圆心距 28', '圆心距 30'))
  expect(next.reminder).toContain('槽总长 38 mm')
  const stale = await submit('总长36', manifest({ stem: drawing(slot + '，总长36') }))
  expect(stale.reminder).toContain('槽总长 38 mm')
  expect(requestLocalCad).not.toHaveBeenCalled()
})

it.each([
  slot.replace('深 4、', ''), slot.replace('深 4', '深 0.01'),
  slot.replace('圆心距 28', '长 36'), slot.replace('圆心距 28', '圆心距 62'),
  slot.replace('圆心距 28', '圆心距 28、总长 38'),
])('缺参、歧义、冲突或越界时不提供快捷确认 %s', (clause) => {
  expect(prepareStem(shaft + '，' + clause)).toMatchObject({ route: 'stem-question', question: { options: [] } })
})

function originalStem() {
  const plan = prepareStem(prompt + '，总长36')
  if (plan?.route !== 'stem') throw new Error('缺少带槽首版')
  return { id: randomUUID(), stem: plan.expected }
}

it('用圆心距改图，误填总长后仍可确认，原图保留', () => {
  const parent = originalStem()
  const edit = '第2段键槽圆心距从28改为30.001'
  const pending = prepareStem(edit, parent)
  if (pending?.route !== 'stem-question') throw new Error('缺少确认')
  const answer = '确认总长 38.001 mm'
  expect(pending.question.options).toEqual([{ label: answer }])
  const retry = stemAnswer(pending, '总长38')
  if (retry?.route !== 'stem-question') throw new Error('应拒绝错误总长')
  expect(retry.question.options).toEqual(pending.question.options)
  const done = stemAnswer(retry, answer)
  if (done?.route !== 'stem-revision') throw new Error('缺少确认后的新版')
  expect(done.expected.parentId).toBe(parent.id)
  const before = parent.stem.segments[1]?.slot
  expect(before?.totalLength).toBe(36)
  expect(done.expected.segments[1]?.slot).toEqual({ ...before, totalLength: 38.001, original: edit + '，' + answer })
})

it.each(['从27改为30', '改为28', '改为30.0001', '改为62', '改为30，深5', '改为0', '改为30，确认总长36'])(
  '改圆心距时拦截错误或多余输入 %s', (change) => {
    const plan = prepareStem('第2段键槽中心距' + change, originalStem())
    expect(plan).toMatchObject({ route: 'stem-question', question: { options: [] } })
  })
