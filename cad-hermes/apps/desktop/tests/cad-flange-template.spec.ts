/** Cross-check template selection, RF clearance and version replay at the desktop boundary. */
import { afterEach, expect, it, vi } from 'vitest'
import { flangeBatches, flangeGeometryIssue, type FlangeRecipe } from '../src/cad-flange.ts'
import { flangeManifest, flangeRecipe } from '../src/cad-flange-manifest.ts'
import { reviseFlange } from '../src/cad-flange-revision.ts'
import * as delivery from '../src/cad-local-delivery.ts'
import { createLocalCadChannel, parseLocalDrawing } from '../src/cad-local-drawing.ts'

const drawingId = '6de31263-2a85-4d41-affc-2618259e944d'
const revisionId = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
const nextId = 'c8252fc0-8145-4977-966e-f4f599ccfc0e'
const legacy: FlangeRecipe = {
  units: 'mm', outerDiameter: 200, boreDiameter: 80, pitchDiameter: 150, holeDiameter: 18,
  holeCount: 4, startAngleDegrees: 0, direction: 'counterclockwise',
}
const raisedFace = { diameter: 100, height: 2, face: 'front' as const }
const counterbore = { diameter: 30, depth: 6, face: 'front' as const }
const blind: FlangeRecipe = { ...legacy, kind: 'blind', boreDiameter: 0 }
const bored: FlangeRecipe = { ...legacy, kind: 'bored', thickness: 24, counterbore, raisedFace }

afterEach(() => { vi.restoreAllMocks() })

it('requires explicit solid centres and keeps the old bored end view byte-for-byte', () => {
  expect(JSON.stringify(flangeRecipe.parse(legacy))).toBe(JSON.stringify(legacy))
  const original = flangeManifest({ drawingId, recipe: legacy })
  expect(original.title).toBe('法兰端视图-4孔')
  expect(flangeManifest({ drawingId, recipe: { ...legacy, kind: 'bored' } })).toEqual(original)
  const plain = flangeManifest({ drawingId, recipe: blind })
  expect(plain.title).toBe('盲法兰端视图-4孔')
  expect(plain.entities.filter(item => item.layer === 'OUTLINE').map(item => item.id)).toEqual(['outer'])
  expect(plain.requirements.map(item => item.id)).toEqual(['outer', 'hole', 'pitch'])
  expect(plain.entities.every(item => item.type !== 'circle' || item.radius > 0)).toBe(true)
  expect(plain.entities.some(item => item.id === 'bore-dimension')).toBe(false)
  for (const invalid of [{ ...legacy, boreDiameter: 0 }, { ...bored, boreDiameter: 0 }, { ...blind, boreDiameter: 80 }]) {
    expect(flangeRecipe.safeParse(invalid).success).toBe(false)
    expect(() => flangeBatches(invalid, 4)).toThrow('invalid_dimensions')
    expect(() => flangeManifest({ drawingId, recipe: invalid })).toThrow('内孔')
  }
  expect(() => flangeBatches(blind, 3)).toThrow('invalid_hole_count')
})

it('validates the actual machining side and includes the counterbore at the centre and rim', () => {
  const tangent = { ...raisedFace, diameter: 120 }
  const back = { ...tangent, face: 'back' as const }
  expect(flangeGeometryIssue({ ...bored, raisedFace: back })).toBeUndefined()
  for (const [recipe, match] of [
    [{ ...bored, raisedFace: tangent }, /凸台.*沉孔/u],
    [{ ...bored, raisedFace: { ...back, diameter: 132 } }, /凸台.*通孔/u],
    [{ ...bored, raisedFace: { ...back, diameter: 80 } }, /内孔/u],
    [{ ...bored, pitchDiameter: 170 }, /外缘/u],
    [{ ...bored, pitchDiameter: 110 }, /内孔/u],
    [{ ...bored, holeCount: 16 }, /相邻孔/u],
    [{ ...blind, holeCount: 1, pitchDiameter: 18 }, /中心/u],
    [{ ...blind, holeCount: 1, pitchDiameter: 25, thickness: 24, counterbore }, /中心/u],
  ] as const) {
    expect(flangeGeometryIssue(recipe)).toMatch(match)
    expect(flangeRecipe.safeParse(recipe).success).toBe(false)
    expect(() => flangeBatches(recipe, 100)).toThrow()
  }
  for (const invalid of [{ ...blind, raisedFace }, { ...bored, raisedFace: { diameter: 100, height: 2 } },
    { ...bored, raisedFace: { ...raisedFace, height: 0 } }, { ...bored, raisedFace: { ...raisedFace, face: 'left' } }]) {
    expect(flangeRecipe.safeParse(invalid).success).toBe(false)
  }
})

