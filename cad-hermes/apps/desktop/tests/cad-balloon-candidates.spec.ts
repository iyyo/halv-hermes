import { expect, it } from 'vitest'
import { balloonCandidates } from '../src/cad-balloon-candidates.ts'
import {
  balloonCandidate, balloonPlan, type BalloonMode, type BalloonPlan, type BalloonSource,
} from '../src/cad-balloon-contract.ts'
import { flangeBatches, flangeInstanceId } from '../src/cad-flange.ts'
import type { InspectionItem, InspectionPosition } from '../src/cad-inspection-contract.ts'

const drawingId = '9e598f61-8956-4733-803e-9518fe03b5a8'
const second = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
const third = 'cdeddb38-26aa-4d32-a3b2-4144faf30cd4'
const fourth = '1953f872-7adc-48be-bbd7-5aea7019a556'
const diameter: InspectionItem = {
  id: drawingId + '/holeDiameter', name: '通孔直径', featureId: 'holes', dimensionId: 'hole-dimension',
  nominal: 18, statement: '孔径 Ø18 mm', unit: 'mm', reference: false, designation: null,
  lowerLimit: null, upperLimit: null, toleranceSource: null, review: '待工程复核',
  source: { path: 'flange.recipe.holeDiameter', original: null, status: '待核对原始要求' },
  views: ['端视图', 'A-A 剖视图'], readback: { handle: 'A1', value: 18, anchor: [75, -178] }, positions: [],
}

function holes(holeCount = 4, pitchDiameter = 150) {
  const batches = flangeBatches({
    units: 'mm', outerDiameter: 200, boreDiameter: 80, pitchDiameter, holeDiameter: 18,
    holeCount, startAngleDegrees: 0, direction: 'counterclockwise',
  }, 1994)
  const batch = batches.find(row => row.id === 'holes')
  if (!batch) throw new Error('缺少孔组')
  const positions = batch.operations.map((circle, i): InspectionPosition => {
    if (circle.type !== 'circle') throw new Error('孔实例应为圆')
    const holeId = flangeInstanceId(i, holeCount)
    return { id: diameter.id + '/' + holeId, holeId, instanceId: holeId, label: '通孔 ' + String(i + 1), center: [...circle.center] }
  })
  return { ...diameter, positions }
}

function source(characteristics: InspectionItem[], versionId = drawingId, parentId: string | null = null): BalloonSource {
  return {
    parentId, sheet: { drawingId, versionId, part: 'flange', ruleVersion: 'flange-section/1', characteristics },
    scene: {
      box: { left: -200, right: 200, bottom: -320, top: 180 }, radius: 5, paths: [], texts: [], obstacles: [],
      anchors: { 'hole-dimension': [10, 20], 'thread-note': [40, 60] },
    },
  }
}

function saved(input: BalloonSource, mode: BalloonMode, previous?: BalloonPlan) {
  const { candidates, retired, issues } = balloonCandidates(input, mode, previous)
  expect(issues).toEqual([])
  const rows = candidates.map((candidate) => {
    const { key, number, signature } = balloonCandidate.parse(candidate)
    return { key, number, signature, locked: true, center: [number, -30], retired: false }
  })
  return balloonPlan.parse({ jobId: input.sheet.versionId, revision: 1, mode, operation: '精加工', rows: [...rows, ...retired] })
}

it('merges repeated projections and prefers the verified dimension anchor over text placement', () => {
  const item = holes()
  const end = { ...item, views: ['端视图'], readback: null, positions: item.positions.slice(0, 2) }
  const section = { ...item, views: ['A-A 剖视图'], dimensionId: 'section-diameter' }
  const draft = balloonCandidates(source([end, section, section]), 'group')
  expect(draft.issues).toEqual([])
  expect(draft.candidates).toHaveLength(1)
  expect(draft.candidates[0]).toMatchObject({
    anchor: [75, -178], number: 1, change: 'initial', positions: item.positions,
    item: { views: item.views, dimensionId: 'section-diameter' },
  })
  expect(balloonCandidates(source([end]), 'group').candidates[0]?.anchor).toEqual([10, 20])
})

