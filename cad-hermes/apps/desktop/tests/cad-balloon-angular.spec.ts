/** B104 角度尺寸的图面、引线避让与新旧法兰气泡锚点。 */
import { expect, it } from 'vitest'
import { balloonCandidates } from '../src/cad-balloon-candidates.ts'
import type { BalloonPoint, BalloonScene } from '../src/cad-balloon-contract.ts'
import { layoutBalloons } from '../src/cad-balloon-layout.ts'
import { balloonScene } from '../src/cad-balloon-scene.ts'
import { flangeManifest } from '../src/cad-flange-manifest.ts'
import type { InspectionItem, InspectionSheet } from '../src/cad-inspection-contract.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'

const drawingId = 'b637c37a-7679-4207-b3b2-07db848cc1eb'
const dimensionId = 'countersink-angle-dimension'

function angleSheet(nominal: number, positions: InspectionItem['positions'] = [], readback: InspectionItem['readback'] = null): InspectionSheet {
  return {
    drawingId, versionId: drawingId, part: 'flange', ruleVersion: 'flange-section/1',
    characteristics: [{
      id: drawingId + '/countersink.angleDegrees', dimensionId, featureId: 'countersinks',
      name: '锥形沉孔全角', statement: '锥形沉孔全角 ' + String(nominal) + '°', nominal, unit: '°',
      reference: false, designation: null, lowerLimit: null, upperLimit: null, toleranceSource: null,
      source: { path: 'flange.recipe.countersink.angleDegrees', original: null, status: '待核对原始要求' },
      review: '待工程复核', views: ['端视图', 'A-A 全剖'], positions, readback,
    }],
  }
}

function protectedAt(scene: BalloonScene, [x, y]: BalloonPoint) {
  return scene.obstacles.some(box => box.left <= x && x <= box.right && box.bottom <= y && y <= box.top)
}

it.each([
  { face: 'front', holeCount: 4, angleDegrees: 90, x: -75, sign: -1 },
  { face: 'back', holeCount: 5, angleDegrees: 82.5, x: 75, sign: 1 },
] as const)('anchors $face groups to the angle and individual balloons to hole centers', ({ face, holeCount, angleDegrees, x, sign }) => {
  const manifest = flangeManifest({ drawingId, recipe: {
    units: 'mm', outerDiameter: 200, boreDiameter: 80, pitchDiameter: 150, holeDiameter: 8,
    holeCount, thickness: 18, startAngleDegrees: -30, direction: 'clockwise',
    countersink: { diameter: 16, angleDegrees, face },
  } })
  const drawing = parseLocalDrawing(JSON.stringify(manifest))
  const dimension = drawing.entities.find(row => row.id === dimensionId)
  const note = drawing.entities.find(row => row.id === 'countersink-note')
  if (dimension?.type !== 'angular_dimension' || note?.type !== 'text') throw new Error('缺少原生角度或注法')
  const positions = drawing.entities.flatMap((row) => {
    if (row.type !== 'circle' || row.layer !== 'COUNTERSINK' || !row.id) return []
    return [{ id: row.id, instanceId: row.id, holeId: row.id.slice('countersink-'.length), label: row.id, center: row.center }]
  })
  expect(positions).toHaveLength(holeCount)
  const sheet = angleSheet(angleDegrees, positions)
  const scene = balloonScene(drawing, sheet)
  const source = { sheet, scene, parentId: null }
  const text = scene.texts.find(row => row.text === String(angleDegrees) + '°')
  expect(text).toMatchObject({ height: dimension.height, angle: 0 })
  expect(text?.at[0]).toBeCloseTo(x)
  expect(text?.at[1]).toBeCloseTo(dimension.base[1] + sign * dimension.height)
  expect(scene.obstacles).toContainEqual(text?.bounds)
  expect(scene.lineAnchors?.[dimensionId]).toEqual(dimension.base)
  expect(scene.anchors).toEqual({ [dimensionId]: text?.at })
  expect(scene.texts.filter(row => row.text === note.text)).toHaveLength(1)
  expect(scene.paths.filter(path => path.layer === 'DIMENSIONS' && path.d.includes(' A'))).toHaveLength(2)
  expect(scene.texts.filter(row => row.text === '30°')).toHaveLength(1)
  expect(scene.lineAnchors).not.toHaveProperty('pattern-g1-angle-dimension')
  const grouped = balloonCandidates(source, 'group').candidates
  expect(grouped.map(row => row.anchor)).toEqual([text?.at])
  expect(layoutBalloons(scene, grouped, [], true)[0]?.issue).toBeNull()
  const individual = balloonCandidates(source, 'hole').candidates
  expect(individual.map(row => row.anchor)).toEqual(positions.map(row => row.center))
  for (const mark of layoutBalloons(scene, individual, [], true)) {
    expect(mark.issue).toBeNull()
    expect(mark.leader).toBeUndefined()
  }
})

