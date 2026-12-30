import { expect, it } from 'vitest'
import { auditBalloonCandidates } from '../src/cad-audit-balloons.ts'
import { auditCandidateLinks } from '../src/cad-audit-links.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { readbackSchema } from '../src/cad-readback.ts'
import { stemInspection, stemManifest, stemRecipe } from '../src/cad-stem-manifest.ts'

const drawingId = '637d462d-3061-40ec-a69b-a439544eb092'
const versionId = '55b08e4f-8305-4ebc-a3af-e08945181154'
const angleId = 'countersink-angle-dimension'

function candidates(balloons: unknown[]) {
  return auditBalloonCandidates({
    mcad: { pmi: { ok: true, layout: 'Model', balloons } }, dim_anomalies: [], dim_anomalies_total: 0,
  }).candidates
}

function nativeAngle(value: number, patch: Record<string, unknown>) {
  const layer = 'DIMENSIONS'
  const anchor = [37.5, -116.3846930475014]
  const drawing = { drawing_id: drawingId, entities: [{ id: angleId, type: 'angular_dimension', layer, expected: value }] }
  const readback = readbackSchema.parse({
    schemaVersion: 1, dwgSha256: 'a'.repeat(64), dimensions: [{ dimensionId: angleId, handle: 'DD', anchor, value }],
  })
  const snapshot = { bytes: Buffer.alloc(0), sheet: { versionId, drawing }, drawing, readback }
  const labels = new Map([[angleId, { name: '沉孔全角', unit: '°', nominal: value }]])
  const rows = candidates([{
    category: 'dimension', layer, xy: anchor, raw_callout: String(value) + '°', nominal: value, unit: 'deg', ...patch,
  }])
  return auditCandidateLinks(snapshot, labels, rows)
}

it.each([
  { raw_callout: '60°' }, { raw_callout: '90 mm' }, { raw_callout: '90° / 60°' },
  { source: 'TEXT' }, { source: 'MText', source_handle: 'DD' }, { category: 'text' },
  { source_handle: 'DD', xy: [37.5, -117] }, { source_handle: 'DD', layer: 'NOTES' },
])('90° 原生角与候选证据 %j 冲突时定位原始句柄', (patch) => {
  const result = nativeAngle(90, patch)
  expect(result.notes[0]).toContain('0 / 1')
  expect(result.issues).toMatchObject([{ category: 'review', title: '沉孔全角 · 气泡待核' }])
  expect(result.issues[0]?.location).toContain('句柄 DD')
})

it('保留真实沉孔的浮点尾差，原文按显示位数核对，数值仍与几何回读独立比对', () => {
  const actual = nativeAngle(82.50000000000006, { xy: [37.5, -116.38469304750139], raw_callout: '82.5°', nominal: 82.5 })
  expect(actual.issues).toEqual([])
  expect(nativeAngle(82.45678912, { raw_callout: '82.46°' }).issues).toEqual([])
  expect(nativeAngle(82.45678912, { raw_callout: '82.460°' }).notes[0]).toContain('0 / 1')
  expect(nativeAngle(82.45678912, { raw_callout: '82.46°', nominal: 83 }).issues[0]?.detail).toContain('几何回读')
  expect(nativeAngle(89.99999999999994, { raw_callout: '60°', nominal: 90 }).issues[0]?.detail)
    .toBe('候选原文 60° · 几何回读 90°')
  expect(nativeAngle(90, { raw_callout: '90', source_handle: 'DD', layer: undefined, xy: undefined }).issues).toEqual([])
})

function stemNotes(recipe: ReturnType<typeof stemRecipe.parse>, parameter: string) {
  const drawing = parseLocalDrawing(JSON.stringify(stemManifest(recipe, drawingId)))
  const inspection = stemInspection(recipe, drawingId)
  const labels = new Map(inspection.characteristics.filter(item => item.parameter === parameter)
    .map(item => [item.dimensionId, item]))
  const sheet = { versionId, stem: { recipe, drawingId }, drawing: { drawing_id: drawingId, entities: drawing.entities }, inspection }
  const snapshot = { bytes: Buffer.alloc(0), sheet, drawing, readback: undefined }
  const notes: NonNullable<Parameters<typeof auditCandidateLinks>[3]> = []
  for (const entity of drawing.entities) {
    if (entity.type !== 'text' || !entity.id || !labels.has(entity.id)) continue
    notes.push({
      source_document_id: 0, space: 'Model', block_path: [], etype: 'TEXT', layer: 'NOTES',
      handle_hex: 'A' + String(notes.length + 1), text: entity.text,
      points: [entity.insert], height: entity.height, rotation_deg: 0,
    })
  }
  return { snapshot, labels, notes }
}

function stemAngles(chamfer = false) {
  const square = { length: 18, side: 14, angleDegrees: 15 }
  const recipe = stemRecipe.parse({ units: 'mm', segments: [
    { length: 50, diameter: 30, square },
    { length: 70, diameter: 40, ...(chamfer ? { chamfer: { size: 2, angleDegrees: 45 } } : { square }) },
  ] })
  const { snapshot, labels, notes } = stemNotes(recipe, 'angleDegrees')
  const rows = notes.map(note => ({
    source: 'TEXT', source_handle: note.handle_hex, raw_callout: note.text,
    xy: note.points[0], layer: note.layer, nominal: 15, unit: 'deg',
  }))
  const [left, right] = rows
  if (!left || !right) throw new Error('缺少两端详图文字')
  function audit(balloons: unknown[]) {
    return auditCandidateLinks(snapshot, labels, candidates(balloons), notes)
  }
  return { left, right, audit }
}

