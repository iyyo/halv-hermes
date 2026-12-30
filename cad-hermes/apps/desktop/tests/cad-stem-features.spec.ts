/** Synthetic S02 and S04. Match revisions, physical edges and inspection targets across the delivery boundary. */
import { afterEach, expect, it, vi } from 'vitest'
import { stemInspection, stemManifest, stemRecipe, type StemRecipe } from '../src/cad-stem-manifest.ts'
import { reviseStem } from '../src/cad-flange-revision.ts'
import { createLocalCadChannel, parseLocalDrawing } from '../src/cad-local-drawing.ts'
import * as delivery from '../src/cad-local-delivery.ts'
import { resolvePart } from '../src/cad-part-version.ts'

const jobId = '6de31263-2a85-4d41-affc-2618259e944d'
const requestId = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
const revisionId = 'c8252fc0-8145-4977-966e-f4f599ccfc0e'
const square = { side: 14, length: 18, angleDegrees: 0, original: '□14' }
const slot = { face: 'front' as const, width: 8, totalLength: 36, depth: 4, offset: 20 }
const thread = {
  kind: 'internal' as const, diameter: 8, pitch: 1.25, hand: 'right' as const, grade: '6H',
  drillDiameter: 6.8, drillDepth: 16, tipDepth: 0, length: 12, original: 'M8×1.25-6H',
}
const external = {
  kind: 'external' as const, diameter: 24, rootDiameter: 21, pitch: 2, hand: 'left' as const, grade: '6g', length: 16,
}
const left = { length: 50, diameter: 30, square }
const middle = { id: 'guide', length: 90, diameter: 40, designation: 'k6', slot }
const right = { length: 40, diameter: 24 }
const original = { units: 'mm' as const, segments: [left, middle, right] }
const full = { ...original, segments: [left, middle, { ...right, thread }] }
const read = async () => ({ jobId, stem: { drawingId: jobId, recipe: full } })
const sessionId = 's04'

afterEach(() => { vi.restoreAllMocks() })

function draw(recipe: StemRecipe) {
  const parsed = stemRecipe.parse(recipe)
  const manifest = stemManifest(parsed, jobId)
  const drawing = parseLocalDrawing(JSON.stringify(manifest))
  const inspection = stemInspection(parsed, jobId)
  const ids = new Set(drawing.entities.map(item => item.id))
  expect(ids.size).toBe(drawing.entities.length)
  for (const target of inspection.characteristics) {
    const match = drawing.requirements?.find(item => item.id === target.requirementId)
    expect(match?.entities).toContain(target.dimensionId)
    expect(inspection.views.some(view => view.id === target.viewId)).toBe(true)
    expect(inspection.features.some(feature => feature.id === target.featureId)).toBe(true)
    expect(target.instanceIds.every(id => inspection.instances.some(item => item.id === id))).toBe(true)
    const entity = drawing.entities.find(item => item.id === target.dimensionId)
    if (entity?.type === 'radius_dimension') {
      expect(entity).toMatchObject({ reference: true, expected: target.nominal, targetId: target.featureId + '-right-arc-plan' })
      expect(target).toMatchObject({ parameter: 'radius', reference: true, positions: [], name: '槽端半径' })
      expect(match?.scope).toBe('reference')
    } else if (entity?.type === 'linear_dimension') expect(entity.expected).toBe(target.nominal)
    else {
      expect(entity?.type).toBe('text')
      if (entity?.type === 'text') expect(entity.text).toContain(String(target.nominal))
    }
  }
  return { inspection, drawing }
}

