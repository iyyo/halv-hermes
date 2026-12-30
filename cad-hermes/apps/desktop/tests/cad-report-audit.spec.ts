/** 通过同一版阀杆的清单、DWG 摘要和原生回读验证报告拦截范围。 */
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { drawingBalloons } from '../src/cad-balloon.ts'
import { balloonCandidates } from '../src/cad-balloon-candidates.ts'
import { balloonSource } from '../src/cad-balloon-contract.ts'
import { layoutBalloons } from '../src/cad-balloon-layout.ts'
import { saveCadDownload } from '../src/cad-file-open.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { CadLocalResultStore } from '../src/cad-local-result-store.ts'
import { requestCadManagement } from '../src/cad-management.ts'
import type { CadMeasurementArchive } from '../src/cad-measurement-archive.ts'
import { stemVersion } from '../src/cad-part-version.ts'
import { drawingReport } from '../src/cad-report.ts'
import { stemInspection, stemManifest } from '../src/cad-stem-manifest.ts'

vi.mock('../src/cad-management.ts', () => ({ requestCadManagement: vi.fn() }))
vi.mock('../src/cad-file-open.ts', () => ({ saveCadDownload: vi.fn() }))

const post = vi.mocked(requestCadManagement)
const archive = { ensureArchive: vi.fn<CadMeasurementArchive['ensureArchive']>() }
const origin = new URL('https://example.test')
const sessionId = 'audit-report'
const jobId = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
const id = '633bad22-66c1-4c84-8a40-df8bfa1caf4c'
const requestId = '1953f872-7adc-48be-bbd7-5aea7019a556'
const target = { jobId, operation: '精加工', mode: 'group' } as const
const selection = { ...target, revision: 1, batch: 'B1', piece: '01', requestId }
const create = { ...selection, sessionId, action: 'report-create' }
const download = { ...target, id, sessionId, action: 'report-download' }
const meta = { ...selection, id, createdAt: '2026-12-29T09:00:00Z', pointCount: 6, measuredCount: 0 }
const edited = { raw_callout: '250', layer: 'DIMENSIONS', xy: [90, -45], balloon_no: 7 }
const mismatch = {
  handle: '006d', kind: 'manual_override_mismatch', layer: 'DIMENSIONS', x: 90, y: -45,
  measured_cad: 180, shown: '250',
}
const stem = stemVersion.parse({ drawingId: jobId, recipe: { units: 'mm', segments: [
  { diameter: 30, length: 50 }, { diameter: 40, length: 90, designation: 'k6' }, { diameter: 24, length: 40 },
] } })
const drawing = parseLocalDrawing(JSON.stringify(stemManifest(stem.recipe, jobId)))
const inspection = stemInspection(stem.recipe, jobId)
const dimensions = drawing.entities.flatMap((entity, index) => {
  if (entity.type !== 'linear_dimension' || !entity.id || !entity.expected) return []
  const handle = entity.id === 'total-length' ? '6D' : (index + 1).toString(16)
  return [{ dimensionId: entity.id, handle, anchor: entity.base, value: entity.expected }]
})
let root: string

beforeAll(async () => { root = await mkdtemp(join(tmpdir(), 'halv-report-audit-')) })
afterAll(async () => { await rm(root, { recursive: true, force: true }) })
beforeEach(() => {
  post.mockReset()
  archive.ensureArchive.mockReset().mockResolvedValue(undefined)
  vi.mocked(saveCadDownload).mockReset()
})

function audit(balloons: unknown[], anomalies: unknown[]) {
  return {
    status: 'completed', version: '13.4.0', total_dims: 7, degraded: false,
    dim_anomalies: anomalies, dim_anomalies_total: anomalies.length, dim_anomalies_truncated: false,
    mcad: { pmi: { ok: true, degraded: false, layout: 'Model', balloons, balloon_count: balloons.length } },
    spec_audit: { error_count: 0, warning_count: 0, findings: [], truncated: false },
  }
}

async function deliver(maiyulaoAudit: unknown) {
  const folder = await mkdtemp(join(root, 'HALV-CAD-'))
  const store = new CadLocalResultStore(join(folder, 'records'), root)
  const dwgPath = join(folder, '阀杆.dwg')
  const dwg = Buffer.from('AC1015'.padEnd(1200))
  const cadReadback = { schemaVersion: 1, dwgSha256: createHash('sha256').update(dwg).digest('hex'), dimensions }
  const bytes = JSON.stringify({ versionId: jobId, stem, drawing, inspection, cadReadback, maiyulaoAudit })
  await writeFile(dwgPath, dwg)
  await writeFile(join(folder, '图纸特性.json'), bytes)
  const featureHash = createHash('sha256').update(bytes).digest('hex')
  await store.save(sessionId, { jobId, stem, dwgPath, featureHash, summary: '阀杆' })
  return store
}

