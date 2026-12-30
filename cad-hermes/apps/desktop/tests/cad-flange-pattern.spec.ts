import { expect, it } from 'vitest'
import { flangeManifest, type FlangeVersion } from '../src/cad-flange-manifest.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { validatedInspectionDrawing } from '../src/cad-inspection-read.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'

const version: FlangeVersion = {
  drawingId: '55b08e4f-8305-4ebc-a3af-e08945181154',
  recipe: {
    units: 'mm', outerDiameter: 200, boreDiameter: 60, pitchDiameter: 160, holeCount: 4, holeDiameter: 12,
    startAngleDegrees: 30, direction: 'clockwise',
  },
}

function draw(changes: Partial<FlangeVersion['recipe']>) {
  const manifest = flangeManifest({ ...version, recipe: { ...version.recipe, ...changes } })
  return parseLocalDrawing(JSON.stringify(manifest))
}

it('无厚度端视重开时核对参考角，拒绝把参考角当成孔径测点', () => {
  const drawing = draw({})
  const { drawingId } = version
  const inspection = flangeInspection(drawingId, version, drawing)
  const sheet = { versionId: drawingId, flange: version, drawing: { ...drawing, drawing_id: drawingId }, inspection }
  const read = () => validatedInspectionDrawing({ sheet, drawing, readback: undefined, bytes: Buffer.alloc(0) })
  expect(read().sheet.characteristics).toHaveLength(4)
  const diameter = inspection.characteristics.find(row => row.dimensionId === 'hole-dimension')
  if (!diameter) throw new Error('缺少孔径')
  diameter.dimensionId = 'pattern-g1-angle-dimension'
  expect(read).toThrow('首孔角')
})

it.each([0, 360, -360])('首孔在正 X 轴 %s° 时沿用原图', (startAngleDegrees) => {
  const original = flangeManifest({ ...version, recipe: { ...version.recipe, startAngleDegrees } }, false)
  expect(draw({ startAngleDegrees })).toEqual(parseLocalDrawing(JSON.stringify(original)))
})

it.each([30, -30, 330, -330, 225.12345678, 0.01, -179.99])('首孔 %s° 与首孔射线同向，均布方向不改变起点', (startAngleDegrees) => {
  for (const direction of ['clockwise', 'counterclockwise'] as const) {
    const drawing = draw({ startAngleDegrees, direction })
    const first = drawing.entities.find(item => item.id === 'hole-0-of-1')
    const angle = drawing.entities.find(item => item.id === 'pattern-g1-angle-dimension')
    if (first?.type !== 'circle' || angle?.type !== 'angular_dimension') throw new Error('缺少首孔或角度')
    const ray = first.center[1] > 0 ? angle.end : angle.start
    expect(ray[0] - angle.center[0]).toBeCloseTo(first.center[0] * 30 / 80, 9)
    expect(ray[1] - angle.center[1]).toBeCloseTo(first.center[1] * 30 / 80, 9)
    expect(angle.expected).toBeCloseTo(Math.min(Math.abs(startAngleDegrees), 360 - Math.abs(startAngleDegrees)), 8)
    const reference = drawing.requirements?.find(item => item.id === 'pattern-g1-angle')
    expect(reference?.scope).toBe('reference')
    expect(reference?.entities).toEqual(expect.arrayContaining([first.id, angle.id]))
    expect(reference?.statement).toContain(String(startAngleDegrees) + '°')
  }
})

it.each([180, -180, 0.001, 123.123456789])('首孔 %s° 只保留原值文字，避免虚假精度', (startAngleDegrees) => {
  const drawing = draw({ startAngleDegrees })
  expect(drawing.entities.some(item => item.type === 'angular_dimension')).toBe(false)
  const note = drawing.entities.find(item => item.id === 'pattern-g1-note')
  expect(note?.type === 'text' && note.text).toContain(String(startAngleDegrees) + '°')
})

it('多组首孔角按组号关联各自首孔，与沉孔全角分开', () => {
  const drawing = draw({
    thickness: 20, countersink: { face: 'front', diameter: 18, angleDegrees: 90 },
    additionalGroups: [{ id: 'g9', holeCount: 6, pitchDiameter: 110, holeDiameter: 8,
      startAngleDegrees: -60, direction: 'counterclockwise' }],
  })
  expect(drawing.entities.filter(item => item.type === 'angular_dimension').map(item => item.expected)).toEqual([90, 30, 60])
  expect(drawing.requirements?.find(item => item.id === 'pattern-g9-angle')?.entities[0]).toBe('g9-hole-0-of-1')
})
