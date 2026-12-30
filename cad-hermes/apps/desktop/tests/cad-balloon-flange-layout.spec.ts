/** D02 按组和逐孔排布保留整张工程图的尺寸、剖视图和孔轴详图。 */
import { expect, it } from 'vitest'
import { balloonCandidates } from '../src/cad-balloon-candidates.ts'
import type { BalloonMark, BalloonMode, BalloonPoint } from '../src/cad-balloon-contract.ts'
import { layoutBalloons } from '../src/cad-balloon-layout.ts'
import { balloonRender } from '../src/cad-balloon-render.ts'
import { balloonScene } from '../src/cad-balloon-scene.ts'
import { flangeInstanceId, type FlangeRecipe } from '../src/cad-flange.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, flangeVersion } from '../src/cad-flange-manifest.ts'
import { inspectionSheet } from '../src/cad-inspection-contract.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'

const drawingId = '7a79ac9f-b60f-4eff-b8e2-94b9b4bad473'
const twoGroups: FlangeRecipe = {
  units: 'mm', outerDiameter: 200, boreDiameter: 60, thickness: 20, pitchDiameter: 160,
  holeCount: 4, holeDiameter: 12, startAngleDegrees: 0, direction: 'counterclockwise',
  additionalGroups: [{
    id: 'g2', holeCount: 6, holeDiameter: 8, pitchDiameter: 110, startAngleDegrees: 2, direction: 'clockwise',
    countersink: { diameter: 16, angleDegrees: 100, face: 'front' },
  }],
}
const singleGroup: FlangeRecipe = {
  units: 'mm', outerDiameter: 240, boreDiameter: 100, thickness: 24, pitchDiameter: 190,
  holeCount: 8, holeDiameter: 18, startAngleDegrees: 22.5, direction: 'clockwise',
  counterbore: { diameter: 30, depth: 6, face: 'back' },
}

function flangeDrawing(recipe: FlangeRecipe, mode: BalloonMode = 'hole') {
  const version = flangeVersion.parse({ drawingId, recipe })
  const drawing = parseLocalDrawing(JSON.stringify(flangeManifest(version)))
  const inspection = flangeInspection(drawingId, version, drawing)
  const instances = new Map(inspection.instances.map(row => [row.id, row]))
  const outer = instances.get('outer')
  if (!outer) throw new Error('缺少法兰外圆')
  const sheet = inspectionSheet.parse({
    ...inspection, part: 'flange',
    characteristics: inspection.characteristics.map(item => ({
      ...item, reference: false, designation: null, views: item.viewIds ?? [item.viewId],
      toleranceSource: null, readback: null,
      positions: item.positions.map((point) => {
        const instance = instances.get(point.instanceId ?? '')
        const hole = item.featureId === 'holes' || item.featureId.endsWith('-holes')
        const holeId = instance?.throughHoleId ?? (hole ? instance?.id : undefined)
        return { ...point, label: item.name, center: instance?.center, holeId }
      }),
    })),
  })
  const scene = balloonScene(drawing, sheet)
  const { candidates, issues } = balloonCandidates({ sheet, scene, parentId: null }, mode)
  expect(issues).toEqual([])
  return { scene, candidates, instances, outer }
}

type Leader = { tip: BalloonPoint; center: BalloonPoint }

