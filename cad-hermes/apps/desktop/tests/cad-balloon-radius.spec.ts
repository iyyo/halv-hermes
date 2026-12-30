/** B104 通用半径与键槽参考半径的引线、文字避让和检验气泡。 */
import { expect, it } from 'vitest'
import { balloonCandidates } from '../src/cad-balloon-candidates.ts'
import type { BalloonPoint, BalloonScene } from '../src/cad-balloon-contract.ts'
import { balloonScene } from '../src/cad-balloon-scene.ts'
import { inspectionSheet, type InspectionItem } from '../src/cad-inspection-contract.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { stemInspection, stemManifest, stemRecipe } from '../src/cad-stem-manifest.ts'

const drawingId = '41f0c062-bb39-4c2b-8f27-0a58087852ab'
const dimensionId = 'stem-detail-2-slot-radius-dimension'

function slotSource(width: number) {
  const recipe = stemRecipe.parse({
    units: 'mm', segments: [
      { length: 50, diameter: 30 },
      { length: 90, diameter: 40, slot: { width, totalLength: 36, depth: 4, offset: 20, face: 'front' } },
      { length: 40, diameter: 24 },
    ],
  })
  const drawing = parseLocalDrawing(JSON.stringify(stemManifest(recipe, drawingId)))
  const data = stemInspection(recipe, drawingId)
  const sheet = inspectionSheet.parse({
    ...data, part: 'stem', characteristics: data.characteristics.map(item => ({
      ...item, views: [item.viewId], toleranceSource: null, readback: null,
      positions: item.positions.map(point => ({ ...point, label: item.name })),
    })),
  })
  return { drawing, sheet }
}

function protectedAt(scene: BalloonScene, [x, y]: BalloonPoint) {
  return scene.obstacles.some(box => box.left <= x && x <= box.right && box.bottom <= y && y <= box.top)
}

it.each([[8, '(R4)'], [8.001, '(R4.0005)']] as const)('draws the reference radius for a %s mm slot without a second balloon', (width, text) => {
  const { drawing, sheet } = slotSource(width)
  const radius = drawing.entities.find(row => row.id === dimensionId)
  if (radius?.type !== 'radius_dimension') throw new Error('缺少键槽参考半径')
  expect(radius.targetId).toBe('stem-detail-2-slot-right-arc-plan')
  const scene = balloonScene(drawing, sheet)
  const labels = scene.texts.filter(label => label.text === text)
  expect(labels).toHaveLength(1)
  expect(labels[0]).toMatchObject({ height: radius.height, at: radius.base })
  expect(scene.obstacles).toContainEqual(labels[0]?.bounds)
  expect(protectedAt(scene, radius.point)).toBe(true)
  const reference = sheet.characteristics.find(item => item.dimensionId === dimensionId)
  expect(reference).toMatchObject({ reference: true, positions: [] })
  for (const mode of ['group', 'hole'] as const) {
    const { candidates, issues } = balloonCandidates({ sheet, scene, parentId: null }, mode)
    expect(issues).toEqual([])
    const ids = candidates.map(row => row.item.dimensionId)
    expect(ids).not.toContain(dimensionId)
    expect(ids.filter(id => id === 'stem-detail-2-slot-width-dimension')).toHaveLength(1)
  }
})

function circleSheet(nominal: number, readback: InspectionItem['readback'] = null) {
  return inspectionSheet.parse({
    drawingId, versionId: drawingId, part: 'stem', ruleVersion: 'radius/1',
    characteristics: [{
      id: 'radius', dimensionId: 'radius-dimension', featureId: 'round', name: '半径',
      statement: '半径 R' + String(nominal), nominal, unit: 'mm', reference: false,
      designation: null, lowerLimit: null, upperLimit: null, toleranceSource: null,
      source: { path: 'round.radius', original: null, status: '待核对原始要求' },
      review: '待工程复核', views: ['主视图'], readback,
      positions: [{ id: 'radius/round', instanceId: 'round', label: '半径' }],
    }],
  })
}

function circleDrawing(expected: number, point: BalloonPoint, base: BalloonPoint) {
  const center = [0, 0]
  return { version: 1, units: 'mm', entities: [
    { type: 'circle', id: 'round', layer: 'OUTLINE', center, radius: expected },
    { type: 'radius_dimension', id: 'radius-dimension', layer: 'DIMENSIONS', targetId: 'round',
      center, point, base, height: 2.5, expected },
  ] }
}

it('protects the single contour arrow and oblique leader while leaving the circle interior clear', () => {
  const scene = balloonScene(circleDrawing(5, [3, 4], [18, 24]), circleSheet(5))
  const path = scene.paths.find(row => row.layer === 'DIMENSIONS')
  expect(path?.d).toContain('M3 4 L')
  expect(path?.d.match(/ Z/gu)).toHaveLength(1)
  expect(scene.texts[0]).toMatchObject({ text: 'R5', height: 2.5, at: [18, 24] })
  expect(scene.anchors['radius-dimension']).toEqual([18, 24])
  for (const point of [[3, 4], [4.45, 5.4], [9, 12], [18, 24]] as const) {
    expect(protectedAt(scene, [...point])).toBe(true)
  }
  expect(protectedAt(scene, [0, 0])).toBe(false)
  expect(protectedAt(scene, [4, 18])).toBe(false)
})

it('uses eight-place nominal text and the DWG center for a left-facing radius', () => {
  const nominal = 4.12345678
  const anchor: BalloonPoint = [-45, 0]
  const sheet = circleSheet(nominal, { handle: 'D4', value: nominal + 1e-12, anchor })
  const scene = balloonScene(circleDrawing(nominal, [-nominal, 0], [-22, 0]), sheet)
  expect(scene.texts[0]).toMatchObject({ text: 'R4.12345678', angle: 0, at: anchor })
  expect(scene.obstacles).toContainEqual(scene.texts[0]?.bounds)
  expect(scene.anchors['radius-dimension']).toEqual(anchor)
  expect(protectedAt(scene, [-28, 0])).toBe(true)
  const { candidates } = balloonCandidates({ sheet, scene, parentId: null }, 'group')
  expect(candidates.map(row => row.anchor)).toEqual([anchor])
})