it('splits only hole instances, keeping pitch shared and counterbore requirements distinct', () => {
  const through = holes()
  const pitch = {
    ...diameter, id: drawingId + '/pitchDiameter', name: '分度圆直径', dimensionId: 'pitch-dimension',
    positions: [{ id: 'pitch/group', label: '孔组', instanceId: null }],
  }
  const recesses = ['diameter', 'depth'].map(field => ({
    ...diameter, featureId: 'counterbores', id: drawingId + '/counterbore.' + field,
    dimensionId: 'counterbore-' + field + '-dimension',
    positions: through.positions.map(point => ({
      ...point, id: field + '/' + point.id, instanceId: 'counterbore-' + String(point.holeId),
    })),
  }))
  const input = source([through, pitch, ...recesses])
  const grouped = balloonCandidates(input, 'group').candidates
  expect(grouped).toHaveLength(4)
  expect(grouped.every(row => row.holeId === undefined)).toBe(true)
  const { candidates, issues } = balloonCandidates(input, 'hole')
  expect(issues).toEqual([])
  expect(candidates).toHaveLength(13)
  expect(new Set(candidates.map(row => row.key)).size).toBe(13)
  expect(candidates.filter(row => row.item.id === pitch.id)).toHaveLength(1)
  for (const row of candidates.filter(row => row.item.id !== pitch.id)) {
    expect(row.positions).toHaveLength(1)
    expect(row.holeId).toBe(row.positions[0]?.holeId)
    expect(row.anchor).toEqual(row.positions[0]?.center)
    expect(row.key).toBe(JSON.stringify([row.item.id, row.positions[0]?.holeId]))
  }
})

it('retains several points on one hole and does not split unrelated instances without a hole ID', () => {
  const item = holes(2)
  const points = item.positions.flatMap(point => [point, { ...point, id: point.id + '/second' }])
  const grouped = { ...item, id: 'common', positions: points.map(point => ({ ...point, holeId: undefined })) }
  const result = balloonCandidates(source([{ ...item, positions: points }, grouped]), 'hole')
  expect(result.issues).toEqual([])
  expect(result.candidates.map(row => row.positions.length)).toEqual([2, 2, 4])
  expect(result.candidates[0]?.anchor).toEqual([75, 0])
  expect(result.candidates[2]?.anchor).toEqual([75, -178])
})

it('keeps both square measurements together, excludes reference length and anchors a text-only pitch', () => {
  const square = {
    ...diameter, id: 'square/side', featureId: 'square', name: '方头对边',
    positions: [0, 90].map(angleDegrees => ({
      id: 'square/' + String(angleDegrees), angleDegrees, label: '对边 ' + String(angleDegrees), instanceId: 'square',
    })),
  }
  const pitch = {
    ...diameter, id: 'thread/pitch', name: '螺距', featureId: 'thread', dimensionId: 'thread-note',
    readback: null, positions: [{ id: 'pitch', label: '螺距', instanceId: 'thread' }],
  }
  const input = source([square, { ...diameter, id: 'total-length', reference: true }, pitch])
  input.sheet.part = 'stem'
  const result = balloonCandidates(input, 'hole')
  expect(result.issues).toEqual([])
  expect(result.candidates).toHaveLength(2)
  expect(result.candidates[0]?.positions).toEqual(square.positions)
  expect(result.candidates[1]).toMatchObject({ anchor: [40, 60], item: { readback: null } })
  const plan = saved(input, 'hole')
  for (const point of square.positions) point.angleDegrees += 10
  expect(balloonCandidates(input, 'hole', plan).candidates.map(row => row.change)).toEqual(['recheck', 'same'])
})

it('preserves common holes, retires deletions and reactivates their own numbers only for recheck', () => {
  const four = saved(source([holes(4)]), 'hole')
  const reduced = source([holes(2)], second, drawingId)
  const two = saved(reduced, 'hole', four)
  expect(two.rows.filter(row => row.retired)).toEqual([1, 3].map(i => ({ ...four.rows[i], retired: true })))
  const expanded = source([holes(6)], third, second)
  const six = saved(expanded, 'hole', two)
  const delta = balloonCandidates(expanded, 'hole', two)
  expect(delta.candidates.map(row => [row.number, row.change])).toEqual([
    [1, 'same'], [3, 'same'], [5, 'new'], [6, 'new'], [7, 'new'], [8, 'new'],
  ])
  expect(delta.retired).toEqual(two.rows.filter(row => row.retired))
  const restored = source([holes(4)], fourth, third)
  const back = balloonCandidates(restored, 'hole', six)
  expect(back.candidates.map(row => [row.number, row.change])).toEqual([
    [1, 'same'], [2, 'recheck'], [3, 'same'], [4, 'recheck'],
  ])
  expect(back.retired.map(row => row.number)).toEqual([5, 6, 7, 8])
  expect(saved(restored, 'hole', six).rows).toHaveLength(8)
  expect(four.rows.every(row => !row.retired)).toBe(true)
})

