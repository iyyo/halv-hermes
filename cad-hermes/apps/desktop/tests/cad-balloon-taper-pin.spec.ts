/** B102 锥销孔的两端直径共用角向孔位，各自绑定原生尺寸。 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { balloonCandidates } from '../src/cad-balloon-candidates.ts'
import type { BalloonPlan } from '../src/cad-balloon-contract.ts'
import { balloonScene } from '../src/cad-balloon-scene.ts'
import { flangeInstanceId } from '../src/cad-flange.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, flangeVersion, type FlangeVersion } from '../src/cad-flange-manifest.ts'
import { readInspection } from '../src/cad-inspection-read.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'

const drawingId = randomUUID()
const pin = { face: 'front', datum: 'small', ratio: 50, specification: '按图', original: '小端 Ø3 锥度1:50' } as const
const recipe = {
  units: 'mm', outerDiameter: 100, boreDiameter: 40, pitchDiameter: 75, holeDiameter: 3,
  holeCount: 2, startAngleDegrees: 0, direction: 'counterclockwise', thickness: 16, taperPin: pin,
} as const
const holes = ['hole-0-of-1', 'hole-1-of-2']
const mouths = holes.map(id => 'taper-pin-' + id)
const ends = ['hole-dimension', 'taper-other-dimension']
const dwg = Buffer.from('B102 taper pin test')
const hash = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')

function fixture(input: FlangeVersion['recipe'] = recipe, parentId?: string) {
  const versionId = randomUUID()
  const flange = flangeVersion.parse({ drawingId, recipe: input, parentId })
  const drawing = parseLocalDrawing(JSON.stringify(flangeManifest(flange)))
  drawing.entities.reverse()
  const inspection = flangeInspection(versionId, flange, drawing)
  const dimensions = drawing.entities.flatMap((item, i) => item.type === 'linear_dimension' || item.type === 'angular_dimension'
    ? [{ dimensionId: item.id, handle: (256 + i).toString(16), value: item.expected, anchor: item.base }] : [])
  const cadReadback = { schemaVersion: 1, dwgSha256: hash(dwg), dimensions }
  return { versionId, flange, drawing, inspection, cadReadback }
}

async function read(data: ReturnType<typeof fixture>, missing = false) {
  const { flange, drawing, versionId: jobId } = data
  const folder = await mkdtemp(join(tmpdir(), 'halv-taper-pin-'))
  try {
    const dwgPath = join(folder, 'S02.dwg')
    const bytes = JSON.stringify(missing ? { ...data, cadReadback: null } : data)
    await writeFile(dwgPath, dwg)
    await writeFile(join(folder, '图纸特性.json'), bytes)
    const sheet = await readInspection({ action: 'inspection-read', sessionId: 'S02', jobId }, {
      read: async () => ({ jobId, summary: '法兰', flange, dwgPath, featureHash: hash(bytes) }),
    })
    return { sheet, scene: balloonScene(drawing, sheet), parentId: flange.parentId ?? null }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

it.each(['front', 'back'] as const)('%s 大端的两种基准均按物理孔分配双直径测点', async (face) => {
  for (const datum of ['small', 'large'] as const) {
    const data = fixture({ ...recipe, taperPin: { ...pin, face, datum } })
    const input = await read(data)
    const grouped = balloonCandidates(input, 'group')
    const split = balloonCandidates(input, 'hole')
    expect(grouped.issues).toEqual([])
    expect(split.issues).toEqual([])
    expect(split.candidates.filter(row => row.item.dimensionId === 'pitch-dimension')).toHaveLength(1)
    const circles = input.scene.paths.filter(path => path.layer === 'TAPER_PIN')
    expect(circles).toHaveLength(2)
    for (const path of circles) expect(path.d.endsWith(' Z')).toBe(face === 'front')
    const note = input.scene.texts.find(item => item.text.includes('锥销孔'))
    expect(note?.text).toContain('锥度1:50 规格按图')
    expect(input.scene.obstacles).toContainEqual(note?.bounds)
    for (const [id, parameter, value, small] of [
      ['hole', 'holeDiameter', 3, datum === 'small'],
      ['taper-other', 'taperPin.otherDiameter', datum === 'small' ? 3.32 : 2.68, datum === 'large'],
    ] as const) {
      const dimensionId = id + '-dimension'
      const raw = data.inspection.characteristics.find(row => row.requirementId === id)
      expect(raw).toMatchObject({ parameter, dimensionId, instanceIds: holes, featureId: 'holes' })
      expect(raw?.entityIds).toEqual(expect.arrayContaining([
        ...holes, ...mouths, 'section-front', 'section-back', 'taper-pin-note', dimensionId,
      ]))
      const row = grouped.candidates.find(candidate => candidate.item.dimensionId === dimensionId)
      expect(row?.item).toMatchObject({
        id: drawingId + '/' + parameter, unit: 'mm', name: small ? '锥销孔小端直径' : '锥销孔大端直径',
        source: { path: 'flange.recipe.' + parameter, original: pin.original },
      })
      expect(row?.item.readback?.value).toBeCloseTo(value, 10)
      expect(row?.anchor).toEqual(row?.item.readback?.anchor)
      const points = split.candidates.filter(candidate => candidate.item.dimensionId === dimensionId)
      expect(points).toHaveLength(2)
      for (const [i, point] of points.entries()) {
        expect(point.positions).toMatchObject([{ holeId: holes[i], label: '锥销孔 ' + String(i + 1) }])
        expect(point.anchor).toEqual(point.positions[0]?.center)
      }
    }
  }
})

it('逐孔增孔保留原孔两端编号，换规格、翻面和切换基准都复验，移除时停用另一端', async () => {
  const input = await read(fixture())
  const { candidates } = balloonCandidates(input, 'hole')
  const plan: BalloonPlan = {
    jobId: input.sheet.versionId, revision: 1, operation: '钻孔', mode: 'hole',
    rows: candidates.map(({ key, number, signature }) => ({ key, number, signature, center: null, locked: false, retired: false })),
  }
  const previous = candidates.filter(row => ends.includes(row.item.dimensionId))
  for (const taperPin of [pin, { ...pin, specification: '图 A' }, { ...pin, face: 'back' }, { ...pin, datum: 'large' }] as const) {
    const next = await read(fixture({ ...recipe, holeCount: 4, taperPin }, plan.jobId))
    const result = balloonCandidates(next, 'hole', plan)
    expect(result.issues).toEqual([])
    for (const { key, number } of previous) {
      expect(result.candidates.find(row => row.key === key)).toMatchObject({
        number, change: taperPin === pin ? 'same' : 'recheck',
      })
    }
    expect(result.candidates.filter(row => row.change === 'new')).toHaveLength(4)
  }
  const through = await read(fixture({ ...recipe, taperPin: undefined }, plan.jobId))
  const restored = balloonCandidates(through, 'hole', plan)
  expect(restored.retired.map(row => row.key)).toEqual(previous.filter(row =>
    row.item.dimensionId === 'taper-other-dimension').map(row => row.key))
})

it('拒绝大端错位、虚实线错误、缺少大端关联及错面尺寸', () => {
  const { versionId, flange, drawing } = fixture({ ...recipe, taperPin: { ...pin, face: 'back' } })
  const inspect = () => flangeInspection(versionId, flange, drawing)
  const layer = drawing.layers?.TAPER_PIN
  if (!layer) throw new Error('缺少大端图层')
  layer.linetype = 'CONTINUOUS'
  expect(inspect).toThrow(/锥销孔/u)
  layer.linetype = 'DASHED'
  for (const id of ['pitch', 'hole', 'taper-other']) {
    const item = drawing.requirements?.find(row => row.id === id)
    if (!item) throw new Error('缺少孔组要求')
    const links = item.entities
    item.entities = links.filter(ref => !mouths.includes(ref))
    expect(inspect).toThrow(/锥销孔/u)
    item.entities = links
  }
  for (const id of [...mouths, ...ends, 'taper-pin-note']) {
    const entity = drawing.entities.find(row => row.id === id)
    if (!entity) throw new Error('缺少测试图元')
    const saved = { ...entity }
    if (entity.type === 'circle') entity.center = [0, 0]
    if (entity.type === 'linear_dimension') entity.start = [0, 0]
    if (entity.type === 'text') entity.text = '正面大端'
    expect(inspect).toThrow(/锥销孔/u)
    Object.assign(entity, saved)
  }
  expect(inspect).not.toThrow()
})

it('拒绝缺失报告、另一端错读、孔位错绑及通孔混入锥销孔快照', async () => {
  const data = fixture()
  await expect(read(data, true)).rejects.toThrow(/锥销孔.*回读/u)
  const other = data.cadReadback.dimensions.find(row => row.dimensionId === 'taper-other-dimension')
  if (!other) throw new Error('缺少另一端尺寸')
  other.value = 3
  await expect(read(data)).rejects.toThrow(/taper-other-dimension/u)
  const stale = fixture()
  stale.inspection.characteristics.find(row => row.requirementId === 'taper-other')?.positions.reverse()
  await expect(read(stale)).rejects.toThrow(/锥销孔/u)
  const through = fixture({ ...recipe, taperPin: undefined })
  await expect(read({ ...through, inspection: stale.inspection })).rejects.toThrow(/锥销孔/u)
})

const groupPin = { ...pin, ratio: 20, original: 'G2 小端 Ø8 锥度1:20' }
const second = {
  id: 'g2', holeCount: 6, holeDiameter: 8, pitchDiameter: 110, startAngleDegrees: 2,
  direction: 'clockwise', taperPin: groupPin,
} as const
const base = {
  units: 'mm', outerDiameter: 200, boreDiameter: 60, thickness: 20, holeCount: 4,
  holeDiameter: 12, pitchDiameter: 160, startAngleDegrees: 0, direction: 'counterclockwise',
} as const
const groupHoles = Array.from({ length: 6 }, (_, i) => 'g2-' + flangeInstanceId(i, 6))
const groupMouths = groupHoles.map(id => id.replace('g2-', 'g2-taper-pin-'))

it.each([
  { face: 'front', datum: 'small', ratio: 20, large: 9, side: '正面', layer: 'TAPER_EXTRA' },
  { face: 'back', datum: 'small', ratio: 10, large: 10, side: '背面', layer: 'TAPER_REAR' },
  { face: 'back', datum: 'large', ratio: 10, large: 10, side: '背面', layer: 'TAPER_REAR' },
] as const)('G2 $face 大端、$datum 基准按孔轴详图分别回读，共用六个孔位', async ({ face, datum, ratio, large, side, layer }) => {
  const smallDatum = datum === 'small'
  const holeDiameter = smallDatum ? 8 : large
  const other = smallDatum ? large : 8
  const taperPin = { ...groupPin, face, datum, ratio }
  const data = fixture({ ...base, additionalGroups: [{ ...second, holeDiameter, taperPin }] })
  const { features, instances, characteristics } = data.inspection
  expect(features.find(row => row.id === 'g2-holes')).toMatchObject({
    name: 'G2 锥销孔组', count: 6, face, datum, ratio, specification: '按图', direction: 'clockwise',
  })
  const groupInstances = instances.filter(row => row.featureId === 'g2-holes')
  expect(groupInstances.map(row => row.id)).toEqual(groupHoles)
  expect(groupInstances.every(row => row.radius === 4)).toBe(true)
  const source = await read(data)
  const grouped = balloonCandidates(source, 'group')
  const split = balloonCandidates(source, 'hole')
  expect(grouped.issues).toEqual([])
  expect(split.issues).toEqual([])
  expect(split.candidates.filter(row => row.item.dimensionId === 'g2-pitch-dimension')).toHaveLength(1)
  const paths = source.scene.paths.filter(path => path.layer === layer)
  expect(paths).toHaveLength(6)
  expect(paths.every(path => path.d.endsWith(' Z') === (face === 'front'))).toBe(true)
  expect(source.scene.texts.map(row => row.text)).toEqual(expect.arrayContaining([
    '4×Ø12', '6×Ø' + String(holeDiameter), 'Ø' + String(other), 'PCD Ø110',
  ]))
  const prefix = 'G2 6×锥销孔 ' + side + '大端 1:' + String(ratio) + ' 按图 '
  for (const [requirementId, parameter, end, value, basis] of [
    ['g2-hole', 'holeDiameter', smallDatum ? '小端' : '大端', holeDiameter, '基准'],
    ['g2-taper-other', 'taperPin.otherDiameter', smallDatum ? '大端' : '小端', other, ''],
  ] as const) {
    const id = drawingId + '/g2/' + parameter
    const dimensionId = requirementId + '-dimension'
    const raw = characteristics.find(row => row.id === id)
    expect(raw).toMatchObject({ parameter, requirementId, dimensionId, viewId: 'g2-detail', instanceIds: groupHoles })
    expect(raw?.entityIds).toEqual(expect.arrayContaining([...groupHoles, ...groupMouths, 'g2-taper-pin-note',
      'g2-detail-left-section', 'g2-detail-left-hatch', 'g2-detail-right-section', 'g2-detail-right-hatch',
      'g2-detail-axis', dimensionId]))
    const row = grouped.candidates.find(candidate => candidate.item.id === id)
    expect(row?.item).toMatchObject({
      featureId: 'g2-holes', name: 'G2 锥销孔' + end + '直径', nominal: value, readback: { value },
      statement: prefix + end + basis + ' Ø' + String(value) + ' mm',
      source: { path: 'flange.recipe.additionalGroups.0.' + parameter, original: groupPin.original },
    })
    expect(row?.anchor).toEqual(row?.item.readback?.anchor)
    expect(source.scene.anchors[dimensionId]).toEqual(row?.anchor)
    const points = split.candidates.filter(candidate => candidate.item.id === id)
    expect(points).toHaveLength(6)
    for (const [i, point] of points.entries()) {
      const holeId = groupHoles[i]
      expect(point.key).toBe(JSON.stringify([id, holeId]))
      expect(point.anchor).toEqual(groupInstances[i]?.center)
      expect(point.positions).toMatchObject([{ instanceId: holeId, holeId, label: 'G2 锥销孔 ' + String(i + 1) }])
    }
  }
})

it.each(['group', 'hole'] as const)('主组和附加组同径换序，%s 模式只复验改动组的两端', async (mode) => {
  const primary = { ...base, holeDiameter: 8, taperPin: { ...groupPin, original: '首组锥销孔' } }
  const third = { ...second, id: 'g3', startAngleDegrees: 17, taperPin: { ...groupPin, original: '第三组锥销孔' } }
  const input = await read(fixture({ ...primary, additionalGroups: [second, third] }))
  const otherEnds = input.sheet.characteristics.filter(row => row.dimensionId.endsWith('taper-other-dimension'))
  expect(otherEnds.map(row => row.source.original)).toEqual(['首组锥销孔', groupPin.original, '第三组锥销孔'])
  expect(new Set(otherEnds.map(row => row.readback?.handle)).size).toBe(3)
  const { candidates } = balloonCandidates(input, mode)
  const plan: BalloonPlan = {
    jobId: input.sheet.versionId, revision: 1, operation: '钻孔', mode,
    rows: candidates.map(({ key, number, signature }) => ({ key, number, signature, center: null, locked: false, retired: false })),
  }
  const revised = { ...second, taperPin: { ...groupPin, face: 'back', ratio: 10 } } as const
  const next = await read(fixture({ ...primary, additionalGroups: [third, revised] }, plan.jobId))
  const result = balloonCandidates(next, mode, plan)
  expect(result.issues).toEqual([])
  expect(result.retired).toEqual([])
  expect(result.candidates.map(row => [row.key, row.number])).toEqual(candidates.map(row => [row.key, row.number]))
  const changed = result.candidates.filter(row => row.change !== 'same')
  expect(changed).toHaveLength(mode === 'hole' ? 12 : 2)
  for (const row of changed) {
    expect(row.change).toBe('recheck')
    expect(row.item.dimensionId).toMatch(/^g2-(?:hole|taper-other)-dimension$/u)
    expect(row.item.source.path).toContain('additionalGroups.1.')
  }
  const through = { ...second, taperPin: undefined }
  const removed = await read(fixture({ ...primary, additionalGroups: [through, third] }, plan.jobId))
  const ordinary = balloonCandidates(removed, mode, plan)
  const other = candidates.filter(row => row.item.dimensionId === 'g2-taper-other-dimension')
  expect(ordinary.retired.map(row => row.key)).toEqual(other.map(row => row.key))
  if (mode === 'group') return
  const more = { ...second, holeCount: 12 }
  const expanded = await read(fixture({ ...primary, additionalGroups: [third, more] }, plan.jobId))
  const rows = balloonCandidates(expanded, mode, plan).candidates
  expect(rows.filter(row => row.change === 'new')).toHaveLength(12)
  for (const { key, number } of candidates) {
    expect(rows.find(row => row.key === key)).toMatchObject({ number, change: 'same' })
  }
})

it('拒绝附加组背面实线、错面直径及大端圆偏心', () => {
  const rear = { ...second, taperPin: { ...groupPin, face: 'back' } } as const
  const { versionId, flange, drawing } = fixture({ ...base, additionalGroups: [rear] })
  const inspect = () => flangeInspection(versionId, flange, drawing)
  const layer = drawing.layers!.TAPER_REAR!
  layer.linetype = 'CONTINUOUS'
  expect(inspect).toThrow(/不匹配/u)
  layer.linetype = 'DASHED'
  const other = drawing.entities.find(row => row.id === 'g2-taper-other-dimension')
  const mouth = drawing.entities.find(row => row.id === groupMouths[0])
  if (other?.type !== 'linear_dimension' || mouth?.type !== 'circle') throw new Error('缺少 G2 大端')
  const start = other.start
  other.start = [start[0], start[1] - 20]
  expect(inspect).toThrow(/不匹配/u)
  other.start = start
  mouth.center = [0, 0]
  expect(inspect).toThrow(/不匹配/u)
})

it('拒绝 G2 大端回读串用首组尺寸、孔位或大端圆', async () => {
  const data = fixture({ ...base, holeDiameter: 8, taperPin: groupPin, additionalGroups: [second] })
  const other = data.cadReadback.dimensions.find(row => row.dimensionId === 'g2-taper-other-dimension')!
  other.value = 8
  await expect(read(data)).rejects.toThrow(/g2-taper-other-dimension/u)
  other.value = 9
  const item = data.inspection.characteristics.find(row => row.requirementId === 'g2-taper-other')!
  item.positions[0]!.instanceId = 'hole-0-of-1'
  await expect(read(data)).rejects.toThrow(/孔位/u)
  const requirement = data.drawing.requirements!.find(row => row.id === 'g2-taper-other')!
  requirement.entities = requirement.entities.map(id => id === groupMouths[0] ? 'taper-pin-hole-0-of-1' : id)
  expect(() => flangeInspection(data.versionId, data.flange, data.drawing)).toThrow(/不匹配/u)
})
