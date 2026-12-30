/** B102 中心孔同值异端、原生回读与修订标泡。 */
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { balloonCandidates } from '../src/cad-balloon-candidates.ts'
import { layoutBalloons } from '../src/cad-balloon-layout.ts'
import { balloonScene } from '../src/cad-balloon-scene.ts'
import { inspectionDrawing } from '../src/cad-inspection-read.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { CadLocalResultStore } from '../src/cad-local-result-store.ts'
import { stemVersion } from '../src/cad-part-version.ts'
import { stemInspection, stemManifest } from '../src/cad-stem-manifest.ts'
import { surfaceGeometry } from '../src/cad-surface-geometry.ts'

const drawingId = '6de31263-2a85-4d41-affc-2618259e944d'
const revisionId = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
const left = 'stem-detail-1-centerHole'
const right = 'stem-detail-2-centerHole'
const hole = {
  form: 'B', diameter: 2.5, outerDiameter: 8, seatDiameter: 6.3, depth: 7, tipDepth: 0.75,
  original: '2×B2.5/8 中心孔，工作锥大径6.3，端面至圆柱末端深7，钻尖深0.75',
}

function fixture(revised = false, threeSegments = false) {
  const versionId = revised ? revisionId : drawingId
  const parentId = revised ? drawingId : null
  const stem = stemVersion.parse({ drawingId, ...(parentId && { parentId }), recipe: {
    units: 'mm', segments: threeSegments ? [
      { length: 50, diameter: 30, centerHole: hole },
      { length: 90, diameter: 40 },
      { length: 40, diameter: 24, centerHole: { ...hole, depth: 8.5 } },
    ] : [
      { length: 50, diameter: 20, centerHole: revised ? { ...hole, depth: 7.125 } : hole,
        roughness: { parameter: 'Ra', value: 1.6, unit: 'μm', removal: 'required' } },
      { length: 70, diameter: 30, ...(!revised && { centerHole: hole }) },
    ],
  } })
  const drawing = parseLocalDrawing(JSON.stringify(stemManifest(stem.recipe, drawingId)))
  const inspection = { ...stemInspection(stem.recipe, drawingId), versionId, parentId }
  return { versionId, stem, drawing, inspection }
}

