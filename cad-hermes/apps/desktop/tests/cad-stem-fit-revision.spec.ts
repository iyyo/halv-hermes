import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { reviseStem } from '../src/cad-flange-revision.ts'
import * as delivery from '../src/cad-local-delivery.ts'
import { createLocalCadChannel, type LocalCadChannel } from '../src/cad-local-drawing.ts'
import { resolvePart } from '../src/cad-part-version.ts'
import { stemInspection, stemRecipe } from '../src/cad-stem-manifest.ts'

const sessionId = 'stem-fit'
const jobId = randomUUID()
const requestId = randomUUID()
const left = { diameter: 30, length: 50 }
const guide = { id: 'guide', diameter: 40, length: 90 }
const right = { diameter: 24, length: 40 }
const recipe = stemRecipe.parse({
  units: 'mm', datums: { design: 'left' },
  segments: [left, { ...guide, designation: 'k6' }, right],
})
const edit = { action: 'stem-revise', sessionId, jobId, requestId, index: 1, diameter: 40, length: 90 }
const skills = [{ skillId: 'omnicad-drafting', name: '制图', description: '', enabled: true }]

afterEach(() => { vi.restoreAllMocks() })

function change(fields: object, original = recipe) {
  const stem = { parentId: jobId, units: 'mm', segments: [left, { ...guide, ...fields }, right] }
  return resolvePart({ stem }, sessionId, requestId, async () => ({ stem: { drawingId: jobId, recipe: original } }))
}

it('仅修改轴公差代号即可生成新版，同号重试复用，换代号或清空不能串用结果', async () => {
  const publish = vi.spyOn(delivery, 'deliverLocalDrawing').mockImplementation(async () => ({ dwgPath: 'stem.dwg' }))
  const results = new Map<string, delivery.LocalDrawingFiles>()
  const read = async (session: string, id?: string) => {
    if (!id || session !== sessionId) return
    const result = results.get(id)
    if (result) return { ...result, jobId: id, summary: '阀杆' }
  }
  const channel = createLocalCadChannel('test', 'test.py', vi.fn(), (_, id, files) => { results.set(id, files) },
    undefined, undefined, undefined, undefined, undefined, undefined, read)
  const submit = (fields: object) => reviseStem({ ...edit, ...fields }, channel, skills, { read })
  await channel.draw(JSON.stringify({ stem: recipe }), sessionId, jobId)
  await submit({ designation: ' js10 ' })
  await submit({ designation: 'js10' })
  await expect(submit({ designation: 'h7' })).rejects.toThrow('已关联其他图纸')
  await expect(submit({ designation: null })).rejects.toThrow('已关联其他图纸')
  expect(publish).toHaveBeenCalledTimes(2)
  expect(results.get(jobId)?.stem?.recipe).toEqual(recipe)
  const revised = results.get(requestId)?.stem
  if (!revised) throw new Error('缺少配合代号改版')
  expect(revised).toEqual({
    drawingId: jobId, parentId: jobId,
    recipe: { ...recipe, segments: [left, { ...guide, designation: 'js10' }, right] },
  })
  const inspection = stemInspection(revised.recipe, jobId)
  expect(inspection.characteristics.find(item => item.dimensionId === 'segment-guide-diameter'))
    .toMatchObject({ designation: 'js10', nominal: 40, lowerLimit: null, upperLimit: null })

  const clearedId = randomUUID()
  const clear = { jobId: requestId, requestId: clearedId, designation: null }
  await submit(clear)
  await submit(clear)
  expect(results.get(clearedId)?.stem).toEqual({
    drawingId: jobId, parentId: requestId, recipe: { ...recipe, segments: [left, guide, right] },
  })
  expect(results.get(clearedId)?.stem?.recipe.segments[1]).not.toHaveProperty('designation')
  expect(publish).toHaveBeenCalledTimes(3)
  const resize = { jobId: clearedId, requestId: randomUUID(), length: 91 }
  await submit(resize)
  expect(results.get(resize.requestId)?.stem?.recipe.segments[1]).toEqual({ ...guide, length: 91 })
})

it('省略代号继承父版，清空后可以单独补回，拒绝无变化的改版', async () => {
  const resized = await change({ length: 100 })
  expect(resized.stem?.recipe.segments[1]).toEqual({ ...guide, length: 100, designation: 'k6' })
  await expect(change({})).rejects.toThrow('相同')
  await expect(change({ designation: ' k6 ' })).rejects.toThrow('相同')
  const cleared = await change({ designation: null })
  if (!cleared.stem) throw new Error('缺少清空后的阀杆')
  await expect(change({ designation: null }, cleared.stem.recipe)).rejects.toThrow('相同')
  const restored = await change({ designation: ' k6 ' }, cleared.stem.recipe)
  expect(restored.stem?.recipe).toEqual(recipe)
})

it('旧图代号仅允许原段原值沿用，也可明确更正或清空', async () => {
  const legacy = stemRecipe.parse({ ...recipe, segments: [left, { ...guide, designation: 'H7' }, right] })
  for (const fields of [{ length: 91 }, { length: 91, designation: 'H7' }]) {
    const next = await change(fields, legacy)
    expect(next.stem?.recipe.segments[1]).toEqual({ ...guide, length: 91, designation: 'H7' })
  }
  await expect(change({ designation: 'H8' }, legacy)).rejects.toThrow()
  expect((await change({ designation: 'h7' }, legacy)).stem?.recipe.segments[1]?.designation).toBe('h7')
  expect((await change({ designation: null }, legacy)).stem?.recipe.segments[1]).toEqual(guide)
})

it.each(['', '  ', 'K6', 'h', 'a1b', 'abc1', 'h123', 'k 6', 'k6/7', 6, false])(
  '桌面请求和直接改版均拦截非法新代号 %s', async (designation) => {
    const read = vi.fn(async () => ({ jobId, summary: '阀杆', dwgPath: 'stem.dwg', stem: { drawingId: jobId, recipe } }))
    const channel = { attach: vi.fn<LocalCadChannel['attach']>(), draw: vi.fn<LocalCadChannel['draw']>() }
    await expect(reviseStem({ ...edit, designation }, channel, skills, { read })).rejects.toThrow()
    expect(read).not.toHaveBeenCalled()
    expect(channel.draw).not.toHaveBeenCalled()
    await expect(change({ designation, length: 91 })).rejects.toThrow()
  })
