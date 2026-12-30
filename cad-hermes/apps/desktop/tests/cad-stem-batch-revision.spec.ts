import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { reviseStem } from '../src/cad-flange-revision.ts'
import type { LocalCadChannel } from '../src/cad-local-drawing.ts'
import { resolvePart } from '../src/cad-part-version.ts'
import { stemRecipe } from '../src/cad-stem-model.ts'

const sessionId = 'stem-batch'
const jobId = randomUUID()
const requestId = randomUUID()
const drawingId = randomUUID()
const request = { action: 'stem-revise', sessionId, jobId, requestId }
const skills = [{ skillId: 'omnicad-drafting', name: '制图', description: '', enabled: true }]
const square = { side: 14, length: 18, angleDegrees: 0 }
const left = { id: 'left', diameter: 30, length: 50, square }
const guide = { id: 'guide', diameter: 40, length: 90, designation: 'k6' }
const right = { id: 'right', diameter: 24, length: 40 }
const recipe = stemRecipe.parse({
  units: 'mm', segments: [left, guide, right], datums: { design: 'left' },
})
const first = { index: 0, diameter: 40, length: 51 }
const second = { index: 1, diameter: 30, length: 91 }

function fixture(parent = recipe) {
  const stem = { drawingId, recipe: parent }
  const read = vi.fn(async (session: string, id?: string) => {
    if (session === sessionId && id === jobId) return { jobId, stem, summary: '阀杆', dwgPath: 'stem.dwg' }
  })
  const draw = vi.fn<LocalCadChannel['draw']>()
  const channel = { draw, attach: vi.fn<LocalCadChannel['attach']>() }
  const submit = (changes: object) => reviseStem({ ...request, ...changes }, channel, skills, { read })
  const resolve = async () => {
    const call = draw.mock.calls[0]
    if (!call) throw new Error('缺少合并绘图请求')
    const input: unknown = JSON.parse(call[0])
    return resolvePart(input, call[1], call[2], read)
  }
  return { submit, read, draw, resolve }
}

it('逆序互换两段轴径只绘制一次，整轴验证前不拒绝中间等径', async () => {
  const { submit, read, draw, resolve } = fixture()
  const datums = { measurement: 'shoulder-1' }
  await submit({ edits: [{ ...second, designation: null }, { ...first, designation: ' js10 ' }], datums })
  expect(read).toHaveBeenCalledExactlyOnceWith(sessionId, jobId)
  expect(draw).toHaveBeenCalledExactlyOnceWith(expect.any(String), sessionId, requestId)
  expect((await resolve()).stem).toEqual({
    drawingId, parentId: jobId, recipe: {
      units: 'mm', datums, segments: [
        { ...left, length: 51, diameter: 40, designation: 'js10' },
        { id: 'guide', length: 91, diameter: 30 }, right,
      ],
    },
  })
  expect(recipe.segments).toEqual([left, guide, right])
})

it('同版移除方头、新增粗糙度，保留省略的配合及基准', async () => {
  const { submit, resolve } = fixture()
  const roughness = { parameter: 'Ra', value: 1.6, removal: 'required', unit: 'μm' }
  await submit({ edits: [{ ...first, square: null }, { ...second, roughness }] })
  expect((await resolve()).stem?.recipe).toEqual({
    ...recipe, segments: [
      { id: 'left', length: 51, diameter: 40 },
      { ...guide, length: 91, diameter: 30, roughness }, right,
    ],
  })
})

it('单段旧请求和单项批量请求生成相同内容，可一次清空整轴基准', async () => {
  const single = fixture()
  const batch = fixture()
  const change = { ...second, diameter: 42, designation: 'h7' }
  await single.submit({ ...change, datums: null })
  await batch.submit({ edits: [change], datums: null })
  expect(batch.draw.mock.calls).toEqual(single.draw.mock.calls)
  expect((await batch.resolve()).stem?.recipe.datums).toBeUndefined()
})

it('最终仍等径时交由 resolvePart 整体验证拒绝', async () => {
  const { submit, resolve, draw } = fixture()
  await submit({ edits: [first, { ...second, diameter: 40 }] })
  await expect(resolve()).rejects.toThrow('相邻轴段等径')
  expect(draw).toHaveBeenCalledTimes(1)
})

it('拒绝混用、重复、越界和任一非法编辑，不提交部分修改', async () => {
  const { submit, draw } = fixture()
  for (const invalid of [
    { edits: [] }, { ...first, edits: [second] }, { edits: [first], designation: null },
    { edits: [first, { ...first, length: 52 }] }, { edits: [first, { ...second, index: 3 }] },
    { edits: [first, { ...second, index: -1 }] }, { edits: [first, { ...second, index: 1.5 }] },
    { edits: [first, { ...second, datums: null }] }, { edits: [first, { ...second, designation: 'H7' }] },
    { edits: [first, { ...second, length: 0 }] }, { edits: [first, { ...second, id: 'other' }] },
    { edits: [first], requestId: jobId }, { edits: [first], sessionId: 'other' },
  ]) {
    await expect(submit(invalid)).rejects.toThrow()
  }
  expect(draw).not.toHaveBeenCalled()
})

it('允许 500 段，超过上限在读取父版前拒绝', async () => {
  const segments = Array.from({ length: 500 }, (_, index) => ({ diameter: 30 + index % 2, length: 10 }))
  const { submit, read, draw, resolve } = fixture(stemRecipe.parse({ units: 'mm', segments }))
  const edits = segments.map(({ diameter }, index) => ({ index, length: 11, diameter }))
  await expect(submit({ edits: [...edits, { index: 500, length: 11, diameter: 30 }] })).rejects.toThrow()
  expect(read).not.toHaveBeenCalled()
  await submit({ edits })
  expect(draw).toHaveBeenCalledTimes(1)
  expect((await resolve()).stem?.recipe.segments).toEqual(segments.map(item => ({ ...item, length: 11 })))
})