async function source(input: ReturnType<typeof fixture>, report = true) {
  const root = await mkdtemp(join(tmpdir(), 'halv-center-hole-'))
  try {
    const store = new CadLocalResultStore(join(root, 'archive'), root)
    const dir = await mkdtemp(join(root, 'HALV-CAD-'))
    const dwgPath = join(dir, '阀杆.dwg')
    const dwg = Buffer.from('AC1015'.padEnd(1200))
    const { versionId: jobId, drawing, stem } = input
    const dimensions = drawing.entities.flatMap((entity, index) => {
      const handle = (106 + index).toString(16).toUpperCase()
      if (entity.type === 'surface_finish') {
        return [{ dimensionId: entity.id, handle, value: entity.value, anchor: surfaceGeometry(entity).anchor }]
      }
      if (entity.type !== 'linear_dimension' || !entity.id || !entity.expected) return []
      const anchor: [number, number] = [entity.base[0], entity.base[1]]
      // 三段样图的 DWG 文字中心偏离尺寸线，两端的工作锥文字向外偏移。
      if (stem.recipe.segments.length === 3) {
        if (entity.id.endsWith('-outerDiameter-dimension')) anchor[0] -= 2.05
        if (entity.id.endsWith('-seatDiameter-dimension')) anchor[0] += entity.id.startsWith(left) ? -3.55 : 3.55
      }
      return [{ dimensionId: entity.id, handle, value: entity.expected, anchor }]
    }).reverse()
    const cadReadback = { schemaVersion: 1, dwgSha256: createHash('sha256').update(dwg).digest('hex'), dimensions }
    const bytes = Buffer.from(JSON.stringify({ ...input, ...(report && { cadReadback }) }))
    await writeFile(dwgPath, dwg)
    await writeFile(join(dir, '图纸特性.json'), bytes)
    const sessionId = 'center-hole'
    await store.save(sessionId, { jobId, summary: '阀杆', dwgPath, stem,
      featureHash: createHash('sha256').update(bytes).digest('hex') })
    const result = await inspectionDrawing({ action: 'inspection-read', jobId, sessionId }, store)
    return { ...result, scene: balloonScene(result.drawing, result.sheet) }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

it('keeps five separate native readings per end, including original notation and diameter prefixes', async () => {
  const input = fixture()
  const current = await source(input)
  const { sheet, scene } = current
  for (const [id, end] of [[left, 'left'], [right, 'right']] as const) {
    expect(input.inspection.features.find(row => row.id === id)).toMatchObject({ end, type: 'centerHole', specification: hole })
    const rows = sheet.characteristics.filter(item => item.featureId === id)
    expect(rows).toHaveLength(5)
    for (const [key, text] of Object.entries({
      diameter: 'Ø2.5', outerDiameter: 'Ø8', seatDiameter: 'Ø6.3', depth: '7', tipDepth: '0.75',
    })) {
      const dimensionId = id + '-' + key + '-dimension'
      const item = rows.find(row => row.dimensionId === dimensionId)
      expect(item).toMatchObject({ reference: false, unit: 'mm', source: { original: hole.original },
        positions: [{ instanceId: id }], readback: { value: Number(text.replace('Ø', '')) } })
      expect(scene.texts).toContainEqual(expect.objectContaining({ text, at: item?.readback?.anchor }))
    }
  }
  for (const mode of ['group', 'hole'] as const) {
    const { candidates, issues } = balloonCandidates(current, mode)
    expect(issues).toEqual([])
    const rows = candidates.filter(row => row.item.featureId.endsWith('-centerHole'))
    expect(rows).toHaveLength(10)
    expect(new Set(rows.map(row => row.item.readback?.handle)).size).toBe(10)
    for (const row of rows) expect(row.anchor).toEqual(row.item.readback?.anchor)
  }
})

it('places both seat diameters between the diameter lines after revising the right end', async () => {
  const current = await source(fixture(false, true))
  const { candidates } = balloonCandidates(current, 'group')
  const marks = layoutBalloons(current.scene, candidates, [], true)
  expect(marks).toHaveLength(16)
  expect(marks.filter(mark => mark.issue || !mark.center)).toEqual([])
})

it('rechecks the changed depth and retires only the removed end', async () => {
  const initial = balloonCandidates(await source(fixture()), 'group').candidates
  const rows = initial.map(({ key, number, signature }) => ({
    key, number, signature, center: null, locked: false, retired: false,
  }))
  const result = balloonCandidates(await source(fixture(true)), 'group', {
    rows, jobId: drawingId, operation: '精加工', mode: 'group', revision: 1,
  })
  expect(result.issues).toEqual([])
  expect(result.retired.map(row => row.key)).toEqual(initial.filter(c => c.item.featureId === right).map(c => c.key))
  const changed = result.candidates.filter(row => row.change !== 'same')
  const depth = initial.find(row => row.item.dimensionId === left + '-depth-dimension')
  expect(changed).toMatchObject([{ key: depth?.key, number: depth?.number, change: 'recheck' }])
})

it('rejects missing DWG observations and an equal-valued reading assigned to the other end', async () => {
  const input = fixture()
  await expect(source(input, false)).rejects.toThrow(/中心孔.*回读/u)
  const item = input.inspection.characteristics.find(row => row.dimensionId === left + '-diameter-dimension')
  if (!item) throw new Error('缺少左端中心孔小径')
  item.dimensionId = right + '-diameter-dimension'
  await expect(source(input)).rejects.toThrow(/中心孔检验/u)
})

it('rejects a distorted cone even if all five projected values are unchanged', async () => {
  const input = fixture()
  const drill = input.drawing.entities.find(row => row.id === right + '-main-drill')
  if (drill?.type !== 'polyline' || !drill.points[1]) throw new Error('缺少右端中心孔轮廓')
  drill.points[1][0] += 0.1
  await expect(source(input)).rejects.toThrow(/中心孔轮廓/u)
})
