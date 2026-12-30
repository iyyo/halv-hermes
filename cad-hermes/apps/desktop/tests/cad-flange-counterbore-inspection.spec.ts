import { expect, it } from 'vitest'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, type FlangeVersion } from '../src/cad-flange-manifest.ts'
import { validatedInspectionDrawing } from '../src/cad-inspection-read.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'

const drawingId = 'cc8aa986-7de9-4ad6-8755-410f109a6359'
const versionId = '8ed3666a-4301-4340-9221-0b628bc857e5'
const recipe = {
  units: 'mm', outerDiameter: 200, boreDiameter: 100, thickness: 24,
  pitchDiameter: 150, holeCount: 4, holeDiameter: 20, startAngleDegrees: 0, direction: 'counterclockwise',
  counterbore: { diameter: 30, depth: 9, face: 'front' },
} as const
const revised = { drawingId, parentId: drawingId, recipe }

function drawing(version: FlangeVersion, patterns = true) {
  return parseLocalDrawing(JSON.stringify(flangeManifest(version, patterns)))
}

function verify(input: ReturnType<typeof drawing>) {
  return flangeInspection(versionId, revised, parseLocalDrawing(JSON.stringify(input)))
}

it.each(['hole-dimension', 'counterbore-depth-dimension', 'counterbore-diameter-dimension',
  'cut-axis', 'cut-right-mark', 'section-axis', 'section-axis-hole-0-of-1', 'section-axis-hole-1-of-2'])(
  'rejects displaced %s even at the correct projected length', (id) => {
    const input = drawing(revised)
    const item = input.entities.find(row => row.id === id)
    if (item?.type !== 'line' && item?.type !== 'linear_dimension') throw new Error(id)
    const index = id.startsWith('cut-') ? 1 : 0
    item.start[index] += 3
    item.end[index] += 3
    expect(() => verify(input)).toThrow(id)
  },
)

it('rejects a moved dimension line with both extension origins preserved', () => {
  const input = drawing(revised)
  const depth = input.entities.find(row => row.id === 'counterbore-depth-dimension')
  if (depth?.type !== 'linear_dimension') throw new Error('missing depth')
  depth.base[0] += 5
  expect(() => verify(input)).toThrow('counterbore-depth-dimension')
})

it.each(['section-front', 'section-back'])('rejects reversed machining labels in %s', (id) => {
  const input = drawing(revised)
  const label = input.entities.find(row => row.id === id)
  if (label?.type !== 'text') throw new Error(id)
  label.text = label.text === '正面' ? '背面' : '正面'
  expect(() => verify(input)).toThrow(id)
})

it.each(['HATCH', 'SECTION'])('rejects extra fill inside a through hole even on layer %s', (layer) => {
  const input = drawing(revised)
  input.entities.push({
    id: 'extra-fill', type: 'hatch', layer, points: [[71, -217], [79, -217], [79, -210], [71, -210]],
  })
  expect(() => verify(input)).toThrow('填充')
})

it('checks legacy drawings on read even when the original report and inspection snapshot are absent', () => {
  const flange = { drawingId, recipe: { ...recipe, holeDiameter: 18, counterbore: { ...recipe.counterbore, depth: 6 } } }
  const original = drawing(flange, false)
  original.entities.reverse()
  const sheet = { versionId: drawingId, flange, drawing: { ...original, drawing_id: drawingId } }
  const read = () => validatedInspectionDrawing({ bytes: Buffer.alloc(0), sheet, drawing: original, readback: undefined })
  expect(read().sheet.characteristics.map(item => item.nominal)).toEqual([200, 100, 18, 150, 24, 30, 6])
  const axis = original.entities.find(item => item.id === 'cut-axis')
  if (axis?.type !== 'line') throw new Error('cut-axis')
  axis.start[1] += 3
  axis.end[1] += 3
  expect(read).toThrow('cut-axis')
})

it.each([false, true])('accepts oblique odd rear steps with or without direction diagrams (%s)', (patterns) => {
  const flange: FlangeVersion = { drawingId, recipe: {
    ...recipe, holeCount: 5, startAngleDegrees: -37, counterbore: { ...recipe.counterbore, face: 'back' },
  } }
  const input = drawing(flange, patterns)
  input.entities.reverse()
  expect(flangeInspection(drawingId, flange, input).characteristics).toHaveLength(7)
})

it('keeps the additional group detail hatches and rejects a surplus one', () => {
  const flange: FlangeVersion = { drawingId, recipe: {
    ...recipe, boreDiameter: 60, additionalGroups: [{
      id: 'g2', pitchDiameter: 90, holeDiameter: 8, startAngleDegrees: 0, holeCount: 4, direction: 'clockwise',
      counterbore: { diameter: 14, depth: 5, face: 'back' },
    }],
  } }
  const input = drawing(flange)
  const detail = input.entities.find(item => item.id === 'g2-detail-left-hatch')
  if (detail?.type !== 'hatch') throw new Error('missing detail hatch')
  expect(() => flangeInspection(drawingId, flange, input)).not.toThrow()
  input.entities.push({ ...detail, id: 'extra-fill' })
  expect(() => flangeInspection(drawingId, flange, input)).toThrow('多组孔')
})
