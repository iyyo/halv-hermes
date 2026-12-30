/** 四孔法兰首版和改版的旧标注坐标，取自两份已归档的 A-A 全剖。 */
import { expect, it } from 'vitest'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest } from '../src/cad-flange-manifest.ts'
import { validatedInspectionDrawing } from '../src/cad-inspection-read.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'

const drawingId = '5d076945-ea1b-497c-920d-0f5b7e909160'

function archived(revised = false) {
  const versionId = revised ? 'd75bb2ce-3ae4-44fb-a21e-76e5b1fa0a3b' : drawingId
  const recipe = {
    units: 'mm', outerDiameter: 200, boreDiameter: 100, pitchDiameter: 150, thickness: 24,
    holeCount: 4, holeDiameter: revised ? 20 : 18, direction: 'counterclockwise', startAngleDegrees: 0,
    counterbore: { diameter: 30, depth: revised ? 9 : 6, face: 'front' },
  } as const
  const flange = { drawingId, ...(revised && { parentId: drawingId }), recipe }
  const drawing = parseLocalDrawing(JSON.stringify(flangeManifest(flange, false)))
  const inspection = flangeInspection(versionId, flange, drawing)
  for (const item of inspection.instances) {
    if (item.id === 'outer' || item.id === 'bore') delete item.sectionEntityIds
  }
  const sheet = { versionId, flange, inspection, drawing: { ...drawing, drawing_id: drawingId } }
  function entity(id: string) {
    const item = drawing.entities.find(row => row.id === id)
    if (!item) throw new Error(id)
    return item
  }
  Object.assign(entity('section-front'), { insert: [-92, -234] })
  Object.assign(entity('section-back'), { insert: [-92, -194] })
  Object.assign(entity('outer-dimension'), { start: [0, -100], end: [0, 100], base: [143, -100], angle: 90 })
  Object.assign(entity('pitch-dimension'), { start: [0, -75], end: [0, 75], base: [-143, -75], angle: 90 })
  Object.assign(entity('bore-dimension'), { base: [-50, -260] })
  Object.assign(entity('hole-dimension'), { base: [revised ? 65 : 66, -183] })
  Object.assign(entity('counterbore-diameter-dimension'), { base: [60, -241] })
  const read = () => validatedInspectionDrawing({ sheet, drawing, bytes: Buffer.alloc(0), readback: undefined })
  return { drawing, entity, sheet, read }
}

it.each([false, true])('按图元 ID 读取旧版正面圆柱沉孔及逐孔测点，改版 %s', (revised) => {
  const { drawing, read } = archived(revised)
  drawing.entities.reverse()
  drawing.requirements?.reverse()
  const result = read()
  expect(result.parentId).toBe(revised ? drawingId : null)
  expect(result.sheet.characteristics.map(item => item.nominal))
    .toEqual([200, 100, revised ? 20 : 18, 150, 24, 30, revised ? 9 : 6])
  const depth = result.sheet.characteristics.find(item => item.dimensionId === 'counterbore-depth-dimension')
  expect(depth?.positions).toHaveLength(4)
  expect(depth?.readback).toBeNull()
})

it.each([
  ['section-front', { insert: [-116, -234] }],
  ['section-back', { text: '正面' }],
  ['outer-dimension', { base: [144, -100] }],
  ['pitch-dimension', { start: [-75, 0], end: [75, 0], base: [0, 118], angle: 0 }],
  ['bore-dimension', { base: [0, -260] }],
  ['hole-dimension', { base: [75, -183] }],
  ['counterbore-diameter-dimension', { base: [75, -241] }],
  ['counterbore-depth-dimension', { start: [90, -200], end: [90, -206], base: [122, -200] }],
  ['counterbore-depth-dimension', { expected: 6.000001 }],
  ['cut-axis', { start: [-105, 1], end: [105, 1] }],
  ['section-axis-hole-0-of-1', { start: [76, -229], end: [76, -195] }],
  ['section-right-outer', { closed: false }],
  ['counterbore-hole-0-of-1', { source: 'flange.recipe.holeDiameter' }],
] as const)('拒绝旧图混入现版布局或篡改 %s', (id, changes) => {
  const { entity, read } = archived()
  Object.assign(entity(id), changes)
  expect(read).toThrow(/圆柱沉孔/u)
})

it('拒绝旧图多余图元、伪造图层和错误的加工面关联', () => {
  const { entity, drawing, read } = archived()
  drawing.entities.push({ ...entity('section-front'), id: 'extra-label' })
  expect(read).toThrow(/圆柱沉孔/u)
  drawing.entities.pop()
  const layer = drawing.layers?.COUNTERBORE
  const depth = drawing.requirements?.find(item => item.id === 'counterbore-depth')
  if (!layer || !depth) throw new Error('缺少沉孔图层或要求')
  layer.linetype = 'DASHED'
  expect(read).toThrow(/圆柱沉孔/u)
  layer.linetype = 'CONTINUOUS'
  depth.entities.push('section-back')
  expect(read).toThrow(/圆柱沉孔/u)
})

it('拒绝旧档快照少一个沉孔测点', () => {
  const { sheet, read } = archived(true)
  const depth = sheet.inspection.characteristics.find(item => item.dimensionId === 'counterbore-depth-dimension')
  depth?.positions.pop()
  expect(read).toThrow(/测点/u)
})
