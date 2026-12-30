import { expect, it } from 'vitest'
import { flangeManifest, type FlangeVersion } from '../src/cad-flange-manifest.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'

const first: FlangeVersion = {
  drawingId: '6de31263-2a85-4d41-affc-2618259e944d',
  recipe: { units: 'mm', outerDiameter: 200, boreDiameter: 100, pitchDiameter: 150,
    holeDiameter: 18, holeCount: 4, startAngleDegrees: 0, direction: 'counterclockwise' },
}

it('retains physical hole identities across revisions and maps the four dimensions', () => {
  const original = flangeManifest(first)
  const revised = flangeManifest({ ...first, parentId: first.drawingId, recipe: { ...first.recipe, holeCount: 8 } })
  const drawing = parseLocalDrawing(JSON.stringify(revised))
  const holes = drawing.entities.filter(item => item.layer === 'HOLES')
  expect(holes).toHaveLength(8)
  expect(holes.filter((_, i) => i % 2 === 0)).toEqual(original.entities.filter(item => item.layer === 'HOLES'))
  expect(drawing.requirements?.map(item => item.entities.length)).toEqual([2, 2, 9, 10])
  expect(drawing.requirements?.find(item => item.id === 'pitch')?.entities)
    .toEqual([...holes.map(item => item.id), 'pitch-circle', 'pitch-dimension'])
  expect(drawing.entities.filter(item => item.type === 'linear_dimension').map(item => item.expected)).toEqual([200, 100, 150, 18])
})

it('rejects interference before any file is written', () => {
  const draw = (holeCount: number, pitchDiameter: number) => flangeManifest({
    ...first, recipe: { ...first.recipe, holeCount, pitchDiameter },
  })
  expect(() => draw(50, 150)).toThrow('相邻孔')
  expect(() => draw(8, 190)).toThrow('外缘')
  expect(() => draw(8, 115)).toThrow('内孔')
})

it('keeps the same measuring positions for retained holes and separates group measurements', () => {
  const inspect = (id: string, version: FlangeVersion) =>
    flangeInspection(id, version, parseLocalDrawing(JSON.stringify(flangeManifest(version))))
  const before = inspect(first.drawingId, first)
  const after = inspect('58e8edd4-fd3a-4fa0-9138-05c2dab7104f', {
    ...first, parentId: first.drawingId, recipe: { ...first.recipe, holeCount: 8 },
  })
  expect(after.parentId).toBe(before.versionId)
  expect(after.characteristics.map(item => item.positions.length)).toEqual([1, 1, 8, 1])
  expect(after.characteristics[2]!.positions.filter((_, index) => index % 2 === 0))
    .toEqual(before.characteristics[2]!.positions)
  expect(after.characteristics[3]!.instanceIds).toHaveLength(8)
  expect(after.characteristics.every(item => item.lowerLimit === null && item.upperLimit === null)).toBe(true)
})