function respond(...entries: unknown[]) {
  for (const data of entries) post.mockResolvedValueOnce(Response.json({ code: 200, data }))
}

async function savedPlan(store: CadLocalResultStore) {
  const request = { action: 'balloon-source', sessionId, jobId }
  const source = balloonSource.parse(await drawingBalloons(request, store, archive))
  const { candidates } = balloonCandidates(source, target.mode)
  const marks = layoutBalloons(source.scene, candidates, [], true)
  const rows = marks.map(({ key, number, signature, center, locked }) =>
    ({ key, number, signature, center, locked, retired: false }))
  return { ...target, rows, revision: 1 }
}

it('blocks creation and both frozen downloads before archive, remote requests or file writes', async () => {
  const store = await deliver(audit([edited], [mismatch]))
  for (const input of [create, { ...create, mode: 'hole' }, { ...download, format: 'xlsx' }, { ...download, format: 'svg' }]) {
    await expect(drawingReport(input, store, archive, origin)).rejects.toThrow(
      new RegExp('图版 ' + jobId + '.*手改尺寸冲突.*句柄 6D.*重新出图', 'u'))
  }
  expect(archive.ensureArchive).not.toHaveBeenCalled()
  expect(post).not.toHaveBeenCalled()
  expect(saveCadDownload).not.toHaveBeenCalled()
})

it('blocks explicit high-risk dimensions with or without a corresponding balloon', async () => {
  const severe = { ...mismatch, kind: 'numeric_scale_mismatch', severity: 'high' }
  for (const report of [audit([edited], [severe]), { ...audit([], [severe]), mcad: null }]) {
    const store = await deliver(report)
    await expect(drawingReport(create, store, archive, origin)).rejects.toThrow(/高危尺寸异常.*句柄 6D/u)
    await expect(drawingReport({ ...download, format: 'svg' }, store, archive, origin)).rejects.toThrow('高危尺寸异常')
  }
  expect(post).not.toHaveBeenCalled()
  expect(saveCadDownload).not.toHaveBeenCalled()
})

it('combines matched and unmatched hazards, listing each original handle once', async () => {
  const other = { handle: '0x00AB', severity: 'critical', kind: 'numeric_scale_mismatch' }
  const store = await deliver(audit([edited], [mismatch, other, { ...other, severity: 'high' }]))
  await expect(drawingReport(create, store, archive, origin)).rejects.toThrow(
    /手改尺寸冲突、高危尺寸异常（句柄 6D、AB）.*图纸复核.*重新出图/u)
  expect(archive.ensureArchive).not.toHaveBeenCalled()
  expect(post).not.toHaveBeenCalled()
})

it('keeps balloon preview, draft editing and report history accessible on the flagged revision', async () => {
  const store = await deliver(audit([edited], [mismatch]))
  const plan = await savedPlan(store)
  const empty = { ...target, revision: 0, rows: [] }
  const page = { rows: [meta], total: 1 }
  respond(empty, empty, plan, page)
  const read = { ...target, sessionId, action: 'balloon-read' }
  await expect(drawingBalloons(read, store, archive, origin)).resolves.toMatchObject({ current: empty })
  const save = { ...plan, sessionId, requestId, action: 'balloon-save', revision: 0 }
  await expect(drawingBalloons(save, store, archive, origin)).resolves.toEqual(plan)
  const history = { ...target, sessionId, action: 'report-history', page: 1 }
  await expect(drawingReport(history, store, archive, origin)).resolves.toEqual(page)
})

it('accepts six inspection points for seven stem dimensions without inferring a reference conflict', async () => {
  const balloons = dimensions.filter(row => row.dimensionId !== 'total-length').map((row, index) => ({
    balloon_no: index + 1, raw_callout: String(row.value), xy: row.anchor, layer: 'DIMENSIONS',
  }))
  expect(dimensions).toHaveLength(7)
  expect(balloons).toHaveLength(6)
  const advisory = { ...mismatch, kind: 'manual_text_override', severity: 'low', shown: '(180)' }
  for (const report of [undefined, { status: 'unavailable' }, audit(balloons, []), audit(balloons, [advisory])]) {
    const store = await deliver(report)
    respond(await savedPlan(store), meta)
    await expect(drawingReport(create, store, archive, origin)).resolves.toEqual(meta)
  }
})
