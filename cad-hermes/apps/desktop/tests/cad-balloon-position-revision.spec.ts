/** S03 从法兰配方还原跨视图测点，按工序草稿和直接父版核对位置度。 */
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { verifiedBalloonCandidates } from '../src/cad-balloon.ts'
import { balloonCandidates } from '../src/cad-balloon-candidates.ts'
import { balloonPlan, type BalloonMode, type BalloonPlan } from '../src/cad-balloon-contract.ts'
import { layoutBalloons } from '../src/cad-balloon-layout.ts'
import { balloonScene } from '../src/cad-balloon-scene.ts'
import type { FlangeRecipe } from '../src/cad-flange.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, flangeVersion } from '../src/cad-flange-manifest.ts'
import type { FlangePosition } from '../src/cad-flange-position.ts'
import { inspectionSheet } from '../src/cad-inspection-contract.ts'
import { validatedInspectionDrawing } from '../src/cad-inspection-read.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { readbackSchema } from '../src/cad-readback.ts'

const drawingId = randomUUID()
const dimensionId = 'position-dimension'
const primaryId = drawingId + '/position.tolerance'
const position: FlangePosition = {
  groupId: 'g1', tolerance: 0.1, datums: [{ label: 'A', feature: 'front' }, { label: 'B', feature: 'boreAxis' }],
}
const body: FlangeRecipe = {
  units: 'mm', outerDiameter: 200, boreDiameter: 100, thickness: 24, holeCount: 4, holeDiameter: 18,
  pitchDiameter: 150, startAngleDegrees: 0, direction: 'counterclockwise', flatness: { face: 'front', tolerance: 0.02 },
  position,
}
const locating = {
  id: 'g9', holeCount: 1, holeDiameter: 6, pitchDiameter: 110, startAngleDegrees: 45, direction: 'counterclockwise',
} as const
const extra = {
  id: 'g4', holeCount: 6, holeDiameter: 8, pitchDiameter: 140, startAngleDegrees: 15, direction: 'clockwise',
} as const
const three: FlangePosition = {
  groupId: extra.id, tolerance: 0.000001,
  datums: [{ label: 'Z', feature: 'outerAxis' }, { label: 'BB', feature: 'back' },
    { label: 'D', feature: 'holeAxis', groupId: locating.id }],
}
const multiple: FlangeRecipe = {
  ...body, outerDiameter: 240, boreDiameter: 70, pitchDiameter: 190, additionalGroups: [extra, locating], position: three,
}

function source(recipe: FlangeRecipe, parentId?: string) {
  const versionId = randomUUID()
  const flange = flangeVersion.parse({ drawingId, recipe, parentId })
  const drawing = parseLocalDrawing(JSON.stringify(flangeManifest(flange)))
  const inspection = flangeInspection(versionId, flange, drawing)
  const preview = inspectionSheet.parse({
    ...inspection, part: 'flange', characteristics: inspection.characteristics.map(item => ({
      ...item, views: item.viewIds ?? [item.viewId], reference: false, designation: null,
      toleranceSource: null, readback: null, positions: [],
    })),
  })
  // 用图面标注中心模拟转换器的 TEXT / DIMENSION 回读，测点由归档读取路径还原。
  const { anchors } = balloonScene(drawing, preview)
  const dimensions = inspection.characteristics.map((item, index) => ({
    dimensionId: item.dimensionId, handle: (256 + index).toString(16), value: item.nominal, anchor: anchors[item.dimensionId],
  }))
  const readback = readbackSchema.parse({ schemaVersion: 1, dwgSha256: '0'.repeat(64), dimensions })
  const saved = { versionId, flange, inspection, drawing: { ...drawing, drawing_id: drawingId } }
  const file = validatedInspectionDrawing({ sheet: saved, drawing, readback, bytes: Buffer.alloc(0) })
  return { sheet: file.sheet, parentId: file.parentId, scene: balloonScene(file.drawing, file.sheet) }
}

