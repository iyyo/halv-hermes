import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { balloonCandidates } from '../src/cad-balloon-candidates.ts'
import type { BalloonPlan } from '../src/cad-balloon-contract.ts'
import { balloonScene } from '../src/cad-balloon-scene.ts'
import type { FlangeHoleGroup, FlangeRecipe } from '../src/cad-flange.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, flangeVersion } from '../src/cad-flange-manifest.ts'
import { projectionIndex } from '../src/cad-flange-projections.ts'
import type { InspectionPosition, InspectionSheet } from '../src/cad-inspection-contract.ts'
import { readInspection } from '../src/cad-inspection-read.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'

const drawingId = randomUUID()
const base: FlangeRecipe = {
  units: 'mm', outerDiameter: 200, boreDiameter: 60, thickness: 20,
  holeCount: 4, holeDiameter: 12, pitchDiameter: 160, startAngleDegrees: 0, direction: 'counterclockwise',
}
const g2: FlangeHoleGroup = {
  id: 'g2', holeCount: 4, holeDiameter: 8, pitchDiameter: 110, startAngleDegrees: 0, direction: 'clockwise',
}
const counterbore = { diameter: 16, depth: 5, face: 'back' } as const

async function inspect(recipe: FlangeRecipe, parentId?: string, change?: (index: ReturnType<typeof projectionIndex>) => void) {
  const jobId = randomUUID()
  const flange = flangeVersion.parse({ drawingId, recipe, parentId })
  const drawing = parseLocalDrawing(JSON.stringify(flangeManifest(flange)))
  const inspection = flangeInspection(jobId, flange, drawing)
  const positionViews = projectionIndex(flange.recipe, inspection, new Set(drawing.entities.map(entity => entity.id)))
  change?.(positionViews)
  const dimensions = drawing.entities.flatMap((entity, index) => entity.type === 'linear_dimension' || entity.type === 'angular_dimension'
    ? [{ dimensionId: entity.id, handle: (256 + index).toString(16), value: entity.expected, anchor: [index, index + 1] }]
    : []).reverse()
  const dwg = Buffer.from('flange projection ' + jobId)
  const cadReadback = { schemaVersion: 1, dwgSha256: createHash('sha256').update(dwg).digest('hex'), dimensions }
  const bytes = JSON.stringify({ versionId: jobId, flange, drawing, inspection, positionViews, cadReadback })
  const featureHash = createHash('sha256').update(bytes).digest('hex')
  const folder = await mkdtemp(join(tmpdir(), 'halv-flange-projections-'))
  try {
    const dwgPath = join(folder, 'flange.dwg')
    await writeFile(dwgPath, dwg)
    await writeFile(join(folder, '图纸特性.json'), bytes)
    const sheet = await readInspection({ action: 'inspection-read', sessionId: 'B102', jobId }, {
      read: async () => ({ jobId, flange, dwgPath, summary: '法兰测点投影', featureHash }),
    })
    return { sheet, drawing, parentId: flange.parentId ?? null }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

function positions(sheet: InspectionSheet, dimensionId: string) {
  const item = sheet.characteristics.find(row => row.dimensionId === dimensionId)
  if (!item) throw new Error('缺少检验特性 ' + dimensionId)
  return item.positions
}

it('清单摘要有效时也拒绝串用同径另一孔的投影', async () => {
  await expect(inspect(base, undefined, (index) => {
    const first = index[drawingId + '/holeDiameter/hole-0-of-1']
    const opposite = index[drawingId + '/holeDiameter/hole-1-of-2']
    if (!first || !opposite) throw new Error('缺少对径孔')
    first.projections = opposite.projections
  })).rejects.toThrow('跨视图关联与图版不匹配')
})

function point(sheet: InspectionSheet, dimensionId: string, holeId = 'g2-hole-0-of-1') {
  const found = positions(sheet, dimensionId).find(row => row.holeId === holeId)
  if (!found) throw new Error('缺少测点 ' + dimensionId + '/' + holeId)
  return found
}

function checkCut(position: InspectionPosition, circle: string, cut: 'axis' | 'offset' | 'missed') {
  const links = position.projections ?? []
  expect(links.filter(link => link.kind === 'end')).toEqual([
    { viewId: 'end-view', name: '端视图', kind: 'end', entityIds: [circle] },
  ])
  const sections = links.filter(link => link.viewId === 'section-aa')
  if (cut === 'missed') {
    expect(position.sectionMissed).toBe(true)
    expect(sections).toEqual([])
    return
  }
  expect(position.sectionMissed).toBeUndefined()
  expect(sections).toMatchObject([{ name: 'A-A 全剖', kind: cut }])
  const ids = sections[0]?.entityIds ?? []
  expect(ids.some(id => id.includes('hatch'))).toBe(true)
  expect(ids.some(id => id.includes('detail'))).toBe(false)
  const axes = ids.filter(id => id.includes('section-axis-hole-'))
  expect(axes).toEqual(cut === 'axis' ? [position.holeId?.replace('hole-', 'section-axis-hole-')] : [])
}

it.each([5, 6])('主组 %i 孔仅首孔和存在的对面孔过轴', async (holeCount) => {
  const { sheet } = await inspect({ ...base, holeCount, startAngleDegrees: 17 })
  const holes = positions(sheet, 'hole-dimension')
  expect(holes).toHaveLength(holeCount)
  const hits = holeCount === 5 ? ['hole-0-of-1'] : ['hole-0-of-1', 'hole-1-of-2']
  expect(holes.filter(row => !row.sectionMissed).map(row => row.holeId)).toEqual(hits)
  for (const hole of holes) {
    if (!hole.holeId) throw new Error('主组测点缺少孔 ID')
    checkCut(hole, hole.holeId, hits.includes(hole.holeId) ? 'axis' : 'missed')
    expect(hole.projections?.some(link => link.kind === 'detail')).toBe(false)
  }
})

it('G2 与主组孔径及分度圆相同，错角后端视圆和剖切状态按所属孔组区分', async () => {
  const group = { ...g2, pitchDiameter: 160, holeDiameter: 12, startAngleDegrees: 45 }
  const { sheet } = await inspect({ ...base, additionalGroups: [group] })
  checkCut(point(sheet, 'hole-dimension', 'hole-0-of-1'), 'hole-0-of-1', 'axis')
  const holes = positions(sheet, 'g2-hole-dimension')
  expect(holes).toHaveLength(4)
  for (const hole of holes) {
    if (!hole.holeId?.startsWith('g2-hole-')) throw new Error('G2 测点串组')
    checkCut(hole, hole.holeId, 'missed')
  }
})

it('圆柱沉孔偏心 6 mm 只切到大径，未剖到的孔仍引用同一孔轴详图', async () => {
  const group = { ...g2, counterbore, startAngleDegrees: Math.asin(6 / 55) * 180 / Math.PI }
  const { sheet } = await inspect({ ...base, additionalGroups: [group] })
  const pilot = point(sheet, 'g2-hole-dimension')
  const mouth = point(sheet, 'g2-counterbore-diameter-dimension')
  const depth = point(sheet, 'g2-counterbore-depth-dimension')
  const missed = point(sheet, 'g2-counterbore-diameter-dimension', 'g2-hole-1-of-4')
  checkCut(pilot, 'g2-hole-0-of-1', 'missed')
  checkCut(mouth, 'g2-counterbore-hole-0-of-1', 'offset')
  checkCut(depth, 'g2-counterbore-hole-0-of-1', 'offset')
  checkCut(missed, 'g2-counterbore-hole-1-of-4', 'missed')
  const detail = mouth.projections?.find(link => link.kind === 'detail')
  expect(detail?.viewId).toBe('g2-detail')
  expect(detail?.entityIds).toEqual(expect.arrayContaining([
    'g2-detail-left-section', 'g2-detail-right-section', 'g2-detail-axis',
  ]))
  for (const target of [pilot, depth, missed]) {
    expect(target.projections?.filter(link => link.kind === 'detail')).toEqual([detail])
  }
})

it.each(['small', 'large'] as const)('锥销孔以 %s 为基准，偏心 4.25 mm 只剖到大端实体', async (datum) => {
  const taperPin = { datum, ratio: 20, face: 'front', specification: '按图' } as const
  const group = { ...g2, holeDiameter: datum === 'small' ? 8 : 9, taperPin,
    startAngleDegrees: Math.asin(4.25 / 55) * 180 / Math.PI }
  const { sheet } = await inspect({ ...base, additionalGroups: [group] })
  const nominal = point(sheet, 'g2-hole-dimension')
  const other = point(sheet, 'g2-taper-other-dimension')
  const [small, large] = datum === 'small' ? [nominal, other] as const : [other, nominal] as const
  checkCut(small, 'g2-hole-0-of-1', 'missed')
  checkCut(large, 'g2-taper-pin-hole-0-of-1', 'offset')
})

it('G2 孔数翻倍保留原角位测点 ID、投影和气泡号，新孔单独分配', async () => {
  const original = await inspect({ ...base, additionalGroups: [g2] })
  const source = { ...original, scene: balloonScene(original.drawing, original.sheet) }
  const before = balloonCandidates(source, 'hole')
  expect(before.issues).toEqual([])
  const plan: BalloonPlan = { jobId: original.sheet.versionId, revision: 1, operation: '钻孔', mode: 'hole',
    rows: before.candidates.map(({ key, number, signature }) => ({ key, number, signature, center: null, locked: false, retired: false })) }
  const next = await inspect({ ...base, additionalGroups: [{ ...g2, holeCount: 8 }] }, plan.jobId)
  const after = balloonCandidates({ ...next, scene: balloonScene(next.drawing, next.sheet) }, 'hole', plan)
  expect(after.issues).toEqual([])
  expect(after.retired).toEqual([])
  const previous = before.candidates.filter(row => row.item.dimensionId === 'g2-hole-dimension')
  const revised = after.candidates.filter(row => row.item.dimensionId === 'g2-hole-dimension')
  expect(previous).toHaveLength(4)
  expect(revised).toHaveLength(8)
  expect(new Set(revised.map(row => row.number)).size).toBe(8)
  expect(revised.filter(row => row.change === 'new')).toHaveLength(4)
  for (const row of previous) {
    const retained = revised.find(candidate => candidate.key === row.key)
    expect(retained?.number).toBe(row.number)
    expect(retained?.change).toBe('same')
    expect(retained?.positions.map(position => position.id)).toEqual(row.positions.map(position => position.id))
    expect(retained?.positions[0]?.projections).toEqual(row.positions[0]?.projections)
  }
  checkCut(point(next.sheet, 'g2-hole-dimension'), 'g2-hole-0-of-1', 'axis')
  checkCut(point(next.sheet, 'g2-hole-dimension', 'g2-hole-1-of-8'), 'g2-hole-1-of-8', 'missed')
})
