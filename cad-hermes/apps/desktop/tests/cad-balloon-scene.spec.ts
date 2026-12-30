/** U08 图面使用实际零件出图入口和可离线复现的尺寸锚点。 */
import { expect, it } from 'vitest'
import { balloonCandidates } from '../src/cad-balloon-candidates.ts'
import { balloonScene as sceneSchema, type BalloonBox, type BalloonPoint, type BalloonScene } from '../src/cad-balloon-contract.ts'
import { layoutBalloons } from '../src/cad-balloon-layout.ts'
import { balloonScene } from '../src/cad-balloon-scene.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, flangeVersion } from '../src/cad-flange-manifest.ts'
import { inspectionSheet, type InspectionSheet } from '../src/cad-inspection-contract.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { reportSvg } from '../src/cad-report-svg.ts'
import { stemInspection, stemManifest, stemRecipe } from '../src/cad-stem-manifest.ts'

const drawingId = '7a79ac9f-b60f-4eff-b8e2-94b9b4bad473'
const stem = stemRecipe.parse({
  units: 'mm', segments: [
    { diameter: 30, length: 50, square: { side: 14, length: 18, angleDegrees: 0 } },
    { diameter: 40, length: 90, designation: 'k6', slot: { width: 8, totalLength: 36, depth: 4, offset: 20, face: 'front' } },
    { diameter: 24, length: 40, thread: {
      kind: 'internal', diameter: 8, pitch: 1.25, grade: '6H', hand: 'right', length: 12,
      drillDiameter: 6.8, drillDepth: 16, tipDepth: 0,
    } },
  ],
})
const flange = {
  units: 'mm', outerDiameter: 200, boreDiameter: 80, pitchDiameter: 150, holeDiameter: 18, holeCount: 4,
  startAngleDegrees: 0, direction: 'counterclockwise', thickness: 24,
  raisedFace: { diameter: 100, height: 2, face: 'front' }, counterbore: { diameter: 30, depth: 6, face: 'front' },
}

function sheetOf(part: InspectionSheet['part'], data: ReturnType<typeof stemInspection | typeof flangeInspection>) {
  return inspectionSheet.parse({ ...data, part, characteristics: data.characteristics.map(item => ({
    reference: false, designation: null, ...item, views: [item.viewId], toleranceSource: null, readback: null,
    positions: item.positions.map(point => ({ ...point, label: item.name })),
  })) })
}

function stemSource() {
  const drawing = parseLocalDrawing(JSON.stringify(stemManifest(stem, drawingId)))
  const sheet = sheetOf('stem', stemInspection(stem, drawingId))
  return { drawing, sheet, scene: balloonScene(drawing, sheet), parentId: null }
}

function flangeSource(recipe: unknown) {
  const version = flangeVersion.parse({ drawingId, recipe })
  const drawing = parseLocalDrawing(JSON.stringify(flangeManifest(version)))
  const sheet = sheetOf('flange', flangeInspection(drawingId, version, drawing))
  return { drawing, sheet }
}

function contains(box: BalloonBox, [x, y]: BalloonPoint) {
  return box.left <= x && x <= box.right && box.bottom <= y && y <= box.top
}

function onOutline(scene: BalloonScene, point: BalloonPoint) {
  return scene.outlines?.some(box => contains(box, point))
}

function checkScene(scene: BalloonScene, sheet: InspectionSheet) {
  expect(sceneSchema.safeParse(scene).success).toBe(true)
  expect(Object.keys(scene.anchors).sort()).toEqual(sheet.characteristics.map(item => item.dimensionId).sort())
  for (const { at, bounds } of scene.texts) {
    expect(contains(scene.box, at)).toBe(true)
    expect(bounds && contains(bounds, at)).toBe(true)
    expect(scene.obstacles).toContainEqual(bounds)
    expect(scene.obstacles.some(box => contains(box, at))).toBe(true)
  }
  for (const area of scene.obstacles) {
    expect(contains(scene.box, [area.left, area.bottom])).toBe(true)
    expect(contains(scene.box, [area.right, area.top])).toBe(true)
  }
  for (const { d } of scene.paths) expect(d).toMatch(/^M[MLAZ0-9e+. -]+$/u)
}