it('两端同文时交换候选坐标，两个句柄都待核，不能回退到独立文字计数', () => {
  const { left, right, audit } = stemAngles()
  expect(audit([left, right]).issues).toEqual([])
  const result = audit([{ ...left, xy: right.xy }, { ...right, xy: left.xy }])
  expect(result.notes[0]).toContain('0 / 2')
  expect(result.issues).toHaveLength(2)
  for (const issue of result.issues) expect(issue.detail).toContain('坐标')
  expect(result.issues[0]?.location).toContain('A1')
  expect(result.issues[1]?.location).toContain('A2')
})

it('同句柄的冲突图层和显式角度分别待核，省略的坐标、图层不构成冲突', () => {
  const { left, right, audit } = stemAngles()
  const result = audit([{ ...left, layer: 'DIMENSIONS' }, { ...right, nominal: 30, unit: '°' }])
  expect(result.notes[0]).toContain('0 / 2')
  expect(result.issues[0]?.detail).toContain('图层')
  expect(result.issues[1]?.detail).toContain('30°')
  expect(audit([{ ...left, xy: undefined, layer: undefined }, right]).issues).toEqual([])
})

it('复合倒角文字允许内核解析出倒角长度，显式角度仍要核对', () => {
  const { left, right, audit } = stemAngles(true)
  expect(right.raw_callout).toBe('2×45°')
  const note = { ...right, source_handle: undefined }
  expect(audit([left, { ...note, nominal: 2, unit: 'mm' }]).issues).toEqual([])
  expect(audit([left, { ...note, nominal: 45, unit: 'deg' }]).issues).toEqual([])
  expect(audit([left, { ...note, nominal: 30, unit: 'deg' }]).notes[0]).toContain('1 / 2')
})

function threads() {
  const inner = { kind: 'internal', diameter: 8, pitch: 1.25, grade: '6H', hand: 'right', length: 12,
    drillDiameter: 6.8, drillDepth: 16, tipDepth: 1.8 }
  const outer = { kind: 'external', diameter: 24, pitch: 2, grade: '6g', hand: 'left', length: 16, rootDiameter: 21 }
  const recipe = stemRecipe.parse({ units: 'mm', segments: [
    { diameter: 30, length: 50, thread: inner }, { diameter: 40, length: 90 }, { diameter: 24, length: 40, thread: outer },
  ] })
  const parsed = stemNotes(recipe, 'pitch')
  const [left, right] = parsed.notes
  if (!left || !right) throw new Error('缺少两端螺纹注记')
  const balloons = [
    { category: 'thread', layer: 'NOTES', xy: left.points[0], raw_callout: 'M8×1.25-6H' },
    { category: 'thread', layer: 'NOTES', xy: right.points[0], raw_callout: 'M24×2-6g' },
  ]
  return { ...parsed, left, right, balloons }
}

it('气泡只提取螺纹规格时，按独立 DWG 注记核对内外螺纹旋向，每项只计一次', () => {
  const { snapshot, labels, notes, balloons } = threads()
  const rows = candidates(balloons)
  const result = auditCandidateLinks(snapshot, labels, rows, notes)
  expect(result.issues).toEqual([])
  expect(result.notes).toEqual(['气泡候选已关联 2 / 2 项检验特性。', 'M8×1.25-6H 右旋 · 句柄 A1', 'M24×2-6g 左旋 · 句柄 A2'])
  expect(auditCandidateLinks(snapshot, labels, rows).issues).toHaveLength(2)
  expect(auditCandidateLinks(snapshot, labels, rows, null).issues).toHaveLength(2)
  expect(auditCandidateLinks(snapshot, labels, [], notes).verifiedText).toHaveLength(2)
})

it.each([
  { raw_callout: 'M8×1.25-6H 左旋' }, { raw_callout: 'M8×1-6H' }, { raw_callout: 'M8×1.25-6h' },
  { category: 'dimension' }, { source_handle: 'FE' },
])('螺纹候选 %j 与独立文字冲突时不能用原文覆盖矛盾', (patch) => {
  const { snapshot, labels, notes, balloons } = threads()
  const rows = candidates([{ ...balloons[0], ...patch }, balloons[1]])
  const result = auditCandidateLinks(snapshot, labels, rows, notes)
  expect(result.notes[0]).toContain('1 / 2')
  expect(result.issues).toHaveLength(1)
  expect(result.issues[0]?.location).toContain('句柄 A1')
})

it.each(['旋向', '重复', '螺距'])('螺纹气泡省略旋向时，原图或检验项的%s错误仍可定位', (kind) => {
  const { snapshot, labels, notes, left, balloons } = threads()
  const item = labels.get('stem-detail-1-thread-note-1')
  if (!item) throw new Error('缺少螺距特性')
  if (kind === '旋向') left.text = 'M8×1.25-6H 左旋'
  if (kind === '重复') notes.push({ ...left, handle_hex: 'AA' })
  if (kind === '螺距') item.nominal = 1
  const result = auditCandidateLinks(snapshot, labels, candidates(balloons), notes)
  expect(result.notes[0]).toContain('1 / 2')
  expect(result.issues[0]?.location).toContain('stem-detail-1-thread-note-1')
})
