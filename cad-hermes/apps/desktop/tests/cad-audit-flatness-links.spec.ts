import { expect, it } from 'vitest'
import { auditBalloonCandidates } from '../src/cad-audit-balloons.ts'
import { auditCandidateLinks } from '../src/cad-audit-links.ts'
import { flatnessAnnotation } from '../src/cad-balloon-geometry.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, type FlangeVersion } from '../src/cad-flange-manifest.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { readbackSchema } from '../src/cad-readback.ts'

const drawingId = '97dc8785-0a31-40ad-becb-4679f345832e'
const id = 'flatness-dimension'
const text = {
  source: 'TEXT', source_handle: '00aa', layer: 'DIMENSIONS', xy: [-68, -236],
  raw_callout: '0.02', nominal: 0.02, unit: 'mm',
}

function fixture(rfHeight?: number) {
  const flange: FlangeVersion = { drawingId, recipe: {
    units: 'mm', outerDiameter: 200, boreDiameter: 100, thickness: 24, pitchDiameter: 150,
    holeDiameter: 18, holeCount: 4, startAngleDegrees: rfHeight ? 22.5 : 0, direction: 'counterclockwise',
    flatness: { face: 'front', tolerance: 0.02 },
    ...(rfHeight && { raisedFace: { diameter: 120, height: rfHeight, face: 'front' as const } }),
  } }
  const drawing = parseLocalDrawing(JSON.stringify(flangeManifest(flange)))
  const inspection = flangeInspection(drawingId, flange, drawing)
  const labels = new Map(inspection.characteristics.map(item => [item.dimensionId, {
    name: item.name, unit: item.unit, nominal: item.nominal, reference: false,
    view: inspection.views.find(view => view.id === item.viewId)?.name,
  }]))
  const native = drawing.entities.flatMap((row, index) => {
    if (row.type !== 'linear_dimension' && row.type !== 'angular_dimension') return []
    if (!row.id || !row.expected) throw new Error('缺少原生标注')
    if (row.type === 'angular_dimension') {
      labels.set(row.id, { name: 'G1 首孔角', nominal: row.expected, unit: '°', reference: true, view: '排孔方向示意' })
    }
    return [{ dimensionId: row.id, value: row.expected, handle: (index + 1).toString(16), anchor: row.base }]
  })
  const balloons = native.map(row => ({
    category: 'dimension', source_handle: row.handle, raw_callout: String(row.value), nominal: row.value,
    unit: labels.get(row.dimensionId)?.unit,
  }))
  const entity = drawing.entities.find(row => row.type === 'feature_control_frame')!
  const frame = { dimensionId: id, handle: rfHeight ? 'CD' : 'AA', anchor: flatnessAnnotation(entity).label.at, value: 0.02 }
  const readback = readbackSchema.parse({
    schemaVersion: 1, dwgSha256: 'a'.repeat(64), dimensions: [...native, frame],
  })
  const sheet = { versionId: drawingId, flange, inspection, drawing: { drawing_id: drawingId, entities: drawing.entities } }
  const snapshot = { bytes: Buffer.alloc(0), sheet, drawing, readback }
  function audit(...extra: unknown[]) {
    const { candidates } = auditBalloonCandidates({
      mcad: { pmi: { ok: true, layout: 'Model', balloons: [...balloons, ...extra] } }, dim_anomalies: [],
    })
    return auditCandidateLinks(snapshot, labels, candidates)
  }
  return { audit, readback, balloons }
}

it.each([
  { height: undefined, total: 6, handle: 'AA', anchor: [-68, -236] },
  { height: 2, total: 9, handle: 'CD', anchor: [87, -276] },
])('法兰 $total 个回读，内核漏掉平面度时按基体单列一次形位框文字', ({ height, total, handle, anchor }) => {
  const { audit, readback, balloons } = fixture(height)
  expect(readback.dimensions).toHaveLength(total)
  expect(readback.dimensions.at(-1)?.anchor).toEqual(anchor)
  expect(balloons).toHaveLength(total - 1)
  const result = audit()
  expect(result.issues).toEqual([])
  expect(result.verifiedText).toEqual(['A-A 全剖 · 基体正面平面度 0.02 mm · 形位框回读 · 句柄 ' + handle])
  expect(result.notes[0]).toBe(height ? '已关联 8 / 8 项检验特性。气泡候选 7 项，DWG 文字 1 项。' :
    '已关联 6 / 6 项检验特性。气泡候选 5 项，DWG 文字 1 项。')
  if (height) expect(result.notes).toContain('参考尺寸单列 · G1 首孔角')
})

it('平面度与凸台高度同为 0.02 mm 时，TEXT 不能充当凸台线性尺寸', () => {
  const { audit, readback, balloons } = fixture(0.02)
  const index = readback.dimensions.findIndex(row => row.dimensionId === 'raised-face-height-dimension')
  const [height] = balloons.splice(index, 1)
  const result = audit({ ...text, source_handle: height?.source_handle, xy: readback.dimensions.at(-1)?.anchor })
  expect(result.notes[0]).toContain('7 / 8')
  expect(result.issues).toMatchObject([{ category: 'review' }])
  expect(result.issues[0]?.location).toContain('raised-face-height-dimension')
})

it('同句柄或同层同位置的精确 TEXT 候选只关联一次，普通尺寸缺失仍待核', () => {
  const { audit, balloons } = fixture()
  expect(audit(text).issues).toEqual([])
  expect(audit({ ...text, source_handle: undefined }).notes).toEqual(['气泡候选已关联 6 / 6 项检验特性。'])
  balloons.pop()
  expect(audit().notes[0]).toContain('5 / 6')
  expect(audit().issues).toMatchObject([{ category: 'review', title: '法兰厚度 · 气泡待核' }])
})

it.each([
  { source: 'DIMENSION', category: 'dimension' }, { category: 'dimension' }, { source: undefined },
  { raw_callout: '0.020000001' }, { raw_callout: 'Ø0.02' }, { nominal: 0.0200000001 },
  { unit: 'μm' }, { layer: 'NOTES' }, { xy: [-68, -235] }, { source_handle: 'FF' },
])('平面度候选证据 %j 存疑时保留待核，独立回读不能抵消矛盾', (patch) => {
  const result = fixture().audit({ ...text, ...patch })
  expect(result.verifiedText).toEqual([])
  expect(result.notes[0]).toContain('5 / 6')
  expect(result.issues).toMatchObject([{ category: 'review', title: '基体正面平面度 · 气泡待核' }])
  expect(result.issues[0]?.location).toContain('句柄 AA')
})

it('数值格回读缺失或与检验值存在微小差异时不能凭候选补证', () => {
  const { readback, audit } = fixture()
  const reading = readback.dimensions.at(-1)!
  reading.value += 1e-10
  expect(audit(text).notes[0]).toContain('5 / 6')
  readback.dimensions.pop()
  expect(audit({ ...text, source_handle: undefined }).notes[0]).toContain('5 / 6')
  expect(audit().verifiedText).toEqual([])
})
