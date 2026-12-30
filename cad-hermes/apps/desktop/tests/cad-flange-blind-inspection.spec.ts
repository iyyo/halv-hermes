/** 同组盲孔的图元、逐孔检验特性及已归档的原生尺寸回读。 */
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, flangeVersion, type FlangeVersion } from '../src/cad-flange-manifest.ts'
import { readInspection } from '../src/cad-inspection-read.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { CadLocalResultStore } from '../src/cad-local-result-store.ts'

const drawingId = '6de31263-2a85-4d41-affc-2618259e944d'
const jobId = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
const sessionId = 'S02'
const original = '4×正面 Ø8 盲孔，圆柱深8，另计钻尖深2'
const through = {
  units: 'mm', outerDiameter: 100, boreDiameter: 40, pitchDiameter: 75, holeDiameter: 8,
  holeCount: 4, startAngleDegrees: 0, direction: 'counterclockwise', thickness: 16,
} as const
const front = {
  ...through, raisedFace: { diameter: 50, height: 1, face: 'front' },
  blindHole: { face: 'front', depth: 8, tipDepth: 2, original },
} as const
const back = {
  ...through, kind: 'blind', boreDiameter: 0, holeCount: 5, startAngleDegrees: -30, direction: 'clockwise',
  blindHole: { face: 'back', depth: 7.125, tipDepth: 0 },
} as const
const holes = ['hole-0-of-1', 'hole-1-of-4', 'hole-1-of-2', 'hole-3-of-4']
const dwg = Buffer.from(('AC1015' + jobId).padEnd(1200))

function byId<T extends { id?: string | undefined }>(rows: readonly T[] | undefined, id: string) {
  const row = rows?.find(item => item.id === id)
  if (!row) throw new Error('缺少测试数据 ' + id)
  return row
}

function fixture(recipe: FlangeVersion['recipe'] = front) {
  const flange = flangeVersion.parse({ drawingId, recipe, parentId: drawingId })
  const drawing = parseLocalDrawing(JSON.stringify(flangeManifest(flange)))
  const inspection = flangeInspection(jobId, flange, drawing)
  const dimensions = drawing.entities.filter(row => row.type === 'linear_dimension' || row.type === 'angular_dimension').map((row, index) => {
    if (!row.id || row.expected === undefined) throw new Error('缺少原生标注值')
    return { dimensionId: row.id, handle: (100 + index).toString(16), value: row.expected + 2e-10, anchor: row.base }
  }).reverse()
  const cadReadback = { schemaVersion: 1, dwgSha256: createHash('sha256').update(dwg).digest('hex'), dimensions }
  return { versionId: jobId, flange, drawing, inspection, cadReadback }
}

