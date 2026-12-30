import { expect, it, vi } from 'vitest'
import { resolvePart } from '../src/cad-part-version.ts'
import { stemRecipe } from '../src/cad-stem-model.ts'
import { reviseStem } from '../src/cad-flange-revision.ts'
import type { LocalCadChannel } from '../src/cad-local-drawing.ts'

const jobId = '55b08e4f-8305-4ebc-a3af-e08945181154'
const requestId = '4985db6a-23bc-4b5d-8816-d14a27837f15'
const dims = { form: 'B', diameter: 2.5, seatDiameter: 6.3, outerDiameter: 8, depth: 7, tipDepth: 0.75 } as const
const centerHole = { ...dims, original: '2×B2.5/8 中心孔' }
const left = { id: 'left', diameter: 30, length: 50, centerHole }
const fit = { id: 'fit', diameter: 40, length: 90, designation: 'k6' }
const right = { id: 'right', diameter: 24, length: 40, centerHole }
const recipe = stemRecipe.parse({ units: 'mm', segments: [left, fit, right] })
const stem = { drawingId: jobId, recipe }
const read = async () => ({ stem })
const change = (segments: object[]) => resolvePart({ stem: { units: 'mm', segments, parentId: jobId } }, 's02', requestId, read)

it('端面深度包括两段锥面，钻尖另计，微米边界不允许穿透', async () => {
  const modify = (update: object) => change([{ ...left, centerHole: { ...dims, ...update } }, fit, right])
  await expect(modify({ depth: 3.781 })).rejects.toThrow('锥面')
  await expect(modify({ depth: 3.782 })).resolves.toHaveProperty('stem')
  await expect(modify({ depth: 49.25 })).rejects.toThrow('段长')
  await expect(modify({ depth: 49.249 })).resolves.toHaveProperty('stem')
  for (const invalid of [{ form: 'A' }, { diameter: 6.3 }, { seatDiameter: 8 }, { outerDiameter: 30 },
    { depth: 5.0001 }, { tipDepth: 0 }, { original: '另一个原注法' }]) {
    await expect(modify(invalid)).rejects.toThrow()
  }
})

it('首末段独立，同段可保留表面要求，禁止误套到中段或叠加方头', async () => {
  await expect(change([left, { ...fit, centerHole }, right])).rejects.toThrow('首段或末段')
  await expect(change([{ ...left, square: { side: 10, length: 12, angleDegrees: 0 } }, fit, right])).rejects.toThrow('复合加工')
  const updated = await change([{ ...left, roughness: { parameter: 'Ra', value: 0.8, unit: 'μm' } }, fit, right])
  expect(updated.stem?.recipe.segments[0]).toMatchObject({ centerHole, roughness: { value: 0.8 } })
})

it('桌面提交只修改选中端，继承原注法，清除另一端时不丢失父版', async () => {
  const channel = { draw: vi.fn<LocalCadChannel['draw']>(), attach: vi.fn<LocalCadChannel['attach']>() }
  const edit = { action: 'stem-revise', sessionId: 's02', jobId, requestId, index: 2, length: 40, diameter: 24 }
  const store = { read: async () => ({ stem, jobId, summary: '阀杆', dwgPath: 'stem.dwg' }) }
  await reviseStem({ ...edit, centerHole: { ...dims, depth: 8 } }, channel,
    [{ skillId: 'omnicad-drafting', name: '制图', description: '', enabled: true }], store)
  const input: unknown = JSON.parse(channel.draw.mock.calls[0]![0])
  const updated = await resolvePart(input, 's02', requestId, read)
  expect(updated.stem).toMatchObject({ drawingId: jobId, parentId: jobId, recipe: {
    segments: [left, fit, { ...right, centerHole: { ...centerHole, depth: 8 } }],
  } })
  const cleared = await change([{ ...left, centerHole: null }, fit, { id: 'right', diameter: 24, length: 41 }])
  expect(cleared.stem?.recipe.segments[0]?.centerHole).toBeUndefined()
  expect(cleared.stem?.recipe.segments[2]?.centerHole).toEqual(centerHole)
  expect(recipe.segments).toEqual([left, fit, right])
})
