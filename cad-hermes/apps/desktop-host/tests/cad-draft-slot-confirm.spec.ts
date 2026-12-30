import { expect, it } from 'vitest'
import { conversation } from './cad-draft-conversation.fixture.ts'
import { manifest } from './cad-draft-adapter.fixture.ts'
import { requestLocalCad } from '../src/cad-local-request.ts'
import { prepareStem } from '../src/cad-draft-stem.ts'

const shaft = '画阶梯阀杆，单位mm，从左到右Ø30长50、Ø40 k6长90、Ø24长40'
const slot = '第2段正面轴向长圆键槽宽 8、圆心距 28、深 4、距本段左端 20'
const prompt = shaft + '，' + slot
const revision = slot.replace('第2段', '第2段新增')
const id = 'stem_feature'
const label = '确认总长 36 mm'
const left = { diameter: 30, length: 50 }
const middle = { diameter: 40, length: 90, designation: 'k6' }
const right = { diameter: 24, length: 40 }
const blank = { units: 'mm' as const, segments: [left, middle, right] }

function question(parentId?: string) {
  const pending = parentId ? prepareStem(revision, { id: parentId, stem: blank }) : prepareStem(prompt)
  if (pending?.route !== 'stem-question') throw new Error('缺少键槽总长追问')
  expect(pending.question.id).toBe(id)
  expect(pending.question.options).toStrictEqual([{ label }])
  expect(pending.question.question).toContain('槽宽 8 mm + 圆心距 28 mm = 槽总长 36 mm')
  return pending.question
}

function confirmed(answer: string, parentId?: string) {
  const original = (parentId ? revision : slot) + '，' + answer
  const cut = { width: 8, totalLength: 36, depth: 4, offset: 20, face: 'front', original }
  return { units: 'mm', segments: [left, { ...middle, slot: cut }, right], ...parentId && { parentId } }
}

it.each([false, true])('仅单选确认后提交完整轴段、原注和槽总长，父版改图=%s', async (edit) => {
  const { submit, adapter, saved } = await conversation({ id, selected: [label] })
  if (edit) {
    const initial = await submit(shaft, manifest({ stem: blank }))
    expect(initial.errors).toEqual([undefined])
    expect(saved.size).toBe(1)
  }
  const [parentId] = saved.keys()
  const ask = question(parentId)
  adapter.question = { questions: [ask] }
  const firstStep = adapter.requests.length
  const stem = confirmed(label, parentId)
  const result = await submit(edit ? revision : prompt, manifest({ stem }))
  const tools = adapter.requests[firstStep]?.tools?.map(tool => tool.name)
  expect(tools).toContain('ask_user_question')
  if (!edit) expect(tools).toEqual(['ask_user_question'])
  expect(result.reminder).toContain('ask_user_question')
  expect(result.reminder).toContain(JSON.stringify({ questions: [ask] }))
  expect(result.errors).toEqual([undefined, undefined])
  expect(requestLocalCad).toHaveBeenCalledTimes(edit ? 2 : 1)
  const delivered = [...saved.values()].at(-1)?.stem
  expect(delivered?.parentId).toBe(parentId)
  expect(delivered?.recipe.segments).toEqual(stem.segments)
})

it.each([
  { options: [{ label: '确认总长 28 mm' }] },
  { options: [{ label }, { label: '确认总长 35 mm' }] },
  { options: [] },
])('拦截模型替换、追加或删除确认项 %#', async ({ options }) => {
  const { submit, adapter, saved } = await conversation({ id, selected: [label] })
  adapter.question = { questions: [{ ...question(), options }] }
  const result = await submit(prompt, manifest({ stem: confirmed(label) }))
  expect(result.errors[0]).toBe('CAD_STEM_FEATURE_REQUIRED')
  expect(requestLocalCad).not.toHaveBeenCalled()
  expect(saved.size).toBe(0)
})

it.each([
  { selected: ['总长36'] },
  { selected: ['确认总长 35 mm'] },
  { selected: [label], custom: '总长36' },
  { selected: [label], custom: '总长35' },
  { selected: [], custom: '总长35' },
  { selected: [], custom: '长36' },
])('伪造选择、混答或含糊冲突的手填值均不能授权出图 %#', async (answer) => {
  const { submit, adapter, saved } = await conversation({ id, ...answer })
  adapter.question = { questions: [question()] }
  await submit(prompt, manifest({ stem: confirmed(label) }), manifest({ stem: confirmed('总长36') }))
  expect(requestLocalCad).not.toHaveBeenCalled()
  expect(saved.size).toBe(0)
  const retry = await submit('总长36', manifest({ stem: confirmed('总长36') }))
  expect(retry.errors).toEqual([undefined])
  expect(requestLocalCad).toHaveBeenCalledTimes(1)
})

it('提供单选项后仍可手填总长，保留实际手填文字', async () => {
  const custom = '确认总长36'
  const { submit, adapter, saved } = await conversation({ id, selected: [], custom })
  adapter.question = { questions: [question()] }
  const stem = confirmed(custom)
  const result = await submit(prompt, manifest({ stem }))
  expect(result.errors).toEqual([undefined, undefined])
  expect(requestLocalCad).toHaveBeenCalledTimes(1)
  expect([...saved.values()][0]?.stem?.recipe.segments).toEqual(stem.segments)
})