it('draws the stem profile, its three details, the fit and reference, and both text-only anchors', () => {
  const { scene, sheet } = stemSource()
  checkScene(scene, sheet)
  expect(scene.texts).toHaveLength(28)
  expect(scene.texts.find(row => row.text === '(R4)')?.at).toEqual(scene.anchors['stem-detail-2-slot-radius-dimension'])
  expect(scene.radius).toBeCloseTo(5.2, 1)
  expect(scene.paths).toContainEqual({ layer: 'OUTLINE', d: 'M102 -4 A4 4 0 0 1 102 4' })
  expect(scene.paths.some(path => path.layer === 'SECTION' && path.d.includes('A20 20 0 1 1'))).toBe(true)
  expect(scene.paths.filter(path => path.layer === 'HATCH' && path.d.endsWith(' Z'))).toHaveLength(2)
  expect(scene.outlines?.length).toBeLessThan(2000)
  expect(onOutline(scene, [106, 0])).toBe(true)
  expect(onOutline(scene, [98, 0])).toBe(false)
  expect(onOutline(scene, [170, 3.4])).toBe(true)
  expect(onOutline(scene, [230, 92])).toBe(true)
  expect(scene.lineAnchors?.['stem-detail-3-thread-diameter-dimension']).toEqual([245, 88])
  const labels = scene.texts.map(({ at, text, angle, height }) => ({ at, text, angle, height }))
  expect(labels).toContainEqual({ at: [120.95, 10], text: 'Ø40 k6', angle: 90, height: 2.5 })
  expect(labels).toContainEqual({ at: [90, -37.95], text: '(180)', angle: 0, height: 2.5 })
  expect(labels).toContainEqual({ at: [195.45, 88], text: 'Ø6.8', angle: 90, height: 2.5 })
  for (const [id, text] of [['1-square', '□14  转角 0°'], ['3-thread', 'M8×1.25-6H 右旋']] as const) {
    const at = scene.anchors['stem-detail-' + id + '-note-1']
    expect(at).toBeDefined()
    expect(scene.texts.find(row => row.text === text)?.at).toEqual(at)
  }
})

it('两处轴肩仅补齐主视小径内的轮廓，保留旧图的尺寸文字和引线投影', () => {
  const { drawing, scene, sheet } = stemSource()
  const entities = drawing.entities.filter(row => !row.id?.startsWith('stem-shoulder-'))
  const legacy = balloonScene({ ...drawing, entities }, sheet)
  expect(legacy.paths).toHaveLength(55)
  expect(scene.paths).toEqual([
    ...legacy.paths,
    { layer: 'OUTLINE', d: 'M50 -15 L50 15' },
    { layer: 'OUTLINE', d: 'M140 -12 L140 12' },
  ])
  for (const [x, radius] of [[50, 15], [140, 12]] as const) {
    const edges = scene.outlines?.filter(box => box.left === x && box.right === x)
      .sort((a, b) => a.bottom - b.bottom)
    expect(edges?.map(edge => [edge.bottom, edge.top])).toEqual([[-20, -radius], [-radius, radius], [radius, 20]])
  }
  expect(scene.obstacles).toEqual(legacy.obstacles)
  expect(scene.texts).toEqual(legacy.texts)
  expect(scene.anchors).toEqual(legacy.anchors)
  expect(scene.lineAnchors).toEqual(legacy.lineAnchors)
  expect(Object.keys(scene.anchors)).toHaveLength(20)
  for (const [id, x] of [['segment-1-length', 25], ['segment-2-length', 95], ['segment-3-length', 160]] as const) {
    expect(scene.anchors[id]).toEqual([x, -27.95])
    expect(scene.lineAnchors?.[id]).toEqual([x, -30])
  }
  expect(scene.anchors['segment-2-diameter']).toEqual([120.95, 10])
  expect(scene.lineAnchors?.['segment-2-diameter']).toEqual([123, 10])
})