it('ignores view order, display ordinals, handles and dimension movement, but tracks the inspected geometry', () => {
  const item = holes()
  const before = source([item])
  const group = saved(before, 'group')
  const perHole = saved(before, 'hole')
  const redrawn: InspectionItem = {
    ...item, views: item.views.toReversed(), readback: { value: 18 + 1e-10, handle: '9B', anchor: [21, 26] },
    positions: item.positions.toReversed().map(point => ({ ...point, label: '重新标号' })),
  }
  const after = source([redrawn], second, drawingId)
  expect(balloonCandidates(after, 'group', group).candidates[0]).toMatchObject({ change: 'same', anchor: [21, 26] })
  expect(balloonCandidates(after, 'hole', perHole).candidates.every(row => row.change === 'same')).toBe(true)
  const moved = source([holes(4, 154)], second, drawingId)
  expect(balloonCandidates(moved, 'hole', perHole).candidates.every(row => row.change === 'recheck')).toBe(true)
  expect(balloonCandidates(source([holes(8)], second, drawingId), 'group', group).candidates[0]?.change).toBe('recheck')
})

it.each([
  { nominal: 20 }, { designation: 'H7' }, { lowerLimit: 17.998 }, { upperLimit: 18.02 },
  { toleranceSource: '新表版次' }, { statement: '从背面起算' },
])('flags a design change %o without renumbering', (change) => {
  const prior = saved(source([holes()]), 'group')
  const next = source([{ ...holes(), ...change }], second, drawingId)
  expect(balloonCandidates(next, 'group', prior).candidates[0]).toMatchObject({ number: 1, change: 'recheck' })
})

it('isolates other versions and modes, distinguishes empty plans and flags ambiguous numbering', () => {
  const input = source([holes()])
  const plan = saved(input, 'hole')
  const empty = { ...plan, revision: 0, rows: [] }
  expect(balloonCandidates(input, 'hole', empty).candidates.every(row => row.change === 'initial')).toBe(true)
  expect(balloonCandidates(input, 'hole', plan).candidates.every(row => row.change === 'same')).toBe(true)
  expect(balloonCandidates(input, 'group', plan).issues.join()).toContain('模式')
  const other = balloonCandidates(source([holes()], third, second), 'hole', plan)
  expect(other.issues.join()).toContain('图版')
  expect(other.retired).toEqual([])
  const duplicate = { ...plan, rows: plan.rows.map(row => ({ ...row, number: 1 })) }
  expect(balloonCandidates(input, 'hole', duplicate).issues.join()).toContain('重号')
})

it('uses a free number within the contract at the upper boundary and never takes a retired number', () => {
  const input = source([holes(2)])
  const plan = saved(input, 'hole')
  const prior = { ...plan, rows: plan.rows.map((row, i) => ({
    ...row, key: 'removed-' + row.key, number: i === 0 ? 1 : 999999, retired: true,
  })) }
  expect(saved(input, 'hole', prior).rows.map(row => row.number)).toEqual([2, 3, 1, 999999])
})

it('reports conflicting view requirements and keeps missing geometry unanchored', () => {
  const item = holes(1)
  const conflict = { ...item, nominal: 21 }
  expect(balloonCandidates(source([item, conflict]), 'group').issues.join()).toContain('人工确认')
  const missing = { ...item, positions: item.positions.map(point => ({ ...point, center: undefined })) }
  const draft = balloonCandidates(source([missing]), 'hole')
  expect(draft.candidates[0]?.anchor).toBeNull()
  expect(draft.issues).toEqual([])
  const text = { ...item, readback: null, dimensionId: 'missing' }
  expect(balloonCandidates(source([text]), 'group').candidates[0]?.anchor).toBeNull()
  expect(balloonCandidates(source([diameter]), 'group').candidates[0]?.positions).toEqual([])
})
