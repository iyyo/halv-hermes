import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { readDrawingAudit } from '../src/cad-audit-read.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, flangeVersion } from '../src/cad-flange-manifest.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'

const primary = 'pattern-g1-angle-dimension'
const extra = 'pattern-g9-angle-dimension'
const referenceNote = '参考尺寸单列 · G1 首孔角、G9 首孔角'
const flange = flangeVersion.parse({
  drawingId: randomUUID(),
  recipe: {
    units: 'mm', outerDiameter: 200, boreDiameter: 60, thickness: 20,
    pitchDiameter: 160, holeCount: 4, holeDiameter: 12, startAngleDegrees: 45, direction: 'clockwise',
    countersink: { face: 'front', diameter: 18, angleDegrees: 90 },
    additionalGroups: [{ id: 'g9', holeCount: 6, pitchDiameter: 110, holeDiameter: 8,
      startAngleDegrees: 330, direction: 'counterclockwise' }],
  },
})

async function audit(conflicts: string[], omitted: string[], wrongUnit?: string) {
  const jobId = randomUUID()
  const drawing = parseLocalDrawing(JSON.stringify(flangeManifest(flange)))
  const inspection = flangeInspection(jobId, flange, drawing)
  const characteristics = [...inspection.characteristics, ...conflicts.map(dimensionId => ({
    dimensionId, name: '误列孔径', nominal: 12, unit: 'mm', reference: false,
  }))]
  const dimensions = drawing.entities.flatMap((row, index) => {
    if (row.type !== 'linear_dimension' && row.type !== 'angular_dimension') return []
    if (!row.id || row.expected === undefined) throw new Error('缺少原生标注')
    return [{ dimensionId: row.id, handle: (index + 1).toString(16), value: row.expected, anchor: row.base }]
  })
  const balloons = dimensions.filter(row => !omitted.includes(row.dimensionId)).map(row => ({
    source_handle: row.handle, raw_callout: String(row.value), nominal: row.value,
    unit: row.dimensionId.endsWith('-angle-dimension') && row.dimensionId !== wrongUnit ? 'deg' : 'mm',
  }))
  const maiyulaoAudit = {
    version: '1', status: 'completed', degraded: false, total_dims: dimensions.length, dim_anomalies_total: 0,
    spec_audit: { error_count: 0, warning_count: 0, findings: [], truncated: false },
    mcad: { pmi: { ok: true, degraded: false, layout: 'Model', balloon_count: balloons.length, balloons } },
  }
  const folder = await mkdtemp(join(await realpath(tmpdir()), 'halv-flange-audit-'))
  onTestFinished(() => rm(folder, { recursive: true, force: true }))
  const dwgPath = join(folder, '法兰.dwg')
  const dwg = 'AC1032 flange'
  const cadReadback = { schemaVersion: 1, dwgSha256: createHash('sha256').update(dwg).digest('hex'), dimensions }
  const sheet = JSON.stringify({
    versionId: jobId, flange, drawing, inspection: { ...inspection, characteristics }, cadReadback, maiyulaoAudit,
  })
  await writeFile(dwgPath, dwg)
  await writeFile(join(folder, '图纸特性.json'), sheet)
  const featureHash = createHash('sha256').update(sheet).digest('hex')
  const read = async () => ({ jobId, flange, dwgPath, featureHash, summary: '法兰', auditSummary: '已审图' })
  return readDrawingAudit({ action: 'audit-read', jobId, sessionId: 'flange' }, { read }, folder)
}

it('主组用途冲突时仍关联 G9 的 330° 示意对应的 30° 原生角，两个参考角都单列', async () => {
  const result = await audit([primary], [])
  expect(result).toMatchObject({ dimensions: 11, candidates: 11 })
  expect.soft(result.notes).toContain('气泡候选已关联 9 / 9 项检验特性。')
  expect(result.issues).toMatchObject([{ category: 'review', title: 'G1 首孔角用途冲突', location: primary }])
  expect(result.notes).toContain(referenceNote)
})

it('两组误列为加工项时逐组报冲突，参考角无候选也不报缺失', async () => {
  const result = await audit([extra, primary], [primary, extra])
  expect.soft(result.notes).toEqual(['图纸特性和轮廓有 2 项待核对。', '气泡候选已关联 9 / 9 项检验特性。', referenceNote])
  expect(result.issues).toMatchObject([
    { title: 'G1 首孔角用途冲突', location: primary },
    { title: 'G9 首孔角用途冲突', location: extra },
  ])
})

it('前组冲突后仍按参考角检查后组候选单位', async () => {
  const result = await audit([primary], [primary], extra)
  expect(result.issues).toMatchObject([
    { title: 'G1 首孔角用途冲突' },
    { title: 'G9 首孔角 · 气泡待核', detail: '候选单位与参考尺寸不符。' },
  ])
  expect(result.issues[1]?.location).toContain('排孔方向示意 · ' + extra)
})

it('无冲突时两个参考角均可缺省候选', async () => {
  const result = await audit([], [primary, extra])
  expect(result.issues).toEqual([])
  expect(result.notes).toEqual(['气泡候选已关联 9 / 9 项检验特性。', referenceNote])
})

it('用途冲突时仍将 90° 沉孔全角计入加工项，缺少该候选时保留缺口和定位', async () => {
  const result = await audit([primary], [primary, extra, 'countersink-angle-dimension'])
  expect(result.notes).toContain('气泡候选已关联 8 / 9 项检验特性。')
  expect(result.notes).toContain(referenceNote)
  expect(result.notes).toContain('原图 11 个尺寸，去重后 8 个气泡候选，请核对参考尺寸及未识别标注。')
  expect(result.issues).toHaveLength(2)
  expect(result.issues[0]?.title).toBe('G1 首孔角用途冲突')
  expect(result.issues[1]?.location).toContain('countersink-angle-dimension')
})
