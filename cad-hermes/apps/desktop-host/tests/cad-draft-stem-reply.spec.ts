import { afterEach, expect, it, vi } from 'vitest'
import { conversation } from './cad-draft-conversation.fixture.ts'
import { prepareStem } from '../src/cad-draft-stem.ts'
import * as upload from '../src/cad-draft-upload.ts'
import { requestLocalCad } from '../src/cad-local-request.ts'
import { manifest } from './cad-draft-adapter.fixture.ts'

const shaft = '画阶梯阀杆，单位mm，从左到右Ø30长50、Ø40长90、Ø24长40'
const left = { diameter: 30, length: 50 }
const middle = { diameter: 40, length: 90 }
const right = { diameter: 24, length: 40 }
const head = '左端方头□14长18'
const thread = '右端外螺纹M24×2-6g左旋'
const headAnswer = '左端方头转角25°'
const threadAnswer = '右端外螺纹小径21有效长16'

function square(original: string, angleDegrees = 25) {
  return { ...left, square: { side: 14, length: 18, angleDegrees, original } }
}

function external(original: string) {
  return { ...right, thread: {
    kind: 'external', diameter: 24, pitch: 2, grade: '6g', hand: 'left', rootDiameter: 21, length: 16, original,
  } }
}

afterEach(() => { vi.restoreAllMocks() })

it('同一新绘先后补齐两端，错端、错特征和冲突回复均不查询父版', async () => {
  const lookup = vi.spyOn(upload, 'revisionParent')
  const { submit, saved } = await conversation()
  const expected = { units: 'mm', segments: [
    square(head + '，' + headAnswer), middle, external(thread + '，' + threadAnswer),
  ] }
  const draw = manifest({ stem: expected })
  expect((await submit([shaft, head, thread].join('，'))).reminder).toContain('转角')
  for (const text of ['右端方头转角25°', '左端外螺纹小径21', '左端方头14', '左端方头转角2 5°', '左端方头长19转角25°']) {
    expect((await submit(text, draw)).reminder, text).toContain('转角')
  }
  expect((await submit(headAnswer)).reminder).toContain('外螺纹小径')
  for (const text of ['左端外螺纹小径21有效长16', '右端内螺纹有效长16', '右端外螺纹小径21小径22有效长16']) {
    expect((await submit(text, draw)).reminder, text).toContain('外螺纹小径')
  }
  expect(requestLocalCad).not.toHaveBeenCalled()
  expect((await submit(threadAnswer, draw)).errors).toEqual([undefined])
  expect(lookup).not.toHaveBeenCalled()
  expect([...saved.values()][0]?.stem?.recipe).toMatchObject(expected)
})

it('追问卡自填保留端位、空格和原注法', async () => {
  const custom = '左端方头转角 25°'
  const { submit, adapter, saved } = await conversation({ id: 'stem_feature', selected: [], custom })
  const prompt = shaft + '，' + head
  const pending = prepareStem(prompt)
  if (pending?.route !== 'stem-question') throw new Error('缺少方头转角追问')
  adapter.question = { questions: [pending.question] }
  const stem = { units: 'mm', segments: [square(head + '，' + custom), middle, right] }
  expect((await submit(prompt, manifest({ stem }))).errors).toEqual([undefined, undefined])
  expect([...saved.values()][0]?.stem?.recipe).toMatchObject(stem)
})

it('分两次补小径和长度，末段与右端指向同一轴段', async () => {
  const { submit } = await conversation()
  await submit(shaft + '，' + thread)
  const first = '末段外螺纹小径21'
  const last = '右端外螺纹有效长16'
  expect((await submit(first)).reminder).toContain('有效长度')
  const stem = { units: 'mm', segments: [left, middle, external([thread, first, last].join('，'))] }
  expect((await submit(last, manifest({ stem }))).errors).toEqual([undefined])
})

it('明确改为走已保存父版，不作为新绘的角度补答', async () => {
  const { submit, saved } = await conversation()
  const original = head + '转角0°'
  const stem = { units: 'mm', segments: [square(original, 0), middle, right] }
  await submit(shaft + '，' + original, manifest({ stem }))
  const [parentId] = saved.keys()
  if (!parentId) throw new Error('缺少首版图纸')
  await submit(shaft + '，' + head)
  const change = '左端方头转角改为25°'
  const revised = { units: 'mm', parentId, segments: [square(change), middle, right] }
  const result = await submit(change, manifest({ stem: revised }))
  expect(result.reminder).toContain('parentId=' + parentId)
  expect(result.errors).toEqual([undefined])
})

it('裸等边方头按第一段定位，保留用户补充的左端方头注法', async () => {
  const { submit } = await conversation()
  const bare = '第1段14×14长18'
  expect((await submit(shaft + '，' + bare)).reminder).toContain('转角')
  const stem = { units: 'mm', segments: [square(bare + '，' + headAnswer), middle, right] }
  expect((await submit(headAnswer, manifest({ stem }))).errors).toEqual([undefined])
})

it('已绑定父版的新增方头追问只查询一次父版', async () => {
  const { submit, saved } = await conversation()
  const lookup = vi.spyOn(upload, 'revisionParent')
  await submit(shaft, manifest({ stem: { units: 'mm', segments: [left, middle, right] } }))
  const [parentId] = saved.keys()
  if (!parentId) throw new Error('缺少首版图纸')
  const command = '左端新增方头□14长18'
  expect((await submit(command)).reminder).toContain('转角')
  expect((await submit('右端方头转角25°')).reminder).toContain('转角')
  const stem = { units: 'mm', parentId, segments: [square(command + '，' + headAnswer), middle, right] }
  expect((await submit(headAnswer, manifest({ stem }))).errors).toEqual([undefined])
  expect(lookup).toHaveBeenCalledTimes(1)
  expect([...saved.values()].at(-1)?.stem?.parentId).toBe(parentId)
})