function draft(recipe: FlangeRecipe, mode: BalloonMode, previous?: BalloonPlan, itemIds?: string[]) {
  const input = source(recipe, previous?.jobId)
  const { candidates, retired, issues } = balloonCandidates(input, mode, previous, itemIds)
  expect(issues).toEqual([])
  const marks = layoutBalloons(input.scene, candidates, previous?.rows ?? [], true)
  expect(marks.filter(row => !row.center || row.issue)).toEqual([])
  expect(layoutBalloons(input.scene, candidates, marks, false)).toEqual(marks)
  const rows = marks.map(({ key, number, signature, center, locked }) => ({ key, number, signature, center, locked, retired: false }))
  const plan = balloonPlan.parse({
    jobId: input.sheet.versionId, mode, operation: '钻孔', revision: 1, rows: [...rows, ...retired], itemIds,
  })
  expect(verifiedBalloonCandidates(input, plan, previous)).toEqual(candidates)
  const controlled = candidates.filter(row => row.item.dimensionId === dimensionId)
  return { input, candidates, plan, controlled, retired }
}

it.each([
  { recipe: body, id: primaryId, diameter: 'hole-dimension', count: 4 },
  { recipe: multiple, id: drawingId + '/g4/position.tolerance', diameter: 'g4-hole-dimension', count: 6 },
])('$diameter 与位置度各自编号，同一孔的两项测点和投影一一对应，平面度仍独立', ({ recipe, id, diameter, count }) => {
  for (const mode of ['group', 'hole'] as const) {
    const { input, candidates, controlled } = draft(recipe, mode)
    const { scene } = input
    const through = candidates.filter(row => row.item.dimensionId === diameter)
    expect(candidates.filter(row => row.item.dimensionId === 'flatness-dimension')).toHaveLength(1)
    expect(controlled).toHaveLength(mode === 'hole' ? count : 1)
    expect(controlled.flatMap(row => row.positions)).toHaveLength(count)
    expect(controlled.map(row => row.holeId)).toEqual(through.map(row => row.holeId))
    const value = 'Ø' + String(recipe.position?.tolerance)
    expect(scene.texts.filter(row => row.text === value)).toMatchObject([{ at: scene.anchors[dimensionId] }])
    for (const [i, row] of controlled.entries()) {
      const hole = through[i]!
      expect(row.item.id).toBe(id)
      expect(row.number).not.toBe(hole.number)
      expect(row.anchor).toEqual(mode === 'hole' ? hole.anchor : scene.anchors[dimensionId])
      expect(row.positions).toEqual(hole.positions.map((point) => {
        if (!point.holeId || point.holeId !== point.instanceId) throw new Error('孔径测点缺少对应的孔实例')
        return { ...point, id: id + '/' + point.holeId }
      }))
    }
  }
})

it.each(['group', 'hole'] as const)('%s 改公差、换基准及调序仅原号复验位置度，旧签名无法核销', (mode) => {
  const first = draft(body, mode)
  for (const spec of [
    { ...position, tolerance: 0.025 },
    { ...position, datums: position.datums.toReversed() },
    { ...position, datums: [{ label: 'A', feature: 'back' }, { label: 'B', feature: 'boreAxis' }] },
  ] satisfies FlangePosition[]) {
    const next = draft({ ...body, position: spec }, mode, first.plan)
    expect(next.retired).toEqual([])
    expect(next.candidates.filter(row => row.change !== 'same')).toEqual(next.controlled)
    expect(next.controlled.map(row => [row.key, row.number, row.change])).toEqual(
      first.controlled.map(row => [row.key, row.number, 'recheck']))
    expect(() => verifiedBalloonCandidates(next.input, { ...next.plan, rows: first.plan.rows }, first.plan)).toThrow('已变化')
  }
})

