import { expect, it, vi } from 'vitest'
import { countersinkDepth, flangeBatches, flangeGeometryIssue } from '../src/cad-flange.ts'
import { flangeRecipe } from '../src/cad-flange-manifest.ts'
import { reviseFlange } from '../src/cad-flange-revision.ts'
import { resolvePart, partManifest } from '../src/cad-part-version.ts'
import { parseLocalDrawing, type LocalCadChannel } from '../src/cad-local-drawing.ts'

const jobId = '55b08e4f-8305-4ebc-a3af-e08945181154'
const requestId = '4985db6a-23bc-4b5d-8816-d14a27837f15'
const sink = { diameter: 12.8, angleDegrees: 90, face: 'front' as const }
const original = '正面锥形沉孔 Ø12.8×90°'
const recipe = flangeRecipe.parse({
  units: 'mm', outerDiameter: 100, boreDiameter: 40, thickness: 12,
  pitchDiameter: 75, holeCount: 4, holeDiameter: 8, direction: 'counterclockwise', startAngleDegrees: 0,
  countersink: { ...sink, original },
})
const read = async () => ({ flange: { drawingId: jobId, recipe } })
const revise = (fields: object) => resolvePart({ flange: { parentId: jobId, holeCount: 4, ...fields } }, 's02', requestId, read)

it('rejects full-depth, face and hole interference before drawing, accounting for the machining side', () => {
  expect(countersinkDepth(sink, 8)).toBeCloseTo(2.4)
  const raisedFace = { diameter: 62.2, height: 2, face: 'front' as const }
  expect(flangeGeometryIssue({ ...recipe, raisedFace })).toContain('锥形沉孔')
  expect(flangeGeometryIssue({ ...recipe, raisedFace: { ...raisedFace, face: 'back' } })).toBeUndefined()
  expect(flangeGeometryIssue({ ...recipe, outerDiameter: 87.8 })).toContain('外缘')
  expect(flangeGeometryIssue({ ...recipe, holeCount: 20 })).toContain('相邻孔')
  expect(() => flangeBatches({ ...recipe, thickness: 2.4 }, 4)).toThrow('厚度')
  expect(() => flangeBatches({ ...recipe, thickness: undefined }, 4)).toThrow('厚度')
  for (const angleDegrees of [-1, 0, 180, 181, NaN, 5]) {
    expect(flangeRecipe.safeParse({ ...recipe, countersink: { ...sink, angleDegrees } }).success).toBe(false)
  }
})

it('updates the cone through the revision channel, deriving depth from the current through hole and preserving source', async () => {
  const channel = { draw: vi.fn<LocalCadChannel['draw']>(), attach: vi.fn() }
  const countersink = { diameter: 16, angleDegrees: 60, face: 'back' }
  await reviseFlange({ action: 'flange-revise', sessionId: 's02', jobId, requestId, holeCount: 4, holeDiameter: 10, countersink },
    channel, [{ skillId: 'omnicad-drafting', name: '制图', description: '', enabled: true }])
  const input: unknown = JSON.parse(channel.draw.mock.calls[0]![0])
  const part = await resolvePart(input, 's02', requestId, read)
  expect(part.flange).toMatchObject({ drawingId: jobId, parentId: jobId, recipe: { countersink: { ...countersink, original } } })
  const drawing = parseLocalDrawing(partManifest(part, ''))
  expect(drawing.layers?.COUNTERSINK?.linetype).toBe('DASHED')
  expect(drawing.entities.filter(entity => entity.layer === 'COUNTERSINK')).toHaveLength(4)
  expect(drawing.requirements?.find(row => row.id === 'countersink-angle')?.entities).toContain('section-back')
  expect(recipe.countersink).toEqual({ ...sink, original })
  await expect(revise({ countersink: { ...sink, original: '更改原文' } })).rejects.toThrow()
  await expect(revise({ countersink: sink })).rejects.toThrow('与原图相同')
})

it('requires explicit removal to switch from a conical to a cylindrical recess', async () => {
  const counterbore = { diameter: 16, depth: 4, face: 'front' }
  await expect(revise({ counterbore })).rejects.toThrow('只能选一种')
  const part = await revise({ countersink: null, counterbore })
  expect(part.flange?.recipe.countersink).toBeUndefined()
  expect(part.flange?.recipe.counterbore).toEqual(counterbore)
  expect((await revise({ holeCount: 6 })).flange?.recipe.countersink).toEqual(recipe.countersink)
  await expect(revise({ holeDiameter: 12.8 })).rejects.toThrow('大端直径')
})