it('attaches the square, slot and tapped end to one longitudinal profile and preserves the S01 fit', () => {
  const { drawing, inspection } = draw(full)
  expect(inspection.views).toHaveLength(4)
  const profile = drawing.entities.find(item => item.id === 'stem-profile')
  if (profile?.type !== 'polyline') throw new Error('Missing stem outline')
  expect(profile.points.slice(0, 5)).toEqual([[0, 7], [18, 7], [18, 15], [50, 15], [50, 20]])
  expect(inspection.features.filter(item => item.type === 'shoulder')).toMatchObject([
    { x: 50, edgeIndices: [3, 11] }, { x: 140, edgeIndices: [5, 9] },
  ])
  expect(inspection.features.find(item => item.type === 'slot')).toMatchObject({ centerDistance: 28 })
  expect(inspection.characteristics.find(item => item.parameter === 'radius')).toMatchObject({
    nominal: 4, source: { path: 'stem.segments[1].slot.width' }, dimensionId: 'stem-detail-2-slot-radius-dimension',
  })
  expect(inspection.features.find(item => item.type === 'thread')).toMatchObject({ end: 'right', gaugeResult: null })
  expect(inspection.characteristics.find(item => item.parameter === 'side')?.source.original).toBe('□14')
  expect(inspection.characteristics.find(item => item.parameter === 'side')?.positions)
    .toMatchObject([{ angleDegrees: 0 }, { angleDegrees: 90 }])
  expect(inspection.characteristics.find(item => item.parameter === 'pitch')?.nominal).toBe(1.25)
  expect(inspection.characteristics.find(item => item.parameter === 'drillDepth')?.nominal).toBe(16)
  expect(inspection.characteristics.find(item => item.designation === 'k6')).toMatchObject({
    lowerLimit: 40.002, upperLimit: 40.018,
  })
  expect(drawing.entities.find(item => item.id === 'total-length')).toMatchObject({ expected: 180, start: [0, -7] })
  expect(drawing.entities.filter(item => item.type === 'arc').length).toBeGreaterThanOrEqual(2)
  expect(drawing.entities.some(item => item.layer === 'HIDDEN')).toBe(true)
  expect(drawing.entities.some(item => item.type === 'hatch')).toBe(true)
})

it('keeps right and left hand, tap and drill depths, and external minor diameter distinct', () => {
  const internal = { ...thread, tipDepth: 1.8 }
  const { drawing, inspection } = draw({
    ...original, segments: [{ length: 50, diameter: 30, thread: internal }, middle, { ...right, thread: external }],
  })
  expect(inspection.characteristics.find(item => item.parameter === 'tipDepth')?.nominal).toBe(1.8)
  expect(inspection.characteristics.find(item => item.parameter === 'rootDiameter')?.nominal).toBe(21)
  const labels = drawing.entities.filter(item => item.type === 'text').map(item => item.text)
  expect(labels).toContain('M8×1.25-6H 右旋')
  expect(labels).toContain('M24×2-6g 左旋')
  expect(inspection.features.filter(item => item.type === 'thread')).toMatchObject([
    { end: 'left', specification: internal }, { end: 'right', specification: external },
  ])
})

it('separates inspection targets when an end changes between internal and external threads', () => {
  const pitch = (recipe: StemRecipe) => draw(recipe).inspection.characteristics.find(item => item.parameter === 'pitch')
  const outer = pitch({ ...original, segments: [left, middle, { ...right, thread: external }] })
  const inner = pitch(full)
  expect(inner?.featureId).toContain('thread-internal')
  expect(outer?.featureId).toContain('thread-external')
  expect(outer?.positions).not.toEqual(inner?.positions)
  expect(outer?.requirementId).not.toEqual(inner?.requirementId)
})

