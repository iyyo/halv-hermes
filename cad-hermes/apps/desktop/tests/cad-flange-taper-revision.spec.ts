import { expect, it, vi } from 'vitest'
import { flangeBatches, flangeGeometryIssue, taperPinDiameters } from '../src/cad-flange.ts'
import { flangeRecipe } from '../src/cad-flange-manifest.ts'
import { reviseFlange } from '../src/cad-flange-revision.ts'
import { resolvePart, partManifest } from '../src/cad-part-version.ts'
import { parseLocalDrawing, type LocalCadChannel } from '../src/cad-local-drawing.ts'

const jobId = '55b08e4f-8305-4ebc-a3af-e08945181154'
const requestId = '4985db6a-23bc-4b5d-8816-d14a27837f15'
const original = '正面大端，小端基准，锥度1:50，规格按图'
const taperPin = { face: 'front', datum: 'small', ratio: 50, specification: '按图', original } as const
const recipe = flangeRecipe.parse({
  units: 'mm', outerDiameter: 100, boreDiameter: 40, thickness: 16, taperPin,
  pitchDiameter: 75, holeCount: 2, holeDiameter: 3, direction: 'counterclockwise', startAngleDegrees: 0,
})
const read = async () => ({ flange: { drawingId: jobId, recipe } })
const revise = (fields: object) => resolvePart({ flange: { parentId: jobId, holeCount: 2, ...fields } }, 's02', requestId, read)

it('按大端校核边距，凸台按所在端校核，切换基准不混淆端面', () => {
  const raisedFace = { diameter: 71.8, height: 1, face: 'front' as const }
  expect(taperPinDiameters(recipe).large).toBeCloseTo(3.32)
  expect(flangeGeometryIssue({ ...recipe, raisedFace })).toContain('锥销孔')
  expect(flangeGeometryIssue({ ...recipe, raisedFace: { ...raisedFace, face: 'back' } })).toBeUndefined()
  expect(() => flangeBatches({ ...recipe, outerDiameter: 78.32 }, 2)).toThrow('hole_outside_flange')
  expect(() => flangeBatches({ ...recipe, boreDiameter: 71.68 }, 2)).toThrow('hole_outside_flange')
  expect(taperPinDiameters({ ...recipe, taperPin: { ...taperPin, datum: 'large' } }).small).toBeCloseTo(2.68)
})

it('禁止缺参、孔型混用及小端退化', async () => {
  for (const invalid of [{ ratio: 0 }, { ratio: Infinity }, { specification: '' }, { specification: 'A\nB' },
    { datum: 'large', ratio: 5 }, { face: undefined }, { datum: undefined }]) {
    expect(flangeRecipe.safeParse({ ...recipe, taperPin: { ...taperPin, ...invalid } }).success).toBe(false)
  }
  expect(flangeGeometryIssue({ ...recipe, thickness: undefined })).toContain('净厚')
  await expect(revise({ blindHole: { face: 'front', depth: 3, tipDepth: 0 } })).rejects.toThrow('锥销孔')
  await expect(revise({ counterbore: { face: 'front', diameter: 5, depth: 2 } })).rejects.toThrow('锥销孔')
  await expect(revise({ taperPin: { ...taperPin, original: '被替换' } })).rejects.toThrow('原注法')
})

it('换面改基准后原文可追溯，大小端圆、标注与斜壁均随版本更新', async () => {
  const channel = { draw: vi.fn<LocalCadChannel['draw']>(), attach: vi.fn<LocalCadChannel['attach']>() }
  const changed = { face: 'back', datum: 'large', ratio: 20, specification: '按图' }
  await reviseFlange({ action: 'flange-revise', sessionId: 's02', jobId, requestId, holeCount: 2, taperPin: changed },
    channel, [{ skillId: 'omnicad-drafting', name: '制图', description: '', enabled: true }])
  const input: unknown = JSON.parse(channel.draw.mock.calls[0]![0])
  const part = await resolvePart(input, 's02', requestId, read)
  expect(part.flange?.recipe.taperPin).toEqual({ ...changed, original })
  const drawing = parseLocalDrawing(partManifest(part, ''))
  expect(drawing.layers?.TAPER_PIN?.linetype).toBe('DASHED')
  for (const id of ['hole-0-of-1', 'hole-1-of-2']) {
    expect(drawing.entities.find(item => item.id === id)).toMatchObject({ radius: 1.1 })
    expect(drawing.entities.find(item => item.id === 'taper-pin-' + id)).toMatchObject({ radius: 1.5 })
  }
  expect(drawing.entities.find(item => item.id === 'hole-dimension')).toMatchObject({ expected: 3 })
  expect(drawing.entities.find(item => item.id === 'taper-other-dimension')).toMatchObject({ expected: 2.2 })
  expect(drawing.entities.find(item => item.id === 'taper-pin-note')).toMatchObject({ text: '2×锥销孔 背面大端 大端基准 Ø3 锥度1:20 规格按图' })
  expect(drawing.requirements?.find(item => item.id === 'taper-other')?.entities)
    .toEqual(expect.arrayContaining(['taper-pin-hole-1-of-2', 'section-front', 'section-back', 'taper-other-dimension']))
  expect(recipe.taperPin).toEqual(taperPin)
})

it('变更净厚继承锥度，取消后清除大端圆、附注和尺寸', async () => {
  const changed = await revise({ thickness: 20 })
  expect(changed.flange?.recipe.taperPin).toEqual(taperPin)
  const drawing = parseLocalDrawing(partManifest(await revise({ taperPin: null }), ''))
  expect(drawing.entities.some(item => item.id?.startsWith('taper-'))).toBe(false)
  expect(drawing.layers?.TAPER_PIN).toBeUndefined()
})