it('阀杆气泡 SVG 保留轴肩投影，仅给非参考特性编号，方头两向测点共用一个气泡', () => {
  const source = stemSource()
  const { candidates, issues } = balloonCandidates(source, 'group')
  expect(issues).toEqual([])
  expect(candidates).toHaveLength(18)
  const acrossFlats = candidates.find(row => row.item.dimensionId === 'stem-detail-1-square-side-dimension')
  expect(acrossFlats?.positions.map(point => point.angleDegrees)).toEqual([0, 90])
  const marks = layoutBalloons(source.scene, candidates, [], true)
  expect(marks.filter(mark => mark.issue || !mark.center)).toEqual([])
  const svg = reportSvg(source, candidates, marks, {
    jobId: drawingId, operation: '精加工', mode: 'group', revision: 1, batch: 'B01', piece: '001',
    id: drawingId, requestId: drawingId, createdAt: '2026-12-27T09:00:00Z', pointCount: 19, measuredCount: 0,
  })
  const model = svg.match(/<g transform="scale\(1 -1\)"[^>]*>(.*?)<\/g>/su)?.[1] ?? ''
  const paths = Array.from(model.matchAll(/<path d="([^"]+)"/gu), match => match[1])
  expect(paths).toEqual(source.scene.paths.map(path => path.d))
  const active = source.sheet.characteristics.filter(item => !item.reference)
  const itemIds = Array.from(svg.matchAll(/data-item-id="([^"]+)"/gu), match => match[1])
  expect(itemIds.sort()).toEqual(active.map(item => item.id).sort())
})

it('keeps four separate section fills and the counterbore extension lines clear of leaders', () => {
  const { drawing, sheet } = flangeSource(flange)
  const scene = balloonScene(drawing, sheet)
  checkScene(scene, sheet)
  expect(scene.radius).toBeCloseTo(6.8, 1)
  expect(scene.paths).toHaveLength(40)
  expect(scene.paths.filter(path => path.layer === 'HATCH' && path.d.endsWith(' Z'))).toHaveLength(4)
  expect(scene.paths.filter(path => path.layer === 'HOLES')).toHaveLength(4)
  expect(scene.paths.filter(path => path.layer === 'COUNTERBORE')).toHaveLength(4)
  for (const x of [-112, 112]) {
    expect(scene.obstacles.some(box => contains(box, [x, 0]) && contains(box, [x, 15]))).toBe(true)
  }
  expect(scene.texts.map(item => item.text)).toEqual(expect.arrayContaining(['A-A', '正面', '背面', 'PCD Ø150', '4×Ø18']))
  expect(scene.anchors['raised-face-height-dimension']).toEqual([-125, -229])
  expect(scene.anchors['hole-dimension']).toEqual([75, -178])
  expect(scene.anchors['counterbore-depth-dimension']).toEqual([119, -221])
  for (const y of [-218, -224]) expect(scene.obstacles.some(box => contains(box, [100, y]))).toBe(true)
  expect(scene.obstacles.some(box => contains(box, [100, -221]))).toBe(false)
  expect(scene.obstacles.some(box => contains(box, [122, -221]))).toBe(true)
})

it('protects flange edges separately from annotations without filling holes, section material or centerlines', () => {
  const { drawing, sheet } = flangeSource(flange)
  const scene = balloonScene(drawing, sheet)
  expect(scene.outlines?.length).toBeLessThan(2000)
  for (const radius of [40, 50, 100]) {
    for (let angle = 0; angle < 360; angle++) {
      const radians = angle * Math.PI / 180
      expect(onOutline(scene, [radius * Math.cos(radians), radius * Math.sin(radians)])).toBe(true)
    }
  }
  for (const x of [84, 90]) {
    expect(onOutline(scene, [x, 0])).toBe(true)
    expect(scene.obstacles.some(box => contains(box, [x, 0]))).toBe(false)
  }
  expect(onOutline(scene, [40, -210])).toBe(true)
  expect(onOutline(scene, [45, -210])).toBe(false)
  expect(onOutline(scene, [75, 0])).toBe(false)
  expect(onOutline(scene, [0, 0])).toBe(false)
  expect(onOutline(scene, [0, 141])).toBe(false)
  expect(onOutline(scene, [45, 60])).toBe(false)
})

