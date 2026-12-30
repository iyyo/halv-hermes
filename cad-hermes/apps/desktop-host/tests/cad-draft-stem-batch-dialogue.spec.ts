import { expect, it } from 'vitest'
import { conversation } from './cad-draft-conversation.fixture.ts'
import { manifest } from './cad-draft-adapter.fixture.ts'
import { prepareStem } from '../src/cad-draft-stem.ts'
import { requestLocalCad } from '../src/cad-local-request.ts'

const shaft = '画阶梯阀杆，单位mm，从左到右Ø30长50、Ø40 k6长90、Ø24长40'
const command = '第1段长55，第二段轴径改为，测量基准轴肩2'
const answers = ['42 mm', '第2段轴径改为42']
const left = { diameter: 30, length: 50 }
const middle = { diameter: 40, length: 90, designation: 'k6' }
const right = { diameter: 24, length: 40 }
const original = { units: 'mm' as const, segments: [left, middle, right] }
const revised = {
  units: 'mm' as const,
  segments: [{ ...left, length: 55 }, { ...middle, diameter: 42 }, right],
  datums: { measurement: 'shoulder-2' },
}

async function firstVersion(answer?: Parameters<typeof conversation>[0]) {
  const chat = await conversation(answer)
  expect((await chat.submit(shaft, manifest({ stem: original }))).errors).toEqual([undefined])
  const [parentId] = chat.saved.keys()
  if (!parentId) throw new Error('缺少阀杆首版')
  const draw = manifest({ stem: { ...revised, parentId } })
  const verifyRevision = () => {
    expect(requestLocalCad).toHaveBeenCalledTimes(2)
    expect(chat.saved.size).toBe(2)
    expect(chat.saved.get(parentId)?.stem?.recipe).toEqual(original)
    expect([...chat.saved.values()].at(-1)?.stem).toEqual({ drawingId: parentId, parentId, recipe: revised })
  }
  return { ...chat, parentId, draw, verifyRevision }
}

it.each(answers)('多段改版补答 %s，拦截漏父版、漏首段和漏基准的出图请求', async (answer) => {
  const { submit, parentId, draw, verifyRevision } = await firstVersion()
  const pending = await submit(command, draw)
  expect(pending.reminder).toMatch(/轴径|直径/u)
  expect(pending.errors).toEqual(['CAD_STEM_FEATURE_REQUIRED'])
  expect(requestLocalCad).toHaveBeenCalledTimes(1)
  const result = await submit(answer,
    manifest({ stem: revised }),
    manifest({ stem: { ...revised, parentId, segments: [left, { ...middle, diameter: 42 }, right] } }),
    manifest({ stem: { units: 'mm', parentId, segments: revised.segments } }),
    draw)
  expect(result.errors).toEqual(['CAD_ROUTE_MISMATCH', 'CAD_ROUTE_MISMATCH', 'CAD_ROUTE_MISMATCH', undefined])
  verifyRevision()
})

it.each(answers)('问答工具 custom 补答 %s 沿用首版并合并首段、轴径和测量基准', async (custom) => {
  const { submit, adapter, parentId, draw, verifyRevision } = await firstVersion({ id: 'stem_feature', selected: [], custom })
  const pending = prepareStem(command, { id: parentId, stem: original })
  if (pending?.route !== 'stem-question') throw new Error('缺少第二段轴径追问')
  adapter.question = { questions: [pending.question] }
  const result = await submit(command, draw)
  expect(result.errors).toEqual([undefined, undefined])
  expect(adapter.detail).toContain('第1段段长 50 → 55 mm')
  expect(adapter.detail).toContain('第2段轴径原值 Ø40 mm')
  verifyRevision()
})

it.each(['第1段长60，首段长55', '第1段长55，首段长60'])('问答工具 selected 解决冲突 %s，只接受选中的 55 mm', async (conflict) => {
  const text = conflict + '，第2段轴径改为42，测量基准轴肩2'
  const { submit, adapter, parentId, draw, verifyRevision } = await firstVersion({ id: 'stem_feature', selected: ['55 mm'] })
  const pending = prepareStem(text, { id: parentId, stem: original })
  if (pending?.route !== 'stem-question') throw new Error('缺少首段段长冲突追问')
  expect(pending.question.options.map(option => option.label).sort()).toEqual(['55 mm', '60 mm'])
  adapter.question = { questions: [pending.question] }
  const unselected = manifest({ stem: {
    ...revised, parentId, segments: [{ ...left, length: 60 }, { ...middle, diameter: 42 }, right],
  } })
  const result = await submit(text, unselected, draw)
  expect(result.errors).toEqual([undefined, 'CAD_ROUTE_MISMATCH', undefined])
  verifyRevision()
})

it('错段裸值不能补入第二段，也不能单独改第三段，纠正后仍可完成原改版', async () => {
  const { submit, parentId, draw, verifyRevision } = await firstVersion()
  await submit(command)
  const wrong = manifest({ stem: { ...original, parentId, segments: [left, middle, { ...right, diameter: 42 }] } })
  const result = await submit('第3段42 mm', wrong, draw)
  expect(result.errors).toEqual(['CAD_STEM_FEATURE_REQUIRED', 'CAD_STEM_FEATURE_REQUIRED'])
  expect(requestLocalCad).toHaveBeenCalledTimes(1)
  expect((await submit('42 mm', draw)).errors).toEqual([undefined])
  verifyRevision()
})

it('取消追问后旧轴径裸值不再触发改版', async () => {
  const { submit, saved } = await firstVersion()
  expect((await submit(command)).reminder).toMatch(/轴径|直径/u)
  expect((await submit('取消')).reminder).toBe('')
  expect((await submit('42 mm')).reminder).toBe('')
  expect(requestLocalCad).toHaveBeenCalledTimes(1)
  expect(saved.size).toBe(1)
})

it('完整新绘任务接管追问，独立生成新图并清除旧补答上下文', async () => {
  const { submit, saved, parentId, draw } = await firstVersion()
  expect((await submit(command)).reminder).toMatch(/轴径|直径/u)
  const next = { units: 'mm', segments: [{ diameter: 32, length: 60 }, { diameter: 20, length: 45 }] }
  const result = await submit('画阶梯阀杆，单位mm，从左到右Ø32长60、Ø20长45', draw, manifest({ stem: next }))
  expect(result.errors).toEqual(['CAD_ROUTE_MISMATCH', undefined])
  const [id, files] = [...saved.entries()].at(-1) ?? []
  expect(id).not.toBe(parentId)
  expect(files?.stem).toEqual({ drawingId: id, recipe: next })
  expect((await submit('42 mm')).reminder).toBe('')
  expect(requestLocalCad).toHaveBeenCalledTimes(2)
})