function distanceToLeader([x, y]: BalloonPoint, { tip: [a, b], center }: Leader) {
  const dx = center[0] - a
  const dy = center[1] - b
  const projection = ((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy)
  const t = Math.max(0, Math.min(1, projection))
  return Math.hypot(x - a - t * dx, y - b - t * dy)
}

function oppositeSides({ tip, center }: Leader, other: Leader) {
  const side = ([x, y]: BalloonPoint) =>
    (center[0] - tip[0]) * (y - tip[1]) - (center[1] - tip[1]) * (x - tip[0])
  return side(other.tip) * side(other.center) < 0
}

function checkLayout({ scene, candidates, instances, outer }: ReturnType<typeof flangeDrawing>, marks: BalloonMark[]) {
  expect(marks.map(row => [row.key, row.number])).toEqual(candidates.map(row => [row.key, row.number]))
  expect(marks.filter(row => row.issue || row.retired || !row.center)).toEqual([])
  expect(layoutBalloons(scene, candidates, marks, false)).toEqual(marks)

  const render = balloonRender(scene, candidates)
  expect(render.radius).toBeGreaterThan(0)
  const routes = marks.map((mark) => {
    const { center, key, number } = mark
    if (!center) throw new Error('缺少气泡圆心')
    const { tip } = render.geometry(mark, center)
    if (!tip) throw new Error('缺少引线落点')
    const holeId = render.byKey.get(key)?.holeId
    if (holeId) expect(tip).toEqual(instances.get(holeId)?.center)
    const [x, y] = center
    const label = '气泡 ' + String(number)
    expect(Math.hypot(x - tip[0], y - tip[1]), label + ' 遮挡引线落点').toBeGreaterThan(render.radius)
    const { box } = scene
    const margin = Math.min(x - box.left, box.right - x, y - box.bottom, box.top - y)
    expect(margin, label + ' 碰到图框').toBeGreaterThan(render.radius)
    const blocked = scene.obstacles.some(area => Math.hypot(
      Math.max(area.left - x, 0, x - area.right),
      Math.max(area.bottom - y, 0, y - area.top),
    ) <= render.radius)
    expect(blocked, label + ' 遮挡尺寸或文字').toBe(false)
    return { center, tip, number, holeId }
  })
  const conflicts: string[] = []
  for (const [index, a] of routes.entries()) {
    for (const b of routes.slice(index + 1)) {
      const pair = '气泡 ' + String(a.number) + '、' + String(b.number)
      const distance = Math.hypot(a.center[0] - b.center[0], a.center[1] - b.center[1])
      if (distance <= 2 * render.radius) conflicts.push(pair + ' 相互重叠')
      // 同孔允许共用起点。同向引线重叠时，较长的引线会穿过较近的气泡。
      const clearance = Math.min(distanceToLeader(a.center, b), distanceToLeader(b.center, a))
      if (clearance <= render.radius) conflicts.push(pair + ' 引线穿过气泡')
      if (oppositeSides(a, b) && oppositeSides(b, a)) conflicts.push(pair + ' 引线交叉')
    }
  }
  expect(conflicts).toEqual([])
  const holes = routes.filter(row => row.holeId)
  const outside = holes.filter(({ center: [x, y] }) =>
    Math.hypot(x - outer.center[0], y - outer.center[1]) >= outer.radius + render.radius)
  return { holes, outside }
}

it.each([
  { name: '4 主孔和 6 个 G2 锥形沉孔', recipe: twoGroups, total: 27, singles: 4, triples: 6 },
  { name: '单圈 8 个背面圆柱沉孔', recipe: singleGroup, total: 28, singles: 0, triples: 8 },
])('$name 逐孔排布稳定，至少一半逐孔气泡完整位于外圆外', ({ recipe, total, singles, triples }) => {
  const drawing = flangeDrawing(recipe)
  const { scene, candidates } = drawing
  const marks = layoutBalloons(scene, candidates, [], true)
  expect(marks.map(row => row.number)).toEqual(Array.from({ length: total }, (_, i) => i + 1))
  expect(layoutBalloons(scene, candidates, [], true)).toEqual(marks)
  const { holes, outside } = checkLayout(drawing, marks)
  const groups = Array.from(Map.groupBy(holes, row => row.holeId).values())
  expect(groups).toHaveLength(singles + triples)
  expect(groups.filter(group => group.length === 1)).toHaveLength(singles)
  expect(groups.filter(group => group.length === 3)).toHaveLength(triples)
  expect(outside.length).toBeGreaterThanOrEqual(Math.ceil(holes.length / 2))
})

const shared = ['outer-dimension', 'bore-dimension', 'pitch-dimension', 'thickness-dimension']

it.each([
  { face: 'front', tolerance: 0.02, recipe: twoGroups },
  { face: 'back', tolerance: 0.000001, recipe: singleGroup },
] as const)('基体 $face 平面度在按组和逐孔排布中各占一个气泡，避开形位框与引线', ({ face, tolerance, recipe }) => {
  const id = drawingId + '/flatness.' + face
  const flatness = { face, tolerance }
  const raisedFace = { face, diameter: recipe.boreDiameter + 20, height: 2 }
  for (const mode of ['group', 'hole'] as const) {
    const drawing = flangeDrawing({ ...recipe, flatness, raisedFace }, mode)
    const { scene, candidates } = drawing
    const [label] = scene.texts.filter(row => row.text === String(tolerance))
    if (!label?.bounds) throw new Error('缺少平面度数值格')
    expect(candidates.filter(row => row.item.dimensionId === 'flatness-dimension')).toMatchObject([{
      item: { id, featureId: 'body', views: ['section-aa'] }, anchor: label.at,
      positions: [{ id: id + '/group', instanceId: null }],
    }])
    expect(scene.anchors['flatness-dimension']).toEqual(label.at)
    expect(scene.lineAnchors?.['flatness-dimension']).toBeUndefined()
    expect(scene.obstacles).toContainEqual(label.bounds)
    checkLayout(drawing, layoutBalloons(scene, candidates, [], true))
  }
})

const densePatterns = (holeCount: number) => [
  { name: '通孔', machining: {}, extra: [] },
  {
    name: '背面圆柱沉孔', machining: { counterbore: { diameter: 16, depth: 6, face: 'back' } },
    extra: ['counterbore-diameter-dimension', 'counterbore-depth-dimension'],
  },
  {
    name: '正面锥形沉孔', machining: { countersink: { diameter: 16, angleDegrees: 90, face: 'front' } },
    extra: ['countersink-diameter-dimension', 'countersink-angle-dimension'],
  },
  {
    name: '平底盲孔', machining: { blindHole: { face: 'front', depth: 12, tipDepth: 0 } },
    extra: ['blind-depth-dimension'],
  },
  {
    name: '带钻尖盲孔', machining: { blindHole: { face: 'front', depth: 12, tipDepth: 2 } },
    extra: ['blind-depth-dimension', 'blind-tip-depth-dimension'],
  },
  {
    name: '锥销孔', machining: { taperPin: { face: 'front', datum: 'small', ratio: 50, specification: '按图' } },
    extra: ['taper-other-dimension'],
  },
  {
    name: '半孔距起始的 Ø7 背面圆柱沉孔',
    machining: {
      holeDiameter: 7, startAngleDegrees: 180 / holeCount, counterbore: { diameter: 12, depth: 6, face: 'back' },
    },
    extra: ['counterbore-diameter-dimension', 'counterbore-depth-dimension'],
  },
] as const

const denseCases = [12, 16, 24, 32].flatMap(holeCount =>
  densePatterns(holeCount).map(({ name, machining, extra }) => {
    const recipe: FlangeRecipe = {
      units: 'mm', outerDiameter: 240, boreDiameter: 100, thickness: 24, pitchDiameter: 190,
      holeCount, holeDiameter: 10, direction: 'clockwise', startAngleDegrees: 22.5,
      ...machining,
    }
    return { name, holeCount, recipe, perHole: ['hole-dimension', ...extra] }
  }))

it.each(denseCases)('$holeCount 孔 $name 按组排开，每项尺寸只标一次', ({ recipe, perHole }) => {
  const drawing = flangeDrawing(recipe, 'group')
  const { scene, candidates } = drawing
  expect(candidates.map(row => row.item.dimensionId).sort()).toEqual([...shared, ...perHole].sort())
  checkLayout(drawing, layoutBalloons(scene, candidates, [], true))
})

it.each(denseCases)('$holeCount 孔 $name 逐孔排开，保留每个孔的全部检验项', ({ recipe, holeCount, perHole }) => {
  const drawing = flangeDrawing(recipe)
  const { scene, candidates } = drawing
  const groups = Map.groupBy(candidates, row => row.holeId)
  expect(groups.size).toBe(holeCount + 1)
  expect(groups.get(undefined)?.map(row => row.item.dimensionId)).toEqual(shared)
  for (let index = 0; index < holeCount; index++) {
    const id = flangeInstanceId(index, holeCount)
    expect(groups.get(id)?.map(row => row.item.dimensionId), id).toEqual(perHole)
  }
  const marks = layoutBalloons(scene, candidates, [], true)
  const total = shared.length + holeCount * perHole.length
  expect(marks.map(row => row.number)).toEqual(Array.from({ length: total }, (_, i) => i + 1))
  const { holes, outside } = checkLayout(drawing, marks)
  expect(holes).toHaveLength(holeCount * perHole.length)
  expect(outside.length).toBeGreaterThanOrEqual(Math.ceil(holes.length / 2))
})

it.each([
  { holeCount: 32, diameter: 16, startAngleDegrees: 22.5 },
  { holeCount: 36, diameter: 16, startAngleDegrees: 45 },
  { holeCount: 40, diameter: 12, startAngleDegrees: 45 },
  { holeCount: 47, diameter: 12, startAngleDegrees: 45 / 47 },
  { holeCount: 48, diameter: 12, startAngleDegrees: 3.75 },
  { holeCount: 48, diameter: 12, startAngleDegrees: 22.5 },
])('$holeCount 孔三项逐孔标注在尺寸和引线夹缝中换位，气泡避开模型轮廓', ({ holeCount, diameter, startAngleDegrees }) => {
  const drawing = flangeDrawing({
    ...singleGroup, holeCount, startAngleDegrees, holeDiameter: diameter === 16 ? 10 : 7,
    counterbore: { diameter, depth: 6, face: 'back' },
  })
  const { scene, candidates } = drawing
  const marks = layoutBalloons(scene, candidates, [], true)
  const { holes } = checkLayout(drawing, marks)
  expect(holes).toHaveLength(holeCount * 3)
  const { radius } = balloonRender(scene, candidates)
  expect(scene.outlines?.length).toBeGreaterThan(0)
  const covered = holes.filter(({ center: [x, y] }) => scene.outlines?.some(box => Math.hypot(
    Math.max(box.left - x, x - box.right, 0), Math.max(box.bottom - y, y - box.top, 0),
  ) <= radius))
  expect(covered.map(row => row.number)).toEqual([])
})

it('G2 同孔全角气泡拖到孔径气泡上，复核标出双方，重排保留锁定位置并移开未锁定项', () => {
  const drawing = flangeDrawing(twoGroups)
  const { scene, candidates } = drawing
  const marks = layoutBalloons(scene, candidates, [], true)
  const holeId = 'g2-' + flangeInstanceId(0, 6)
  const siblings = candidates.filter(row => row.positions[0]?.holeId === holeId)
  const diameter = siblings.find(row => row.item.dimensionId === 'g2-hole-dimension')
  const angle = siblings.find(row => row.item.dimensionId === 'g2-countersink-angle-dimension')
  const center = marks.find(row => row.key === diameter?.key)?.center
  if (!diameter || !angle || !center) throw new Error('缺少 G2 同孔气泡')
  const moved = marks.map(row => row.key === angle.key ? { ...row, center, locked: true } : row)
  const reviewed = layoutBalloons(scene, candidates, moved, false)
  for (const { key } of [angle, diameter]) {
    expect(reviewed.find(row => row.key === key)?.issue).toBe('气泡相互重叠')
  }
  const arranged = layoutBalloons(scene, candidates, reviewed, true)
  expect(arranged.find(row => row.key === angle.key)).toMatchObject({ center, locked: true })
  expect(arranged.find(row => row.key === diameter.key)?.center).not.toEqual(center)
  checkLayout(drawing, arranged)
  expect(layoutBalloons(scene, candidates, arranged, true)).toEqual(arranged)
})
