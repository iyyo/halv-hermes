import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { conversation } from './cad-draft-conversation.fixture.ts'
import { manifest } from './cad-draft-adapter.fixture.ts'
import { requestLocalCad } from '../src/cad-local-request.ts'
import { prepareStem, stemAnswer } from '../src/cad-draft-stem.ts'

const shaft = '画阶梯阀杆，单位mm，从左到右Ø30长50、Ø40 k6长90、Ø24长40'
const end = '右端外螺纹M24×2-6g左旋'
const thread = { kind: 'external', diameter: 24, pitch: 2, grade: '6g', hand: 'left', length: 16, rootDiameter: 21 }

function pending(note = end) {
  const plan = prepareStem(shaft + '，' + note)
  if (plan?.route !== 'stem-question') throw new Error('应追问外螺纹尺寸')
  return plan
}

it('实际对话拒绝小径25后接受有效长16、小径21，仅交付一次且原注排除错误回复', async () => {
  const { submit, saved } = await conversation()
  const expected = { ...thread, original: end + '，有效长16，小径21' }
  const draw = manifest({ stem: { units: 'mm', segments: [
    { diameter: 30, length: 50 }, { diameter: 40, designation: 'k6', length: 90 },
    { diameter: 24, length: 40, thread: expected },
  ] } })
  expect((await submit(shaft + '，' + end, draw)).reminder).toContain('外螺纹小径')
  const invalid = await submit('小径25', draw)
  expect(invalid.reminder).toContain('小径')
  expect(invalid.reminder).not.toContain('通用 manifest')
  const next = await submit('有效长16', draw)
  expect(next.reminder).toContain('外螺纹小径')
  expect(next.reminder).not.toContain('有效长度')
  expect(requestLocalCad).not.toHaveBeenCalled()
  expect((await submit('小径21', draw)).errors).toEqual([undefined])
  expect(requestLocalCad).toHaveBeenCalledTimes(1)
  expect([...saved.values()][0]?.stem?.recipe.segments[2]?.thread).toEqual(expected)
})

it.each([
  '小径25', '小径24', '小径0', '小径21.0001', '小径21.000000000000001', '有效长40', '有效长41',
  '有效长0', '有效长16.0001', '小径21，小径22', '有效长16，有效长17', '右旋', 'LH', 'M25',
  '螺距3', '等级6G', '内螺纹', '底孔深20', '小径21，有效长16，右旋',
])('拒绝错误或冲突补答并允许继续填写 %s', (bad) => {
  const first = pending()
  const retry = stemAnswer(first, bad)
  if (retry?.route !== 'stem-question') throw new Error('错误补答必须保留追问')
  expect(retry.fields).toEqual(first.fields)
  expect(retry.work).toEqual(first.work)
  const done = stemAnswer(retry, '有效长16，小径21')
  if (done?.route !== 'stem') throw new Error('更正后应恢复出图')
  expect(done.expected.segments[2]?.thread).toEqual({ ...thread, original: end + '，有效长16，小径21' })
})

it.each([
  ['右端外螺纹', 'M23', 'M24×2-6g左旋'],
  ['右端外螺纹', '公称直径25', 'M24×2-6g左旋'],
  ['右端外螺纹', '螺距24', 'M24×2-6g左旋'],
  ['右端外螺纹M24', '螺距0', '螺距2，等级6g，左旋'],
  ['右端外螺纹M24×2', '等级6G', '等级6g，左旋'],
  ['右端外螺纹M24×2', '等级6g6H', '等级6g，左旋'],
  ['右端外螺纹M24×2-6g', '左旋，右旋', '左旋'],
] as const)('尚缺其他参数时提前拒绝 %s 的 %s', (note, bad, good) => {
  const first = pending(note)
  const retry = stemAnswer(first, bad)
  if (retry?.route !== 'stem-question') throw new Error('应保留原始草稿')
  expect(retry.work).toEqual(first.work)
  const next = stemAnswer(retry, good)
  if (next?.route !== 'stem-question') throw new Error('更正后应只缺小径和长度')
  expect(next.fields).toEqual(['有效长度', '外螺纹小径'])
  const done = stemAnswer(next, '小径21，有效长16')
  if (done?.route !== 'stem') throw new Error('外螺纹应已完整')
  expect(done.expected.segments[2]?.thread).toEqual({ ...thread, original: [note, good, '小径21，有效长16'].join('，') })
})

it.each(['左旋右旋', '小径21，根径20', '有效长16，长15', 'M22', '精度6H'])(
  '初次完整注法夹带冲突时禁止通用出图 %s', (conflict) => {
    const result = prepareStem(shaft + '，' + end + '小径21有效长16，' + conflict)
    expect(result?.route).toBe('stem-question')
  })

it('内螺纹改外螺纹，错误有效长不覆盖已确认的整微米小径与父版', () => {
  const initial = prepareStem(shaft + '，右端内螺纹M8×1.25-6H右旋有效深12底孔Ø6.8深16平底')
  if (initial?.route !== 'stem') throw new Error('缺少内螺纹父版')
  const parent = { id: randomUUID(), stem: initial.expected }
  const command = '右端内螺纹改为外螺纹M24×2-6g6g左旋'
  const first = prepareStem(command, parent)
  if (first?.route !== 'stem-question') throw new Error('应追问外螺纹尺寸')
  const partial = stemAnswer(first, '小径21.001')
  if (partial?.route !== 'stem-question') throw new Error('应追问有效长')
  const retry = stemAnswer(partial, '有效长40')
  if (retry?.route !== 'stem-question') throw new Error('有效长不能等于段长')
  expect(retry.fields).toEqual(['有效长度'])
  const done = stemAnswer(retry, '有效长16.002')
  if (done?.route !== 'stem-revision') throw new Error('应沿用原版改图')
  expect(done.expected.parentId).toBe(parent.id)
  expect(done.expected.segments[2]?.thread).toEqual({
    ...thread, grade: '6g6g', rootDiameter: 21.001, length: 16.002, original: command + '，小径21.001，有效长16.002',
  })
})
