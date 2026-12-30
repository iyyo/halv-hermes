/** B102 盲孔组的同孔多特性、图版复验和实测快照。 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { balloonCandidates } from '../src/cad-balloon-candidates.ts'
import type { BalloonMode, BalloonPlan, BalloonSource } from '../src/cad-balloon-contract.ts'
import { layoutBalloons } from '../src/cad-balloon-layout.ts'
import { balloonScene } from '../src/cad-balloon-scene.ts'
import { flangeInstanceId, type FlangeRecipe } from '../src/cad-flange.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, flangeVersion } from '../src/cad-flange-manifest.ts'
import { readInspection } from '../src/cad-inspection-read.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { measurementDesignOf } from '../src/cad-measurement-contract.ts'

const drawingId = '9e598f61-8956-4733-803e-9518fe03b5a8'
const front = { face: 'front', depth: 8, tipDepth: 2 } as const
const diameter = 'hole-dimension'
const cylinder = 'blind-depth-dimension'
const tip = 'blind-tip-depth-dimension'
const holeDimensions = [diameter, cylinder, tip]

function recipe(blindHole?: FlangeRecipe['blindHole'], holeCount = 4): FlangeRecipe {
  return {
    units: 'mm', outerDiameter: 100, boreDiameter: 40, thickness: 16, pitchDiameter: 75, holeDiameter: 8,
    holeCount, startAngleDegrees: 0, direction: 'counterclockwise', blindHole,
    raisedFace: { face: 'front', diameter: 50, height: 1 },
  }
}

async function source(input: FlangeRecipe, parent?: BalloonPlan) {
  const jobId = parent ? randomUUID() : drawingId
  const flange = flangeVersion.parse({ drawingId, parentId: parent?.jobId, recipe: input })
  const drawing = parseLocalDrawing(JSON.stringify(flangeManifest(flange)))
  const inspection = flangeInspection(jobId, flange, drawing)
  const dimensions = drawing.entities.flatMap((row, index) => {
    if (row.type !== 'linear_dimension') return []
    const anchor = [row.base[0] + 0.25, row.base[1] + 0.5]
    return [{ dimensionId: row.id, handle: (256 + index).toString(16), value: row.expected, anchor }]
  })
  const folder = await mkdtemp(join(tmpdir(), 'halv-blind-balloon-'))
  try {
    const dwgPath = join(folder, 'S02.dwg')
    const dwg = Buffer.from('B102 synthetic flange')
    const cadReadback = { schemaVersion: 1, dwgSha256: createHash('sha256').update(dwg).digest('hex'), dimensions }
    const bytes = JSON.stringify({ versionId: jobId, flange, drawing, inspection, cadReadback })
    const featureHash = createHash('sha256').update(bytes).digest('hex')
    await writeFile(dwgPath, dwg)
    await writeFile(join(folder, '图纸特性.json'), bytes)
    const sheet = await readInspection({ action: 'inspection-read', sessionId: 'S02', jobId }, {
      read: async () => ({ jobId, summary: '法兰', dwgPath, flange, featureHash }),
    })
    return { sheet, parentId: flange.parentId ?? null, scene: balloonScene(drawing, sheet), drawing }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

function draft(input: BalloonSource, mode: BalloonMode, previous?: BalloonPlan) {
  const { candidates, issues, retired } = balloonCandidates(input, mode, previous)
  expect(issues).toEqual([])
  const active = candidates.map(({ key, number, signature }) => ({ key, number, signature, center: null, locked: false, retired: false }))
  const plan: BalloonPlan = { jobId: input.sheet.versionId, revision: 1, operation: '钻孔', mode, rows: [...active, ...retired] }
  const rows = (id: string) => candidates.filter(row => row.item.dimensionId === id)
  return { plan, rows, retired, candidates }
}

it.each(['front', 'back'] as const)('按组指向各自回读位置，逐孔共用 %s 端视孔心，实测保留独立特性', async (face) => {
  const input = await source(recipe({ ...front, face }))
  const { sheet, scene } = input
  const group = draft(input, 'group')
  const split = draft(input, 'hole')
  expect(split.rows('pitch-dimension')).toHaveLength(1)
  expect(split.rows('pitch-dimension')[0]?.positions[0]?.label).toBe('孔组')
  const circles = scene.paths.filter(row => row.layer === 'HOLES')
  expect(circles).toHaveLength(4)
  for (const circle of circles) expect(circle.d.endsWith(' Z')).toBe(face === 'front')
  const note = scene.texts.find(row => row.text.includes('盲孔'))
  expect(note?.text).toContain('另计钻尖深2')
  expect(scene.obstacles).toContainEqual(note?.bounds)
  for (const [id, parameter, nominal] of [
    [diameter, 'holeDiameter', 8], [cylinder, 'blindHole.depth', 8], [tip, 'blindHole.tipDepth', 2],
  ] as const) {
    const itemId = drawingId + '/' + parameter
    const grouped = group.rows(id)
    expect(grouped).toHaveLength(1)
    expect(grouped[0]?.positions).toHaveLength(4)
    expect(grouped[0]?.anchor).toEqual(grouped[0]?.item.readback?.anchor)
    expect(scene.anchors[id]).toEqual(grouped[0]?.anchor)
    const points = split.rows(id)
    expect(points).toHaveLength(4)
    for (const [index, row] of points.entries()) {
      const holeId = flangeInstanceId(index, 4)
      const circle = input.drawing.entities.find(entity => entity.id === holeId)
      if (circle?.type !== 'circle') throw new Error('缺少端视盲孔')
      const point = row.positions[0]
      if (!point) throw new Error('缺少盲孔测点')
      expect(row.key).toBe(JSON.stringify([itemId, holeId]))
      expect(row.anchor).toEqual(circle.center)
      expect(row.positions).toHaveLength(1)
      expect(point).toMatchObject({ id: itemId + '/' + holeId, instanceId: holeId, holeId })
      expect(measurementDesignOf(sheet, row.item, point)).toMatchObject({
        featureId: 'holes', dimensionId: id, nominal, unit: 'mm', cadValue: nominal,
        positionLabel: '盲孔 ' + String(index + 1), handle: row.item.readback?.handle,
      })
    }
  }
  const shared = split.candidates.filter(row => holeDimensions.includes(row.item.dimensionId))
  const marks = layoutBalloons(scene, shared, [], true)
  expect(marks.filter(mark => mark.issue)).toEqual([])
  expect(new Set(marks.map(mark => mark.center?.join(','))).size).toBe(12)
})

it.each(['group', 'hole'] as const)('通孔改盲孔再恢复时，%s 模式继承孔径编号复验并停用深度号', async (mode) => {
  const through = draft(await source(recipe()), mode)
  const blind = draft(await source(recipe(front), through.plan), mode, through.plan)
  const restored = draft(await source(recipe(), blind.plan), mode, blind.plan)
  const count = mode === 'group' ? 1 : 4
  for (const result of [blind, restored]) {
    expect(result.rows(diameter).map(row => row.number)).toEqual(through.rows(diameter).map(row => row.number))
    expect(result.rows(diameter).map(row => row.change)).toEqual(Array(count).fill('recheck'))
    expect(result.rows('pitch-dimension')[0]?.change).toBe('same')
  }
  for (const id of [cylinder, tip]) {
    expect(blind.rows(id).map(row => row.change)).toEqual(Array(count).fill('new'))
    expect(restored.rows(id)).toEqual([])
  }
  expect(restored.retired.map(row => row.key)).toEqual([...blind.rows(cylinder), ...blind.rows(tip)].map(row => row.key))
  expect(restored.rows(diameter)[0]?.positions[0]?.label).toBe('通孔 1')
})

it('改加工面复验同孔三项，盲法兰改平底时仅停用钻尖，恢复后复用原号', async () => {
  const base = { ...recipe(front), kind: 'blind', boreDiameter: 0 } as const
  const first = draft(await source(base), 'hole')
  const back = { ...front, face: 'back' } as const
  const turned = draft(await source({ ...base, blindHole: back }, first.plan), 'hole', first.plan)
  for (const id of holeDimensions) expect(turned.rows(id).map(row => row.change)).toEqual(Array(4).fill('recheck'))
  const input = await source({ ...base, blindHole: { ...back, tipDepth: 0 } }, turned.plan)
  const flat = draft(input, 'hole', turned.plan)
  expect(input.scene.texts.some(row => row.text.includes('平底'))).toBe(true)
  expect(input.scene.anchors[tip]).toBeUndefined()
  expect(flat.rows('bore-dimension')).toEqual([])
  expect(flat.retired.map(row => row.key)).toEqual(turned.rows(tip).map(row => row.key))
  expect(flat.rows(cylinder).map(row => row.change)).toEqual(Array(4).fill('recheck'))
  const restored = draft(await source({ ...base, blindHole: back }, flat.plan), 'hole', flat.plan)
  expect(restored.rows(tip).map(row => row.number)).toEqual(turned.rows(tip).map(row => row.number))
  expect(restored.rows(tip).map(row => row.change)).toEqual(Array(4).fill('recheck'))
})

it('孔数翻倍时逐孔保留原角位，按组复验，实测注法仍含新孔数', async () => {
  const input = await source(recipe(front))
  const original = draft(input, 'hole')
  const expanded = await source(recipe(front, 8), original.plan)
  const split = draft(expanded, 'hole', original.plan)
  const grouped = draft(expanded, 'group', draft(input, 'group').plan)
  for (const id of holeDimensions) {
    const same = split.rows(id).filter(row => row.change === 'same')
    expect(same.map(row => row.number)).toEqual(original.rows(id).map(row => row.number))
    expect(split.rows(id).filter(row => row.change === 'new')).toHaveLength(4)
    expect(grouped.rows(id)[0]?.change).toBe('recheck')
  }
  expect(split.rows(diameter)[0]?.item.statement).toContain('8×正面盲孔')
})

it.each(['front', 'back'] as const)('窄尺寸图面估算按 %s 加工方向外移，优先用 DWG 回读锚点', async (face) => {
  const { sheet, scene, drawing } = await source(recipe({ face, depth: 0.125, tipDepth: 0.375 }))
  const fallback = balloonScene(drawing, { ...sheet, characteristics: sheet.characteristics.map(item => ({ ...item, readback: null })) })
  for (const id of [cylinder, tip]) {
    const dimension = drawing.entities.find(row => row.id === id)
    if (dimension?.type !== 'linear_dimension') throw new Error('缺少盲孔深度标注')
    const anchor = [dimension.base[0] + 2.5, dimension.start[1] + (face === 'front' ? -5.5 : 5.5)]
    expect(fallback.anchors[id]).toEqual(anchor)
    expect(scene.anchors[id]).toEqual([dimension.base[0] + 0.25, dimension.base[1] + 0.5])
    expect(fallback.texts).toContainEqual(expect.objectContaining({ text: String(dimension.expected), at: anchor, angle: 90 }))
  }
})