it('binds both raised face dimensions to the actual outline, cut material and working face', () => {
  for (const face of ['front', 'back'] as const) {
    const recipe = { ...blind, thickness: 9.652, outerDiameter: 88.9, pitchDiameter: 60.452, holeDiameter: 15.748,
      raisedFace: { face, diameter: 35.052, height: 1.6002 } }
    const manifest = flangeManifest({ drawingId, recipe })
    expect(manifest.layers.RAISED_FACE).toEqual(face === 'front'
      ? { color: 7, weight: 50, linetype: 'CONTINUOUS' } : { color: 7, weight: 25, linetype: 'DASHED' })
    const drawing = parseLocalDrawing(JSON.stringify(manifest))
    expect(drawing.entities.filter(item => item.type === 'linear_dimension').map(item => item.expected).sort((a, b) => a! - b!))
      .toEqual([1.6002, 9.652, 15.748, 35.052, 60.452, 88.9])
    expect(drawing.requirements?.some(item => item.id === 'bore')).toBe(false)
    expect(drawing.requirements?.find(item => item.id === 'thickness')?.statement).toContain('净厚')
    for (const id of ['raised-face-diameter', 'raised-face-height']) {
      expect(drawing.requirements?.find(item => item.id === id)?.entities)
        .toEqual(expect.arrayContaining(['raised-face', 'section-center', 'hatch-center', 'section-' + face, id + '-dimension']))
    }
  }
})

it('replays a prior version, inherits the face and drops it only when explicitly cleared', async () => {
  const publish = vi.spyOn(delivery, 'deliverLocalDrawing').mockImplementation(async () => ({ dwgPath: 'template.dwg' }))
  const records = new Map<string, delivery.LocalDrawingFiles>()
  const channel = () => createLocalCadChannel('test', 'test.py', vi.fn(),
    (_session, id, files) => { records.set(id, files) },
    undefined, undefined, undefined, undefined, undefined, undefined, async (_, id) => records.get(id))
  const skills = [{ skillId: 'omnicad-drafting', name: '制图', description: '', enabled: true }]
  const edit = { action: 'flange-revise', sessionId: 'b106', jobId: drawingId, requestId: revisionId, holeCount: 4 }
  const first = JSON.stringify({ flange: bored })
  await channel().draw(first, edit.sessionId, drawingId)
  await channel().draw(first, edit.sessionId, drawingId)
  await reviseFlange({ ...edit, thickness: 25 }, channel(), skills)
  await reviseFlange({ ...edit, thickness: 25, raisedFace }, channel(), skills)
  await expect(reviseFlange({ ...edit, raisedFace: { ...raisedFace, height: 3 } }, channel(), skills)).rejects.toThrow('其他图纸')
  expect(records.get(revisionId)?.flange?.recipe.raisedFace).toEqual(raisedFace)
  const remove = { ...edit, jobId: revisionId, requestId: nextId, raisedFace: null }
  await reviseFlange(remove, channel(), skills)
  expect(records.get(nextId)?.flange?.parentId).toBe(revisionId)
  expect(records.get(nextId)?.flange?.recipe.raisedFace).toBeUndefined()
  expect(records.get(nextId)?.flange?.recipe.counterbore).toEqual(counterbore)
  expect(records.get(drawingId)?.flange?.recipe).toEqual(bored)
  expect(publish).toHaveBeenCalledTimes(3)
})