it('follows only the swept arc and the actual diagonal and closing edges of polylines', () => {
  const { sheet } = flangeSource(flange)
  const scene = balloonScene({ version: 1, units: 'mm', entities: [
    { type: 'arc', layer: 'SECTION', center: [0, 0], radius: 30, start_angle: 315, end_angle: 45 },
    { type: 'line', layer: 'OUTLINE', start: [-90, -50], end: [-10, 30] },
    { type: 'polyline', layer: 'SECTION', points: [[0, 50], [20, 50], [20, 70]], closed: true },
    { type: 'polyline', layer: 'HIDDEN', points: [[30, 50], [50, 50], [50, 70]], closed: false },
  ] }, sheet)
  expect(onOutline(scene, [30, 0])).toBe(true)
  expect(onOutline(scene, [24, -18])).toBe(true)
  expect(onOutline(scene, [24, 18])).toBe(true)
  expect(onOutline(scene, [24, 0])).toBe(false)
  expect(onOutline(scene, [-30, 0])).toBe(false)
  expect(onOutline(scene, [-50, -10])).toBe(true)
  expect(onOutline(scene, [-50, -8])).toBe(false)
  expect(onOutline(scene, [10, 60])).toBe(true)
  expect(onOutline(scene, [40, 60])).toBe(false)
  expect(scene.obstacles).toEqual([])
})

it('bounds the outline payload while retaining the first and last edges of dense drawings', () => {
  const { sheet } = flangeSource(flange)
  const circles = Array.from({ length: 100 }, (_, i) => ({
    type: 'circle', layer: 'HOLES', center: [i, 0], radius: 100,
  }))
  const polylines = Array.from({ length: 5 }, (_, y) => ({
    type: 'polyline', layer: 'OUTLINE', points: Array.from({ length: 2000 }, (_, x) => [x, y]),
  }))
  const circular = balloonScene({ version: 1, units: 'mm', entities: circles }, sheet)
  expect(circular.outlines?.length).toBeLessThanOrEqual(8192)
  expect(onOutline(circular, [-100, 0])).toBe(true)
  expect(onOutline(circular, [199, 0])).toBe(true)
  const straight = balloonScene({ version: 1, units: 'mm', entities: polylines }, sheet)
  expect(straight.outlines?.length).toBeLessThanOrEqual(8192)
  expect(onOutline(straight, [0, 0])).toBe(true)
  expect(onOutline(straight, [1999, 4])).toBe(true)
})

it('positions dimension text and its obstacle at the DWG anchor while leaving the raw reading intact', () => {
  const { drawing, sheet } = flangeSource(flange)
  const item = sheet.characteristics.find(row => row.dimensionId === 'outer-dimension')
  if (!item) throw new Error('缺少外径特性')
  item.readback = { handle: '5F', value: 199.99999999999997, anchor: [17, 155] }
  const scene = balloonScene(drawing, sheet)
  expect(scene.anchors[item.dimensionId]).toEqual([17, 155])
  expect(scene.texts.find(label => label.text === 'Ø200')?.at).toEqual([17, 155])
  expect(scene.obstacles.some(box => contains(box, [17, 155]))).toBe(true)
  expect(item.readback.value).toBe(199.99999999999997)
})