async function read(source: ReturnType<typeof fixture>, mode: 'verified' | 'unhashed' | 'missing' | 'legacy' = 'verified') {
  const root = await mkdtemp(join(tmpdir(), 'halv-blind-inspection-'))
  try {
    const { flange, drawing, versionId } = source
    const sheet = mode === 'legacy' ? { flange, drawing, versionId } : source
    const bytes = JSON.stringify(mode === 'missing' ? { ...sheet, cadReadback: null } : sheet)
    const folder = await mkdtemp(join(root, 'HALV-CAD-'))
    const dwgPath = join(folder, 'S02.dwg')
    await writeFile(dwgPath, dwg)
    await writeFile(join(folder, '图纸特性.json'), bytes)
    const archive = join(root, 'archive')
    const store = new CadLocalResultStore(archive, root)
    await store.save(sessionId, {
      jobId, flange, dwgPath, summary: 'S02',
      ...(mode !== 'legacy' && mode !== 'unhashed' && { featureHash: createHash('sha256').update(bytes).digest('hex') }),
    })
    return await readInspection({ action: 'inspection-read', sessionId, jobId }, new CadLocalResultStore(archive, root))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

it('正面 RF 法兰分别回读等值的孔径和圆柱深，钻尖另计，三个特性沿用相同角向孔位', async () => {
  const source = fixture()
  const { inspection, drawing, cadReadback } = source
  drawing.entities.reverse()
  expect(byId(inspection.features, 'holes')).toMatchObject({
    name: '盲孔组', count: 4, face: 'front', depth: 8, tipDepth: 2,
    startAngleDegrees: 0, intervalDegrees: 90, direction: 'counterclockwise',
  })
  const saved = await read(source)
  expect(byId(saved.characteristics, drawingId + '/boreDiameter').nominal).toBe(40)
  expect(byId(saved.characteristics, drawingId + '/thickness').nominal).toBe(16)
  expect(byId(saved.characteristics, drawingId + '/pitchDiameter').positions).toEqual([
    { id: drawingId + '/pitchDiameter/group', instanceId: null, label: '孔组' },
  ])
  for (const [parameter, requirementId, nominal] of [
    ['holeDiameter', 'hole', 8], ['blindHole.depth', 'blind-depth', 8], ['blindHole.tipDepth', 'blind-tip-depth', 2],
  ] as const) {
    const id = drawingId + '/' + parameter
    const dimensionId = requirementId + '-dimension'
    const item = byId(inspection.characteristics, id)
    expect(item).toMatchObject({ featureId: 'holes', instanceIds: holes, parameter, requirementId, dimensionId })
    expect(item.entityIds).toEqual(expect.arrayContaining([...holes, 'section-front', 'blind-hole-note', dimensionId]))
    const reading = cadReadback.dimensions.find(row => row.dimensionId === dimensionId)
    if (!reading) throw new Error('缺少盲孔回读')
    const result = byId(saved.characteristics, id)
    expect(result).toMatchObject({
      nominal, unit: 'mm', reference: false, views: ['端视图', 'A-A 全剖'],
      source: { path: 'flange.recipe.' + parameter, original },
      readback: { handle: reading.handle, value: reading.value, anchor: reading.anchor },
    })
    expect(result.positions).toHaveLength(4)
    for (const [index, holeId] of holes.entries()) {
      const position = result.positions[index]
      expect(position).toMatchObject({ id: id + '/' + holeId, instanceId: holeId, holeId, label: `盲孔 ${index + 1}` })
      expect(position?.center?.[0]).toBeCloseTo(37.5 * Math.cos(index * Math.PI / 2), 9)
      expect(position?.center?.[1]).toBeCloseTo(37.5 * Math.sin(index * Math.PI / 2), 9)
    }
  }
})

it('背面平底盲孔可用于无中心孔的盲法兰，顺时针逐孔且没有钻尖测点', async () => {
  const source = fixture(back)
  expect(source.drawing.layers?.HOLES?.linetype).toBe('DASHED')
  const { characteristics } = await read(source)
  expect(characteristics.map(item => item.dimensionId)).not.toContain('bore-dimension')
  expect(characteristics.map(item => item.dimensionId)).not.toContain('blind-tip-depth-dimension')
  const depth = byId(characteristics, drawingId + '/blindHole.depth')
  expect(depth).toMatchObject({ nominal: 7.125, source: { original: null }, readback: { value: 7.125 + 2e-10 } })
  expect(depth.statement).toMatch(/背面.*平底/u)
  expect(depth.positions).toHaveLength(5)
  for (const [index, position] of depth.positions.entries()) {
    const radians = (-30 - index * 72) * Math.PI / 180
    expect(position.center?.[0]).toBeCloseTo(37.5 * Math.cos(radians), 9)
    expect(position.center?.[1]).toBeCloseTo(37.5 * Math.sin(radians), 9)
  }
})

it.each([4, 5])('仅为 %i 孔中实际剖切的首孔和对径孔关联轮廓、填充和深度要求', (holeCount) => {
  for (const recipe of [front, back]) {
    const { inspection } = fixture({ ...recipe, holeCount })
    const cut = holeCount === 4 ? ['hole-0-of-1', 'hole-1-of-2'] : ['hole-0-of-1']
    const instances = inspection.instances.filter(row => row.featureId === 'holes')
    expect(instances.filter(row => row.sectionEntityIds).map(row => row.id)).toEqual(cut)
    for (const id of cut) {
      const links = byId(instances, id).sectionEntityIds
      if (!links) throw new Error('缺少实际剖切孔的图元')
      expect(links).toHaveLength(2)
      for (const item of inspection.characteristics.filter(row => row.parameter)) {
        expect(item.entityIds).toEqual(expect.arrayContaining(links))
      }
    }
  }
})

it('孔数翻倍后保留原角位的孔径、有效深与钻尖深测点 ID', () => {
  const before = fixture().inspection
  const after = fixture({ ...front, holeCount: 8 }).inspection
  for (const item of before.characteristics.filter(row => row.parameter)) {
    const revised = byId(after.characteristics, item.id)
    expect(revised.positions).toHaveLength(8)
    expect(revised.positions).toEqual(expect.arrayContaining([...item.positions]))
  }
})

it.each([
  ['hole-1-of-4', { center: [0, -37.5] }],
  ['hole-dimension', { start: [33.5, -100], end: [41.5, -100] }],
  ['blind-depth-dimension', { start: [41.5, -117], end: [41.5, -109] }],
  ['blind-tip-depth-dimension', { start: [41.5, -116], end: [37.5, -114] }],
  ['blind-hole-note', { text: '4×背面盲孔 Ø8 圆柱深8 平底' }],
  ['section-front', { text: '背面' }],
  ['section-axis-hole-0-of-1', { end: [0, 0] }],
] as const)('拒绝错位或串版的 %s，即使标称尺寸未变', (id, change) => {
  const { drawing, flange } = fixture()
  Object.assign(byId(drawing.entities, id), change)
  expect(() => flangeInspection(jobId, flange, drawing)).toThrow(/盲孔/u)
})

it('正面允许显式连续线，背面拒绝连续线', () => {
  for (const recipe of [front, back]) {
    const { flange, drawing } = fixture(recipe)
    const layer = drawing.layers?.HOLES
    if (!layer) throw new Error('缺少孔组图层')
    layer.linetype = 'CONTINUOUS'
    const inspect = () => flangeInspection(jobId, flange, drawing)
    if (recipe.blindHole.face === 'front') expect(inspect).not.toThrow()
    else expect(inspect).toThrow(/盲孔/u)
  }
})

it.each(['hole', 'blind-depth', 'blind-tip-depth'])('拒绝 %s 缺失加工面、孔位、剖面、文字或本项尺寸关联', (id) => {
  const { drawing, flange, inspection } = fixture()
  const requirement = byId(drawing.requirements, id)
  const links = byId(inspection.instances, 'hole-0-of-1').sectionEntityIds
  if (!links) throw new Error('缺少剖面关联')
  const originalLinks = requirement.entities
  for (const ref of ['section-front', 'hole-3-of-4', ...links, 'blind-hole-note', id + '-dimension']) {
    requirement.entities = originalLinks.filter(value => value !== ref)
    expect(() => flangeInspection(jobId, flange, drawing)).toThrow(/关联/u)
  }
})

it.each(['missing', 'unhashed'] as const)('拒绝没有可信原生回读的盲孔图版 %s', async (mode) => {
  await expect(read(fixture(), mode)).rejects.toThrow(/盲孔.*回读/u)
})

it('尺寸和图号相同时，正面盲孔清单拒绝背面的图元及回读', async () => {
  const source = fixture()
  const rear = fixture({ ...front, blindHole: { ...front.blindHole, face: 'back' } })
  await expect(read({ ...source, drawing: rear.drawing, cadReadback: rear.cadReadback })).rejects.toThrow(/盲孔/u)
})

it('孔径与圆柱深相等时仍拒绝错绑尺寸或调换孔位', async () => {
  const source = fixture()
  const depth = byId(source.inspection.characteristics, drawingId + '/blindHole.depth')
  depth.dimensionId = 'hole-dimension'
  await expect(read(source)).rejects.toThrow(/盲孔/u)
  depth.dimensionId = 'blind-depth-dimension'
  depth.positions.reverse()
  await expect(read(source)).rejects.toThrow(/盲孔/u)
})

it('拒绝少读钻尖深或将有效圆柱深读成总深', async () => {
  const { cadReadback, ...source } = fixture()
  const dimensions = cadReadback.dimensions.filter(item => item.dimensionId !== 'blind-tip-depth-dimension')
  await expect(read({ ...source, cadReadback: { ...cadReadback, dimensions } })).rejects.toThrow(/尺寸数量/u)
  const depth = cadReadback.dimensions.find(item => item.dimensionId === 'blind-depth-dimension')
  if (!depth) throw new Error('缺少圆柱深回读')
  depth.value = 10
  await expect(read({ ...source, cadReadback })).rejects.toThrow(/blind-depth-dimension/u)
})

it.each([
  { face: 'back' }, { count: 3 }, { depth: 10 }, { tipDepth: 0 }, { direction: 'clockwise' }, { name: '通孔组' },
])('拒绝清单中与图版不符的孔组属性 %o', async (change) => {
  const source = fixture()
  Object.assign(byId(source.inspection.features, 'holes'), change)
  await expect(read(source)).rejects.toThrow(/盲孔/u)
})

it.each([
  { parameter: 'blindHole.tipDepth' }, { unit: '°' }, { nominal: 10 }, { requirementId: 'hole' },
  { source: { path: 'flange.recipe.blindHole.depth', original: '背面平底', status: '待核对原始要求' } },
  { positions: [] }, { instanceIds: ['hole-0-of-1'] }, { entityIds: ['hole-dimension'] },
])('拒绝串版的圆柱深特性 %o', async (change) => {
  const source = fixture()
  Object.assign(byId(source.inspection.characteristics, drawingId + '/blindHole.depth'), change)
  await expect(read(source)).rejects.toThrow(/盲孔/u)
})

it('拒绝给未剖切孔套用首孔投影或为平底孔追加钻尖深', async () => {
  const source = fixture(back)
  const instances = source.inspection.instances
  const first = byId(instances, 'hole-0-of-1')
  const other = byId(instances, 'hole-1-of-5')
  Object.assign(other, { sectionEntityIds: first.sectionEntityIds })
  await expect(read(source)).rejects.toThrow(/盲孔/u)
  const flat = fixture(back)
  flat.inspection.characteristics.push(byId(fixture().inspection.characteristics, drawingId + '/blindHole.tipDepth'))
  await expect(read(flat)).rejects.toThrow(/盲孔/u)
})

it('无中心孔的旧盲法兰仍按通孔读回，拒绝混入盲孔快照或图元', async () => {
  const plate = { ...through, kind: 'blind', boreDiameter: 0 } as const
  const source = fixture(plate)
  const legacy = await read(source, 'legacy')
  const diameter = byId(legacy.characteristics, drawingId + '/holeDiameter')
  expect(diameter.name).toBe('通孔直径')
  expect(diameter.readback).toBeNull()
  expect(diameter.positions.map(row => row.label)).toEqual(['通孔 1', '通孔 2', '通孔 3', '通孔 4'])
  const stale = fixture({ ...plate, blindHole: front.blindHole })
  await expect(read({ ...source, inspection: stale.inspection })).rejects.toThrow(/盲孔/u)
  source.drawing.entities.push(byId(stale.drawing.entities, 'blind-hole-note'))
  await expect(read(source)).rejects.toThrow(/盲孔/u)
})
