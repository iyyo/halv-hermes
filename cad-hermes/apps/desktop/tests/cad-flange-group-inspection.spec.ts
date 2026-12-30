import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { balloonCandidates } from '../src/cad-balloon-candidates.ts'
import type { BalloonPlan } from '../src/cad-balloon-contract.ts'
import { balloonScene } from '../src/cad-balloon-scene.ts'
import { flangeInstanceId, type FlangeHoleGroup, type FlangeRecipe } from '../src/cad-flange.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, flangeVersion } from '../src/cad-flange-manifest.ts'
import { readInspection } from '../src/cad-inspection-read.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'

const drawingId = randomUUID()
const blindHole = { face: 'back', depth: 8, tipDepth: 2, original: '背面盲孔' } as const
const second: FlangeHoleGroup = {
  id: 'g2', holeCount: 6, holeDiameter: 8, pitchDiameter: 110, startAngleDegrees: 30, direction: 'clockwise', blindHole,
}
const base: FlangeRecipe = {
  units: 'mm', outerDiameter: 200, boreDiameter: 60, thickness: 20, holeCount: 4, holeDiameter: 12,
  pitchDiameter: 160, startAngleDegrees: 0, direction: 'counterclockwise', additionalGroups: [second],
}

const bore = { diameter: 16, depth: 5, face: 'back' } as const
const sink = { diameter: 16, angleDegrees: 90, face: 'front', original: '正面锥形沉孔 Ø16×90°' } as const
const throughGroup = { ...second, startAngleDegrees: 2, blindHole: undefined }

function make(recipe = base, parentId?: string) {
  const jobId = randomUUID()
  const flange = flangeVersion.parse({ drawingId, recipe, parentId })
  const drawing = parseLocalDrawing(JSON.stringify(flangeManifest(flange)))
  drawing.entities.reverse()
  const inspection = flangeInspection(jobId, flange, drawing)
  return { jobId, flange, drawing, inspection }
}