it('projects oblique dimensions and keeps dashed back-face circles on their own layers', () => {
  const { drawing, sheet } = flangeSource({
    ...flange, startAngleDegrees: 30, raisedFace: { ...flange.raisedFace, face: 'back' },
    counterbore: { ...flange.counterbore, face: 'back' },
  })
  const scene = balloonScene(drawing, sheet)
  checkScene(scene, sheet)
  const anchor = scene.anchors['outer-dimension']
  expect(anchor?.[0]).toBeCloseTo(-70.5)
  expect(anchor?.[1]).toBeCloseTo(141 * Math.cos(Math.PI / 6))
  expect(scene.texts.find(label => label.text === 'Ø200')?.angle).toBe(30)
  expect(scene.obstacles.some(box => contains(box, [0, 0]))).toBe(false)
  for (const layer of ['COUNTERBORE', 'RAISED_FACE']) {
    const path = scene.paths.find(row => row.layer === layer)
    expect(path?.d).toContain(' M')
  }
})

it('supports scaled blind end views with no center hole and no section', () => {
  const { drawing, sheet } = flangeSource({
    units: 'mm', kind: 'blind', outerDiameter: 100, boreDiameter: 0, pitchDiameter: 75,
    holeDiameter: 9, holeCount: 4, startAngleDegrees: 0, direction: 'clockwise',
  })
  const scene = balloonScene(drawing, sheet)
  checkScene(scene, sheet)
  expect(scene.paths.filter(row => row.layer === 'OUTLINE')).toHaveLength(1)
  expect(scene.paths.some(row => row.layer === 'SECTION')).toBe(false)
  const outer = scene.texts.find(label => label.text === 'Ø100')
  expect(outer).toMatchObject({ at: [0, 60], text: 'Ø100', angle: 0, height: 2, bounds: { bottom: 58.7, top: 61.3 } })
  expect(outer?.bounds?.left).toBeCloseTo(-3.35, 9)
  expect(outer?.bounds?.right).toBeCloseTo(3.35, 9)
  expect(scene.anchors).not.toHaveProperty('bore-dimension')
})

it('uses the explicit sheet edge, centers rotated notes, and rebuilds paths only from checked coordinates', () => {
  const { sheet } = flangeSource(flange)
  const scene = balloonScene({
    version: 1, units: 'mm', sheet: { bounds: [-100, -50, 200, 100] },
    entities: [
      { type: 'line', start: [10, 20], end: [30, 40], layer: 'OUTLINE', d: '<svg/>', source: 'private' },
      { type: 'text', insert: [10, 0], height: 4, text: '正面', rotation: 90, id: 'outer-dimension' },
    ],
  }, sheet)
  expect(scene.paths).toEqual([{ d: 'M10 20 L30 40', layer: 'OUTLINE' }])
  expect(scene.anchors).toEqual({ 'outer-dimension': [8, 4] })
  expect(scene.box).toEqual({ left: -100, bottom: -50, right: 200, top: 100 })
  expect(scene.radius).toBe(5)
})

it('rejects mismatched drawings, source paths, untrusted layers and invalid coordinates', () => {
  const { drawing, sheet } = flangeSource(flange)
  expect(() => balloonScene({ ...drawing, drawing_id: 'unrelated' }, sheet)).toThrow('不匹配')
  const markup = { type: 'text', insert: [0, 0], height: 4, text: '<svg onload="alert(1)"/>' }
  expect(() => balloonScene({ version: 1, units: 'mm', entities: [markup] }, sheet)).toThrow('单行纯文本')
  for (const entity of [
    { type: 'path', d: 'M0 0' },
    { type: 'circle', center: [0, 0], radius: 1, layer: '<svg>' },
    { type: 'line', start: [Infinity, 0], end: [0, 0] },
    { type: 'line', start: ['0 L1 1', 0], end: [0, 0] },
    { type: 'hatch', points: [[0, 0], [1, 1], [1, 0], [0, 1]] },
  ]) {
    expect(() => balloonScene({ version: 1, units: 'mm', entities: [entity] }, sheet)).toThrow('图元清单无效')
  }
})