const crossing = {
  id: dimensionId, type: 'angular_dimension', layer: 'DIMENSIONS', center: [0, 0],
  start: [4, -4], end: [4, 4], base: [24, 7], expected: 90, height: 2,
}

it('protects the swept arc across zero, both radial extensions and arrows without filling the sector', () => {
  const scene = balloonScene({ version: 1, units: 'mm', entities: [crossing] }, angleSheet(90))
  const path = scene.paths[0]?.d
  expect(path).toContain(' A25 25 0 0 1 ')
  expect(path?.match(/ Z/gu)).toHaveLength(2)
  expect(scene.texts[0]).toMatchObject({ text: '90°', angle: 90, at: [27, 0], height: 2 })
  expect(scene.lineAnchors?.[dimensionId]).toEqual([25, 0])
  for (let degree = -45; degree <= 45; degree++) {
    const radians = degree * Math.PI / 180
    expect(protectedAt(scene, [25 * Math.cos(radians), 25 * Math.sin(radians)])).toBe(true)
  }
  for (const sign of [-1, 1]) {
    expect(protectedAt(scene, [10, sign * 10])).toBe(true)
    expect(protectedAt(scene, [26.5 / Math.SQRT2, sign * 23.5 / Math.SQRT2])).toBe(true)
  }
  expect(protectedAt(scene, [19, 0])).toBe(false)
  expect(protectedAt(scene, [-25, 0])).toBe(false)
  expect(protectedAt(scene, [0, 0])).toBe(false)
})

it('uses the DWG text center and avoids a projected leader outside the dimension arc', () => {
  const anchor: BalloonPoint = [5, 31]
  const sheet = angleSheet(90, [], { handle: 'D2', value: 89.99999999999999, anchor })
  const scene = balloonScene({ version: 1, units: 'mm', entities: [crossing] }, sheet)
  expect(scene.anchors[dimensionId]).toEqual(anchor)
  expect(scene.texts[0]).toMatchObject({ at: anchor, text: '90°' })
  expect(protectedAt(scene, anchor)).toBe(true)
  expect(scene.lineAnchors?.[dimensionId]).toBeUndefined()
})

it('keeps the same note position and uses it as the only group anchor on a legacy drawing', () => {
  const note = { type: 'text', layer: 'NOTES', text: '4×正面锥形沉孔 Ø16×90°', insert: [-40, -260], height: 5 }
  const sheet = angleSheet(90)
  const legacy = balloonScene({ version: 1, units: 'mm', entities: [{ ...note, id: dimensionId }] }, sheet)
  const current = balloonScene({ version: 1, units: 'mm', entities: [crossing, { ...note, id: 'countersink-note' }] }, sheet)
  expect(legacy.paths).toEqual([])
  expect(legacy.lineAnchors).toEqual({})
  expect(legacy.texts).toEqual(current.texts.filter(label => label.text === note.text))
  const group = balloonCandidates({ sheet, scene: legacy, parentId: null }, 'group')
  expect(group.candidates[0]?.anchor).toEqual(legacy.texts[0]?.at)
  expect(current.anchors[dimensionId]).not.toEqual(legacy.anchors[dimensionId])
})