async function read({ jobId, flange, drawing, inspection }: ReturnType<typeof make>, trusted = true) {
  const folder = await mkdtemp(join(tmpdir(), 'halv-group-inspection-'))
  try {
    const dwgPath = join(folder, 'B102.dwg')
    const dwg = Buffer.from('B102 groups fixture')
    const dimensions = drawing.entities.flatMap((item, index) => item.type === 'linear_dimension' || item.type === 'angular_dimension'
      ? [{ dimensionId: item.id, handle: (256 + index).toString(16), value: item.expected, anchor: [index, index + 1] }]
      : []).reverse()
    const cadReadback = { schemaVersion: 1, dwgSha256: createHash('sha256').update(dwg).digest('hex'), dimensions }
    const bytes = JSON.stringify({ versionId: jobId, flange, drawing, inspection, cadReadback })
    const featureHash = createHash('sha256').update(bytes).digest('hex')
    await writeFile(dwgPath, dwg)
    await writeFile(join(folder, '图纸特性.json'), bytes)
    const sheet = await readInspection({ action: 'inspection-read', sessionId: 'B102', jobId }, {
      read: async () => ({ jobId, flange, dwgPath, summary: '多组法兰', ...(trusted && { featureHash }) }),
    })
    return { sheet, parentId: flange.parentId ?? null, scene: balloonScene(drawing, sheet) }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

it('主组保留旧 ID，背面盲孔按顺时针逐孔映射三个特性，分度圆只取一个组测点', async () => {
  const files = make()
  const { features, instances, characteristics } = files.inspection
  expect(features).toContainEqual(expect.objectContaining({ id: 'g2-holes', count: 6, face: 'back',
    direction: 'clockwise', startAngleDegrees: 30, intervalDegrees: 60, depth: 8, tipDepth: 2 }))
  expect(instances.filter(row => row.featureId === 'holes').map(row => row.id)).toEqual(
    Array.from({ length: 4 }, (_, i) => flangeInstanceId(i, 4)))
  expect(characteristics.find(item => item.dimensionId === 'hole-dimension')?.id).toBe(drawingId + '/holeDiameter')
  const source = await read(files)
  const { scene } = source
  expect(scene.paths.filter(p => p.layer === 'HOLES_REAR' && !p.d.endsWith(' Z'))).toHaveLength(6)
  expect(scene.texts.map(row => row.text)).toEqual(expect.arrayContaining(['4×Ø12', '6×Ø8', 'PCD Ø110', 'PCD Ø160']))
  const split = balloonCandidates(source, 'hole')
  expect(split.issues).toEqual([])
  const group = balloonCandidates(source, 'group').candidates.filter(row => row.item.featureId === 'g2-holes')
  expect(group).toHaveLength(4)
  for (const row of group) expect(row.anchor).toEqual(row.item.readback?.anchor)
  const pitch = split.candidates.filter(row => row.item.dimensionId === 'g2-pitch-dimension')
  expect(pitch).toHaveLength(1)
  expect(pitch[0]?.positions).toMatchObject([{ id: drawingId + '/g2/pitchDiameter/group', instanceId: null }])
  for (const parameter of ['holeDiameter', 'blindHole.depth', 'blindHole.tipDepth']) {
    const id = drawingId + '/g2/' + parameter
    const rows = split.candidates.filter(row => row.item.id === id)
    expect(rows).toHaveLength(6)
    for (const [i, row] of rows.entries()) {
      const holeId = 'g2-' + flangeInstanceId(i, 6)
      const angle = (30 - i * 60) * Math.PI / 180
      expect(row.key).toBe(JSON.stringify([id, holeId]))
      expect(row.anchor?.[0]).toBeCloseTo(55 * Math.cos(angle))
      expect(row.anchor?.[1]).toBeCloseTo(55 * Math.sin(angle))
      expect(row.positions).toMatchObject([{ id: id + '/' + holeId, holeId, instanceId: holeId, label: 'G2 盲孔 ' + String(i + 1) }])
      expect(row.item.source.original).toBe(blindHole.original)
    }
  }
})

it('同分度圆错角通孔与平底盲孔分开编号，换序和孔数翻倍保留原角位气泡', async () => {
  const through = { ...second, id: 'g8', startAngleDegrees: 0, blindHole: undefined }
  const flat = { ...second, startAngleDegrees: 15, blindHole: { ...blindHole, face: 'front', tipDepth: 0 } } as const
  const files = make({ ...base, additionalGroups: [through, flat] })
  const source = await read(files)
  expect(source.scene.paths.filter(row => row.layer === 'HOLES_EXTRA')).toHaveLength(12)
  expect(source.scene.anchors['g2-blind-tip-depth-dimension']).toBeUndefined()
  const original = balloonCandidates(source, 'hole').candidates
  const plan: BalloonPlan = { jobId: files.jobId, revision: 1, operation: '钻孔', mode: 'hole',
    rows: original.map(({ key, number, signature }) => ({ key, number, signature, center: null, locked: false, retired: false })) }
  const next = make({ ...base, additionalGroups: [flat, { ...through, holeCount: 12 }] }, files.jobId)
  const revised = balloonCandidates(await read(next), 'hole', plan)
  expect(revised.retired).toEqual([])
  for (const row of original) {
    const current = revised.candidates.find(item => item.key === row.key)
    expect(current?.number).toBe(row.number)
    expect(current?.change).toBe('same')
  }
  expect(revised.candidates.filter(item => item.change === 'new')).toHaveLength(6)
})

it('纯端视图按组绑定同径分度圆的回读句柄，孔位置独立', async () => {
  const through = { ...second, holeCount: 4, pitchDiameter: 160, blindHole: undefined }
  const source = await read(make({ ...base, thickness: undefined, additionalGroups: [through] }))
  const rows = balloonCandidates(source, 'hole').candidates
  const pitches = rows.filter(row => row.item.dimensionId.endsWith('pitch-dimension'))
  expect(pitches).toHaveLength(2)
  expect(new Set(pitches.map(row => row.item.readback?.handle)).size).toBe(2)
  expect(rows.filter(row => row.item.dimensionId === 'g2-hole-dimension').map(row => row.positions[0]?.label))
    .toEqual(['G2 通孔 1', 'G2 通孔 2', 'G2 通孔 3', 'G2 通孔 4'])
})

it.each(['front', 'back'] as const)('拒绝 %s 局部剖面反向量深及首孔尺寸错位', (face) => {
  const { jobId, flange, drawing } = make({ ...base, additionalGroups: [{ ...second, blindHole: { ...blindHole, face } }] })
  const depth = drawing.entities.find(item => item.id === 'g2-blind-depth-dimension')
  const hole = drawing.entities.find(item => item.id === 'g2-hole-dimension')
  if (depth?.type !== 'linear_dimension' || hole?.type !== 'linear_dimension') throw new Error('缺少尺寸')
  expect(depth.end[1] - depth.start[1]).toBe(face === 'front' ? 8 : -8)
  const end = depth.end[1]
  depth.end[1] = depth.start[1] * 2 - end
  expect(() => flangeInspection(jobId, flange, drawing)).toThrow(/不匹配/u)
  depth.end[1] = end
  hole.start[0] += 1
  hole.end[0] += 1
  expect(() => flangeInspection(jobId, flange, drawing)).toThrow(/不匹配/u)
})

it.each(['g2-detail-section', 'g2-detail-hatch', 'g2-detail-axis', 'g2-blind-note', 'g2-pitch-circle',
  'g2-hole-dimension', 'g2-pitch-dimension', 'g2-section-axis-hole-0-of-1'])('拒绝缺失图元 %s', (id) => {
  const files = make({ ...base, additionalGroups: [{ ...second, startAngleDegrees: 0 }] })
  const { drawing, jobId, flange } = files
  expect(drawing.entities.some(row => row.id === id)).toBe(true)
  drawing.entities = drawing.entities.filter(row => row.id !== id)
  expect(() => flangeInspection(jobId, flange, drawing)).toThrow(/不匹配/u)
})

it('拒绝无可信报告、跨组测点和要求串孔', async () => {
  const files = make()
  await expect(read(files, false)).rejects.toThrow(/回读报告/u)
  const item = files.inspection.characteristics.find(row => row.dimensionId === 'g2-hole-dimension')!
  item.positions[0]!.instanceId = 'hole-0-of-1'
  await expect(read(files)).rejects.toThrow(/孔位/u)
  files.drawing.requirements!.find(row => row.id === 'g2-hole')!.entities.push('hole-0-of-1')
  expect(() => flangeInspection(files.jobId, files.flange, files.drawing)).toThrow(/不匹配/u)
})

it.each([
  { kind: 'counterbore', group: { ...throughGroup, counterbore: bore }, layer: 'RECESS_REAR',
    note: 'G2  6×通孔 Ø8 背面圆柱沉孔 Ø16 深5', field: 'depth', label: '圆柱沉孔', value: 5 },
  { kind: 'countersink', group: { ...throughGroup, countersink: sink }, layer: 'RECESS_EXTRA',
    note: 'G2  6×通孔 Ø8 正面锥形沉孔 Ø16×90°', field: 'angleDegrees', label: '锥形沉孔', value: 90 },
])('附加组 $kind 孔轴详图、原生尺寸与逐孔气泡绑定同组通孔', async ({ kind, group, layer, note, field, label, value }) => {
  const files = make({ ...base, additionalGroups: [group] })
  const source = await read(files)
  const { scene } = source
  const prefix = 'g2-' + kind
  const featureId = prefix + 's'
  const angular = kind === 'countersink'
  const feature = files.inspection.features.find(row => row.id === featureId)
  expect(feature).toMatchObject({ count: 6, face: angular ? 'front' : 'back' })
  if (angular) expect(feature).toMatchObject({ angleDegrees: 90, derivedDepth: 4 })
  expect(scene.texts.map(row => row.text)).toEqual(expect.arrayContaining([note, '6×Ø8', 'Ø16']))
  const mouths = scene.paths.filter(row => row.layer === layer)
  expect(mouths).toHaveLength(6)
  expect(mouths.every(row => row.d.endsWith(' Z') === angular)).toBe(true)
  const split = balloonCandidates(source, 'hole')
  expect(split.issues).toEqual([])
  const grouped = balloonCandidates(source, 'group').candidates.filter(row => row.item.featureId === featureId)
  expect(grouped).toHaveLength(2)
  for (const row of grouped) {
    const diameter = row.item.dimensionId === prefix + '-diameter-dimension'
    const parameter = kind + '.' + (diameter ? 'diameter' : field)
    const id = drawingId + '/g2/' + parameter
    expect(row.item).toMatchObject({ id, unit: angular && !diameter ? '°' : 'mm',
      source: { path: 'flange.recipe.additionalGroups.0.' + parameter, original: angular ? sink.original : null },
      readback: { value: diameter ? 16 : value } })
    expect(row.anchor).toEqual(row.item.readback?.anchor)
    expect(scene.anchors[row.item.dimensionId]).toEqual(row.anchor)
    const points = split.candidates.filter(candidate => candidate.item.id === id)
    expect(points).toHaveLength(6)
    for (const [index, candidate] of points.entries()) {
      const suffix = flangeInstanceId(index, 6)
      const holeId = 'g2-' + suffix
      const instanceId = prefix + '-' + suffix
      const hole = files.inspection.instances.find(item => item.id === holeId)
      const mouth = files.inspection.instances.find(item => item.id === instanceId)
      expect(mouth).toMatchObject({ featureId, throughHoleId: holeId, center: hole?.center, radius: 8 })
      expect(mouth?.sectionEntityIds).toEqual(expect.arrayContaining(['g2-detail-left-section', 'g2-detail-left-hatch',
        'g2-detail-right-section', 'g2-detail-right-hatch', 'g2-detail-axis']))
      expect(candidate.key).toBe(JSON.stringify([id, holeId]))
      expect(candidate.anchor).toEqual(hole?.center)
      expect(candidate.positions).toMatchObject([{ instanceId, holeId, id: id + '/' + instanceId,
        label: 'G2 ' + label + ' ' + String(index + 1) }])
    }
  }
})

it('附加组两种沉孔同图换序后继承编号，仅改角度的测点复验', async () => {
  const cylinder = { ...throughGroup, counterbore: bore }
  const cone = { ...throughGroup, id: 'g7', startAngleDegrees: 32, countersink: sink }
  const files = make({ ...base, additionalGroups: [cylinder, cone] })
  const original = balloonCandidates(await read(files), 'hole').candidates
  const plan: BalloonPlan = { jobId: files.jobId, revision: 1, operation: '沉孔', mode: 'hole',
    rows: original.map(({ key, number, signature }) => ({ key, number, signature, center: null, locked: false, retired: false })) }
  const next = make({ ...base, additionalGroups: [
    { ...cone, countersink: { ...sink, angleDegrees: 82 } }, cylinder,
  ] }, files.jobId)
  const revised = balloonCandidates(await read(next), 'hole', plan)
  expect(revised.issues).toEqual([])
  expect(revised.retired).toEqual([])
  expect(revised.candidates.map(row => [row.key, row.number])).toEqual(original.map(row => [row.key, row.number]))
  const changed = revised.candidates.filter(row => row.change !== 'same')
  expect(changed).toHaveLength(6)
  for (const row of changed) {
    expect(row.change).toBe('recheck')
    expect(row.item.id).toBe(drawingId + '/g7/countersink.angleDegrees')
    expect(row.positions[0]?.holeId).toMatch(/^g7-hole-/u)
  }
})

it('主组和附加组同角度分别回读，附加组角度拒绝串用主组通孔或标注', async () => {
  const files = make({ ...base, countersink: sink, additionalGroups: [{ ...throughGroup, countersink: sink }] })
  const source = await read(files)
  const angles = source.sheet.characteristics.filter(row => row.unit === '°')
  expect(angles.map(row => row.id)).toEqual([drawingId + '/countersink.angleDegrees', drawingId + '/g2/countersink.angleDegrees'])
  expect(angles.map(row => row.positions.length)).toEqual([4, 6])
  expect(new Set(angles.map(row => row.readback?.handle)).size).toBe(2)
  const mouth = files.inspection.instances.find(row => row.id === 'g2-countersink-hole-0-of-1')!
  mouth.throughHoleId = 'hole-0-of-1'
  await expect(read(files)).rejects.toThrow(/孔位/u)
  const requirement = files.drawing.requirements!.find(row => row.id === 'g2-countersink-angle')!
  requirement.entities = requirement.entities.map(id => id === 'g2-countersink-angle-dimension' ? 'countersink-angle-dimension' : id)
  expect(() => flangeInspection(files.jobId, files.flange, files.drawing)).toThrow(/不匹配/u)
})

it.each(['g2-detail-left-section', 'g2-detail-right-hatch', 'g2-detail-axis', 'g2-counterbore-note',
  'g2-counterbore-depth-dimension', 'g2-counterbore-hole-0-of-1'])('拒绝附加沉孔缺失 %s', (id) => {
  const { jobId, flange, drawing } = make({ ...base, additionalGroups: [{ ...throughGroup, counterbore: bore }] })
  expect(drawing.entities.some(item => item.id === id)).toBe(true)
  drawing.entities = drawing.entities.filter(item => item.id !== id)
  expect(() => flangeInspection(jobId, flange, drawing)).toThrow(/不匹配/u)
})