it('checks the entire cut envelope, units, grade case, terminal position and mutually exclusive features', () => {
  for (const invalid of [
    { thread: { ...thread, grade: '6g' } }, { thread: { ...thread, hand: undefined } },
    { thread: { ...thread, length: 16 } }, { thread: { ...thread, drillDepth: 39.9, tipDepth: 0.1 } },
    { thread: { ...thread, drillDiameter: 8 } }, { thread: { ...thread, diameter: 24 } },
    { thread: { ...thread, pitch: 1.0001 } }, { thread: { ...thread, tipDepth: undefined } },
    { thread: { ...external, diameter: 22 } }, { thread: { ...external, grade: '6H' } },
    { thread: { ...external, rootDiameter: 24 } }, { thread: { ...external, length: 40 } },
    { square: { ...square, angleDegrees: 90 } }, { square: { ...square, side: 17 } },
    { square: { ...square, length: 40 } }, { square, thread }, { square: null },
    { slot: { ...slot, totalLength: 8 } }, { slot: { ...slot, width: 20, offset: 1, depth: 1 } },
    { slot: { ...slot, offset: 4 } }, { slot: { ...slot, face: undefined } },
    { slot: { ...slot, depth: 12, offset: 1 } }, { slot: { ...slot, offset: 0 } },
  ]) expect(stemRecipe.safeParse({ ...original, segments: [left, middle, { ...right, ...invalid }] }).success).toBe(false)
  for (const feature of [{ thread }, { square }]) {
    expect(stemRecipe.safeParse({ ...original, segments: [left, { length: 90, diameter: 40, ...feature }, right] }).success).toBe(false)
  }
})

it('validates inherited cuts on dimensional edits, allows explicit removal, and rejects foreign parents', async () => {
  const revised = (last: object) => ({ stem: { units: 'mm', parentId: jobId, segments: [left, middle, { ...right, ...last }] } })
  const change = (last: object) => resolvePart(revised(last), sessionId, requestId, read)
  await expect(change({ length: 15 })).rejects.toThrow('钻尖')
  await expect(change({})).rejects.toThrow('相同')
  const removed = await change({ thread: null })
  expect(removed.stem?.recipe).toEqual(original)
  expect(draw(removed.stem!.recipe).inspection.views).toHaveLength(3)
  await expect(resolvePart(revised({ length: 41 }), sessionId, requestId, async () => ({ ...await read(), jobId: revisionId })))
    .rejects.toThrow('原阀杆')
  await expect(resolvePart(revised({ length: 41 }), sessionId, jobId.toUpperCase(), read)).rejects.toThrow('独立')
})

it('adds the S04 M8 end in a new version, then resizes the fitted segment while retaining feature identities', async () => {
  const publish = vi.spyOn(delivery, 'deliverLocalDrawing').mockImplementation(async () => ({ dwgPath: 'test.dwg' }))
  const records = new Map<string, delivery.LocalDrawingFiles>()
  const lookup = async (s: string, id?: string) => {
    if (!id || s !== sessionId) return
    const result = records.get(id)
    return result ? { ...result, jobId: id, summary: 'test' } : undefined
  }
  const channel = createLocalCadChannel('test', 'test.py', vi.fn(), (_, id, result) => { records.set(id, result) },
    undefined, undefined, undefined, undefined, undefined, undefined, lookup)
  const skills = [{ skillId: 'omnicad-drafting', name: '制图', description: '', enabled: true }]
  const edit = { action: 'stem-revise', jobId, requestId, sessionId, index: 2, ...right, thread }
  await channel.draw(JSON.stringify({ stem: original }), sessionId, jobId)
  await reviseStem(edit, channel, skills, { read: lookup })
  await reviseStem(edit, channel, skills, { read: lookup })
  expect(publish).toHaveBeenCalledTimes(2)
  const resize = { action: 'stem-revise', jobId: requestId, requestId: revisionId, sessionId, index: 1, length: 100, diameter: 42 }
  await reviseStem(resize, channel, skills, { read: lookup })
  const last = records.get(revisionId)?.stem
  expect(last).toMatchObject({ parentId: requestId, drawingId: jobId })
  expect(last?.recipe.segments[2]?.thread).toEqual(thread)
  const before = draw(full).inspection
  const after = draw(last!.recipe).inspection
  expect(after.features.filter(item => item.type === 'shoulder')).toMatchObject([{ x: 50 }, { x: 150 }])
  expect(after.characteristics.find(item => item.reference)?.nominal).toBe(190)
  expect(after.characteristics.map(item => item.positions)).toEqual(before.characteristics.map(item => item.positions))
  expect(after.characteristics.find(item => item.designation === 'k6')).toMatchObject({ lowerLimit: 42.002, upperLimit: 42.018 })
  expect(records.get(jobId)?.stem?.recipe).toEqual(original)
})
