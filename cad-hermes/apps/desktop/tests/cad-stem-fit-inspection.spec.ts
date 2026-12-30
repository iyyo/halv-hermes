import { expect, it } from 'vitest'
import { validatedInspectionDrawing } from '../src/cad-inspection-read.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { stemInspection, stemManifest, stemRecipe } from '../src/cad-stem-manifest.ts'

const drawingId = '637d462d-3061-40ec-a69b-a439544eb092'
const dimensionId = 'segment-guide-diameter'

function fixture(designation?: string, diameter = 40) {
  const recipe = stemRecipe.parse({ units: 'mm', segments: [
    { length: 50, diameter: 30 }, { id: 'guide', length: 90, diameter, designation },
  ] })
  const drawing = parseLocalDrawing(JSON.stringify(stemManifest(recipe, drawingId)))
  const inspection = stemInspection(recipe, drawingId)
  const fit = inspection.characteristics.find(item => item.dimensionId === dimensionId)
  if (!fit) throw new Error('缺少轴径检验项')
  const read = () => {
    const sheet = {
      versionId: drawingId, stem: { recipe, drawingId }, drawing: { ...drawing, drawing_id: drawingId },
      inspection: JSON.parse(JSON.stringify(inspection)) as unknown,
    }
    const result = validatedInspectionDrawing({ sheet, drawing, bytes: Buffer.alloc(0), readback: undefined })
    return result.sheet.characteristics.find(item => item.dimensionId === dimensionId)
  }
  return { fit, read, inspection }
}

it.each([40, 42])('历史 Ø%s k6 样例无 DWG 回读时仍能读取配合依据', (diameter) => {
  const { inspection, read } = fixture('k6', diameter)
  inspection.characteristics.reverse()
  const result = read()
  expect(result?.toleranceSource).toContain('轴 k6')
  expect(result).toMatchObject({
    designation: 'k6', source: { original: null },
    lowerLimit: diameter + 0.002, upperLimit: diameter + 0.018,
  })
})

it.each(['h7', undefined])('配合变更为 %s 后拒绝旧版 k6 证据，恢复时也须匹配', (designation) => {
  const changed = fixture(designation)
  expect(changed.read()).toMatchObject({
    designation: designation ?? null, toleranceSource: null, lowerLimit: null, upperLimit: null,
  })
  const restored = fixture('k6')
  const prior = structuredClone(changed.fit)
  Object.assign(changed.fit, restored.fit)
  Object.assign(restored.fit, prior)
  expect(changed.read).toThrow('轴径配合')
  expect(restored.read).toThrow('轴径配合')
})

it.each([
  { designation: 'h7' }, { statement: '轴段 2轴径 Ø40 h7 mm' },
  { lowerLimit: 40 }, { upperLimit: 40.02 }, { lowerDeviation: 0 }, { upperDeviation: 0.02 },
  { source: { path: 'stem.segments[1].diameter', original: 'Ø40 h7', status: '待核对原始要求' } },
])('拒绝单项错配的轴径证据 %j', (patch) => {
  const { fit, read } = fixture('k6')
  Object.assign(fit, patch)
  expect(read).toThrow('轴径配合')
})

it.each([{ source: '错误来源' }, { rules: [] }])('拒绝公差来源或查表依据错配 %j', (patch) => {
  const { fit, read } = fixture('k6')
  if (!fit.tolerance) throw new Error('缺少样例公差')
  Object.assign(fit.tolerance, patch)
  expect(read).toThrow('轴径配合')
})
