import { expect, it } from 'vitest'
import { conversation } from './cad-draft-conversation.fixture.ts'
import { manifest } from './cad-draft-adapter.fixture.ts'
import { requestLocalCad } from '../src/cad-local-request.ts'
import { prepareStem, stemAnswer } from '../src/cad-draft-stem.ts'

const shaft = '画阶梯阀杆，单位mm，从左到右Ø30长50、Ø40 k6长90、Ø24长40'
const original = '右端内螺纹M8×1.25-6H右旋有效深12底孔Ø6.8深16平底'
const edit = '右端内螺纹深度改为14'
const id = 'stem_feature'
const labels = ['有效深度', '底孔圆柱深度', '钻尖深度']
const thread = {
  kind: 'internal' as const, diameter: 8, pitch: 1.25, grade: '6H', hand: 'right' as const,
  length: 12, drillDiameter: 6.8, drillDepth: 16, tipDepth: 0, original,
}

function recipe(cut = thread) {
  return { units: 'mm' as const, segments: [
    { diameter: 30, length: 50 }, { diameter: 40, length: 90, designation: 'k6' },
    { diameter: 24, length: 40, thread: cut },
  ] }
}

async function firstVersion(selected: string[], custom?: string) {
  const flow = await conversation({ id, selected, ...custom && { custom } })
  const first = await flow.submit(shaft + '，' + original, manifest({ stem: recipe() }))
  expect(first.errors).toEqual([undefined])
  expect(requestLocalCad).toHaveBeenCalledTimes(1)
  const [parentId] = flow.saved.keys()
  if (!parentId) throw new Error('缺少阀杆首版')
  const checkParent = () => {
    expect(flow.saved.get(parentId)?.stem).toMatchObject({ drawingId: parentId, recipe: recipe() })
  }
  checkParent()
  return { ...flow, parentId, checkParent }
}

function question(parentId: string) {
  const plan = prepareStem(edit, { id: parentId, stem: recipe() })
  if (plan?.route !== 'stem-question') throw new Error('应追问内螺纹深度类型')
  expect(plan.question.id).toBe(id)
  expect(plan.question.options).toStrictEqual(labels.map(label => ({ label })))
  return plan.question
}

function revision(parentId: string, answer: string, field = 'length') {
  return { ...recipe({ ...thread, [field]: 14, original: edit + '，' + answer }), parentId }
}

it.each([
  ['有效深度', 'length', false],
  ['底孔圆柱深度', 'drillDepth', false],
  ['钻尖深度', 'tipDepth', false],
  ['有效深度', 'length', true],
] as const)('确认 %s 只改 %s，保留图号、父版和其他尺寸，手填=%s', async (answer, field, manual) => {
  const { submit, adapter, saved, parentId, checkParent } = await firstVersion(
    manual ? [] : [answer], manual ? answer : undefined,
  )
  const ask = question(parentId)
  adapter.question = { questions: [ask] }
  const start = adapter.requests.length
  const stem = revision(parentId, answer, field)
  const result = await submit(edit, manifest({ stem }))
  expect(adapter.requests[start]?.tools?.map(tool => tool.name)).toContain('ask_user_question')
  expect(result.reminder).toContain(JSON.stringify({ questions: [ask] }))
  expect(result.errors).toEqual([undefined, undefined])
  expect(requestLocalCad).toHaveBeenCalledTimes(2)
  expect(saved.size).toBe(2)
  checkParent()
  const revised = [...saved.values()].at(-1)?.stem
  expect(revised).toMatchObject({ drawingId: parentId, parentId })
  expect(revised?.recipe.segments).toEqual(stem.segments)
})

it.each([
  { selected: ['螺纹深度'] },
  { selected: ['有效深度', '底孔圆柱深度'] },
  { selected: ['有效深度'], custom: '有效深度' },
  { selected: ['有效深度'], custom: '钻尖深度' },
])('伪造选项、多选或混答不能改版 %#', async ({ selected, custom }) => {
  const { submit, adapter, saved, parentId, checkParent } = await firstVersion(selected, custom)
  adapter.question = { questions: [question(parentId)] }
  await submit(edit, manifest({ stem: revision(parentId, '有效深度') }))
  expect(requestLocalCad).toHaveBeenCalledTimes(1)
  expect(saved.size).toBe(1)
  checkParent()
})

it('模型篡改候选项不能授权改版', async () => {
  const { submit, adapter, saved, parentId, checkParent } = await firstVersion(['有效深度'])
  adapter.question = { questions: [{ ...question(parentId), options: [{ label: '有效深度' }] }] }
  const result = await submit(edit, manifest({ stem: revision(parentId, '有效深度') }))
  expect(result.errors[0]).toBe('CAD_STEM_FEATURE_REQUIRED')
  expect(requestLocalCad).toHaveBeenCalledTimes(1)
  expect(saved.size).toBe(1)
  checkParent()
})

it('明确指定有效深度但旧值错误时拒绝改版', async () => {
  const { submit, saved, parentId, checkParent } = await firstVersion([])
  const command = '右端内螺纹有效深度从13改为14'
  const stem = { ...recipe({ ...thread, length: 14, original: command }), parentId }
  const result = await submit(command, manifest({ stem }))
  expect(result.errors[0]).toBe('CAD_STEM_FEATURE_REQUIRED')
  expect(requestLocalCad).toHaveBeenCalledTimes(1)
  expect(saved.size).toBe(1)
  checkParent()
})

it('只剩一项合法深度也须确认，错端、额外改动和其他深度不能授权', async () => {
  const { parentId } = await firstVersion([])
  const parent = { id: parentId, stem: recipe() }
  const pending = prepareStem('右端内螺纹深度从12改为14', parent)
  if (pending?.route !== 'stem-question') throw new Error('应当确认具体深度')
  expect(pending.question.options).toEqual([{ label: '有效深度' }])
  for (const answer of ['底孔圆柱深度', '有效深度，底孔直径改为7', '钻尖深度', '确认']) {
    expect(stemAnswer(pending, answer)?.route).not.toBe('stem-revision')
  }
  expect(stemAnswer(pending, '有效深')?.route).toBe('stem-revision')
  const wrong = prepareStem('左端内螺纹有效深改为14', parent)
  expect(wrong).toMatchObject({ route: 'stem-question', question: { options: [] } })
})

it('聊天补答沿用原追问并保留加工端，切换话题后失效', async () => {
  const { submit, parentId, saved } = await firstVersion([])
  await submit(edit)
  await submit('左端内螺纹有效深度')
  expect(saved.size).toBe(1)
  const reply = '右端内螺纹有效深度'
  const result = await submit(reply, manifest({ stem: revision(parentId, reply) }))
  expect(result.errors).toEqual([undefined])
  expect(saved.size).toBe(2)
  await submit('右端内螺纹深度改为15')
  expect((await submit('取消')).reminder).toBe('')
  expect((await submit('有效深度')).reminder).toBe('')
  expect(saved.size).toBe(2)
})
