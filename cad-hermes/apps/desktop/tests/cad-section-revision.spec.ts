/** The selected parent, exported section and inspection positions must agree on each edit. */
import { expect, it, vi } from 'vitest'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { reviseFlange } from '../src/cad-flange-revision.ts'
import { partManifest, resolvePart } from '../src/cad-part-version.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'

const jobId = '6de31263-2a85-4d41-affc-2618259e944d'
const requestId = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
const counterbore = { diameter: 30, depth: 6, face: 'front' as const }
const recipe = {
  units: 'mm' as const, outerDiameter: 200, boreDiameter: 100, pitchDiameter: 150, holeDiameter: 18,
  holeCount: 4, startAngleDegrees: 0, direction: 'counterclockwise' as const, thickness: 24, counterbore,
}
const flange = { drawingId: jobId, recipe }
const read = async () => ({ jobId, flange })
const input = { parentId: jobId, holeCount: 4 }

it('updates each measurement once, retaining its physical position and matching A-A boundary', async () => {
  const first = flangeInspection(jobId, flange, parseLocalDrawing(partManifest({ flange }, '')))
  const changes = { holeCount: 4, holeDiameter: 20, counterbore: { ...counterbore, depth: 9 } }
  const channel = { draw: vi.fn(), attach: vi.fn() }
  await reviseFlange({ action: 'flange-revise', jobId, requestId, sessionId: 'v01', ...changes }, channel,
    [{ skillId: 'omnicad-drafting', name: '制图', description: '', enabled: true }])
  const proposed = { flange: { ...input, ...changes } }
  expect(channel.draw).toHaveBeenCalledExactlyOnceWith(JSON.stringify(proposed), 'v01', requestId)
  const part = await resolvePart(proposed, 'v01', requestId, read)
  const drawing = parseLocalDrawing(partManifest(part, ''))
  const second = flangeInspection(requestId, part.flange!, drawing)
  expect(second.views.map(item => item.id)).toEqual(['end-view', 'section-aa'])
  expect(second.instances).toHaveLength(10)
  expect(second.characteristics.map(item => item.nominal)).toEqual([200, 100, 20, 150, 24, 30, 9])
  expect(second.characteristics.map(item => item.positions)).toEqual(first.characteristics.map(item => item.positions))
  expect(second.characteristics.map(item => item.positions.length)).toEqual([1, 1, 4, 1, 1, 4, 4])
  expect(second.instances.find(item => item.id === 'counterbore-hole-0-of-1')?.sectionEntityIds).toHaveLength(4)
  expect(second.instances.find(item => item.id === 'hole-1-of-4')?.sectionEntityIds).toBeUndefined()
  const hatch = drawing.entities.find(item => item.type === 'hatch')!
  hatch.points[0]![0] += 0.2
  expect(() => flangeInspection(requestId, part.flange!, drawing)).toThrow('填充边界')
})

it('inherits omitted recesses and only removes them explicitly', async () => {
  const resize = await resolvePart({ flange: { ...input, thickness: 26 } }, 'v01', requestId, read)
  expect(resize.flange?.recipe.counterbore).toEqual(counterbore)
  const remove = await resolvePart({ flange: { ...input, counterbore: null } }, 'v01', requestId, read)
  const result = flangeInspection(requestId, remove.flange!, parseLocalDrawing(partManifest(remove, '')))
  expect(result.characteristics.map(item => item.nominal)).toEqual([200, 100, 18, 150, 24])
  expect(result.instances).toHaveLength(6)
  expect(recipe.counterbore.depth).toBe(6)
  const revise = (change: object) => resolvePart({ flange: { ...input, ...change } }, 'v01', requestId, read)
  await expect(revise({ counterbore: { ...counterbore } })).rejects.toThrow('与原图相同')
  await expect(revise({ thickness: 6 })).rejects.toThrow('沉孔深度')
  await expect(revise({ holeDiameter: 30 })).rejects.toThrow('沉孔直径')
  await expect(revise({ pitchDiameter: 130 })).rejects.toThrow('内孔')
  await expect(revise({ counterbore: { depth: 9, diameter: 30 } })).rejects.toThrow()
})

it('ignores section material when inferring paper and checks every fill against an explicit border', () => {
  const points = [[0, 0], [200, 0], [200, 110], [0, 110]]
  const section = { type: 'polyline', layer: 'SECTION', points, closed: true }
  const hatch = { type: 'hatch', layer: 'HATCH', points }
  const manifest = { version: 1, units: 'mm', entities: [section, hatch, { type: 'circle', center: [0, 300], radius: 50 }] }
  expect(parseLocalDrawing(JSON.stringify(manifest)).sheet).toBeUndefined()
  expect(() => parseLocalDrawing(JSON.stringify({ ...manifest, sheet: { bounds: [0, 0, 199, 110] }, entities: [hatch] })))
    .toThrow('超出图框')
  for (const invalid of [
    [points[0], points[2], points[1], points[3]], [points[0], points[1], [50, 0], points[3]], [...points, points[0]],
  ]) {
    expect(() => parseLocalDrawing(JSON.stringify({ ...manifest, entities: [{ ...hatch, points: invalid }] })))
      .toThrow('剖面填充边界')
  }
})
