import { expect, it, vi } from 'vitest'
import { flangeBatches, flangeGeometryIssue } from '../src/cad-flange.ts'
import { flangeRecipe } from '../src/cad-flange-manifest.ts'
import { reviseFlange } from '../src/cad-flange-revision.ts'
import { resolvePart, partManifest } from '../src/cad-part-version.ts'
import { parseLocalDrawing, type LocalCadChannel } from '../src/cad-local-drawing.ts'

const jobId = '55b08e4f-8305-4ebc-a3af-e08945181154'
const requestId = '4985db6a-23bc-4b5d-8816-d14a27837f15'
const original = '正面盲孔圆柱深8，钻尖深2'
const blindHole = { face: 'front', depth: 8, tipDepth: 2, original } as const
const recipe = flangeRecipe.parse({
  units: 'mm', outerDiameter: 100, boreDiameter: 40, thickness: 16, blindHole,
  pitchDiameter: 75, holeCount: 4, holeDiameter: 8, direction: 'counterclockwise', startAngleDegrees: 0,
})
const read = async () => ({ flange: { drawingId: jobId, recipe } })
const revise = (fields: object) => resolvePart({ flange: { parentId: jobId, holeCount: 4, ...fields } }, 's02', requestId, read)

it('圆柱深加钻尖深严格小于基体净厚，不能用凸台厚度补足余量', () => {
  const base = { ...recipe, raisedFace: { diameter: 50, height: 4, face: 'back' as const } }
  const hole = { ...blindHole, depth: 9.8, tipDepth: 0.2 }
  expect(() => flangeBatches({ ...base, blindHole: hole, thickness: 10 }, 4)).toThrow('基体净厚')
  expect(flangeGeometryIssue({ ...base, blindHole: hole, thickness: 10.001 })).toBeUndefined()
  expect(flangeGeometryIssue({ ...base, thickness: undefined })).toContain('净厚')
  for (const change of [{ depth: 0 }, { depth: 8.0001 }, { tipDepth: undefined }, { tipDepth: -1 }, { face: undefined }]) {
    expect(flangeRecipe.safeParse({ ...recipe, blindHole: { ...blindHole, ...change } }).success).toBe(false)
  }
})

it('盲孔只与加工面同侧凸台相交，盲法兰仍可保留该组盲孔', () => {
  const raisedFace = { diameter: 68, height: 1, face: 'front' as const }
  expect(flangeGeometryIssue({ ...recipe, raisedFace })).toContain('盲孔')
  expect(flangeGeometryIssue({ ...recipe, raisedFace: { ...raisedFace, face: 'back' } })).toBeUndefined()
  expect(flangeGeometryIssue({ ...recipe, raisedFace: { ...raisedFace, face: 'back', diameter: 100 } })).toContain('外径')
  expect(flangeGeometryIssue({ ...recipe, boreDiameter: 0, kind: 'blind' })).toBeUndefined()
  expect(flangeGeometryIssue({ ...recipe, pitchDiameter: 48 })).toContain('内孔')
  expect(flangeGeometryIssue({ ...recipe, pitchDiameter: 92 })).toContain('外缘')
  expect(flangeGeometryIssue({ ...recipe, holeCount: 30 })).toContain('相邻孔')
})

it('从桌面改为背面平底盲孔，沿用原注法及图号，剖面只关联平底深度', async () => {
  const channel = { draw: vi.fn<LocalCadChannel['draw']>(), attach: vi.fn() }
  const flat = { face: 'back', depth: 7.125, tipDepth: 0 }
  await reviseFlange({ action: 'flange-revise', sessionId: 's02', jobId, requestId, holeCount: 5, blindHole: flat },
    channel, [{ skillId: 'omnicad-drafting', name: '制图', description: '', enabled: true }])
  const input: unknown = JSON.parse(channel.draw.mock.calls[0]![0])
  const part = await resolvePart(input, 's02', requestId, read)
  expect(part.flange).toMatchObject({ drawingId: jobId, parentId: jobId, recipe: { blindHole: { ...flat, original } } })
  const drawing = parseLocalDrawing(partManifest(part, ''))
  expect(drawing.layers?.HOLES?.linetype).toBe('DASHED')
  expect(drawing.entities.filter(item => item.layer === 'HOLES')).toHaveLength(5)
  const depth = drawing.requirements?.find(row => row.id === 'blind-depth')
  expect(depth?.entities).toEqual(expect.arrayContaining(['section-back', 'blind-hole-note', 'blind-depth-dimension']))
  expect(drawing.entities.some(item => item.id === 'blind-tip-depth-dimension')).toBe(false)
  expect(recipe.blindHole).toEqual(blindHole)
  await expect(revise({ blindHole: { ...flat, original: '改写原文' } })).rejects.toThrow('原注法')
  await expect(revise({ blindHole: { face: 'front', depth: 8, tipDepth: 2 } })).rejects.toThrow('与原图相同')
})

it('只改孔数继承盲孔，显式取消后才允许回到通孔或切换沉孔', async () => {
  expect((await revise({ holeCount: 6 })).flange?.recipe.blindHole).toEqual(blindHole)
  await expect(revise({ thickness: 10 })).rejects.toThrow('净厚')
  await expect(revise({ counterbore: { face: 'front', diameter: 12, depth: 4 } })).rejects.toThrow('盲孔')
  const through = await revise({ blindHole: null })
  const drawing = parseLocalDrawing(partManifest(through, ''))
  expect(drawing.entities.some(entity => entity.id?.startsWith('blind-'))).toBe(false)
  expect(drawing.layers?.HOLES?.linetype).not.toBe('DASHED')
  const countersink = { face: 'back', diameter: 12.8, angleDegrees: 90 }
  await expect(revise({ countersink })).rejects.toThrow('盲孔')
  expect((await revise({ blindHole: null, countersink })).flange?.recipe.countersink).toEqual(countersink)
})