it.each(['group', 'hole'] as const)('%s 重排附加组保号，换组新增并停用原组，删除后旧号继续保留', (mode) => {
  const first = draft(multiple, mode)
  const reordered = draft({ ...multiple, additionalGroups: [locating, extra] }, mode, first.plan)
  expect(reordered.controlled.map(row => [row.number, row.change])).toEqual(first.controlled.map(row => [row.number, 'same']))
  const moved = draft({ ...multiple, position: { ...three, groupId: 'g1' } }, mode, first.plan)
  expect(moved.controlled).toHaveLength(mode === 'group' ? 1 : body.holeCount)
  expect(moved.controlled.every(row => row.item.id === primaryId && row.change === 'new')).toBe(true)
  expect(moved.retired.map(row => row.number)).toEqual(first.controlled.map(row => row.number))
  const cleared = draft({ ...multiple, position: undefined }, mode, moved.plan)
  expect(cleared.controlled).toEqual([])
  expect(cleared.retired.map(row => row.number)).toEqual([...first.controlled, ...moved.controlled].map(row => row.number))
  expect(cleared.input.scene.anchors[dimensionId]).toBeUndefined()
})

it('孔数 4→6→4 只停用消失的孔，按组保号复验，恢复的逐孔编号须复验', () => {
  const scope = [primaryId]
  const group = draft(body, 'group', undefined, scope)
  const six = { ...body, holeCount: 6 }
  const more = draft(six, 'group', group.plan, scope)
  expect(more.controlled).toMatchObject([{ number: 1, change: 'recheck' }])
  expect(more.controlled[0]?.positions).toHaveLength(6)
  const original = draft(body, 'hole', undefined, scope)
  const changed = draft(six, 'hole', original.plan, scope)
  expect(changed.controlled.map(row => [row.number, row.change])).toEqual([
    [1, 'same'], [3, 'same'], [5, 'new'], [6, 'new'], [7, 'new'], [8, 'new'],
  ])
  expect(changed.retired.map(row => row.number)).toEqual([2, 4])
  const restored = draft(body, 'hole', changed.plan, scope)
  expect(restored.controlled.map(row => [row.number, row.change])).toEqual([
    [1, 'same'], [2, 'recheck'], [3, 'same'], [4, 'recheck'],
  ])
  expect(restored.retired.map(row => row.number)).toEqual([5, 6, 7, 8])
})

it.each(['group', 'hole'] as const)('%s 范围只选位置度，仍核对独立定位孔及已引用基准，忽略无关尺寸的改动', (mode) => {
  const scope = [drawingId + '/g4/position.tolerance']
  const first = draft(multiple, mode, undefined, scope)
  for (const change of [
    { additionalGroups: [extra, { ...locating, startAngleDegrees: 50 }] },
    { additionalGroups: [extra, { ...locating, holeDiameter: 7 }] },
    { outerDiameter: 242 }, { thickness: 26 },
  ]) {
    const next = draft({ ...multiple, ...change }, mode, first.plan, scope)
    expect(next.controlled.map(row => [row.number, row.change]), JSON.stringify(change))
      .toEqual(first.controlled.map(row => [row.number, 'recheck']))
  }
  const unrelated = draft({ ...multiple, boreDiameter: 72, pitchDiameter: 192 }, mode, first.plan, scope)
  expect(unrelated.controlled.map(row => [row.number, row.change])).toEqual(first.controlled.map(row => [row.number, 'same']))
})

it('盲孔加工面与位置度的基准面分开核对，只引用内孔轴线时，单改厚度沿用原号', () => {
  const scope = [primaryId]
  const input: FlangeRecipe = {
    ...body, blindHole: { face: 'front', depth: 8, tipDepth: 0 },
    position: { ...position, datums: [{ label: 'B', feature: 'boreAxis' }] },
  }
  const first = draft(input, 'group', undefined, scope)
  expect(first.input.scene.positionDatumDimensions).toEqual(['bore-dimension'])
  const thicker = draft({ ...input, thickness: 26 }, 'group', first.plan, scope)
  expect(thicker.controlled).toMatchObject([{ number: 1, change: 'same' }])
  const wider = draft({ ...input, boreDiameter: 102 }, 'group', first.plan, scope)
  expect(wider.controlled).toMatchObject([{ number: 1, change: 'recheck' }])
})
