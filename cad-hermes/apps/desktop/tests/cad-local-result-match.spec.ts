import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as features from '../src/cad-feature-sheet.ts'
import { readDrawingAudit } from '../src/cad-audit-read.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, flangeVersion } from '../src/cad-flange-manifest.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { CadLocalResultStore } from '../src/cad-local-result-store.ts'

const session = 'session/one'
const dwg = 'AC1032'.padEnd(1200)
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const digest = hash(dwg)
let root: string
let directory: string
let store: CadLocalResultStore

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'halv-match-')))
  directory = join(root, 'results')
  store = new CadLocalResultStore(directory, root)
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

async function delivery(bytes = dwg, legacy = false) {
  const folder = await mkdtemp(join(root, 'HALV-CAD-'))
  const dwgPath = join(folder, '法兰.dwg')
  const path = join(folder, '图纸特性.json')
  const jobId = randomUUID()
  const drawingId = legacy ? jobId : randomUUID()
  const flange = flangeVersion.parse({
    drawingId, ...(!legacy && { parentId: drawingId }),
    recipe: {
      units: 'mm', outerDiameter: 200, boreDiameter: 100, pitchDiameter: 150, holeDiameter: 18,
      holeCount: 4, startAngleDegrees: 30, direction: 'counterclockwise',
    },
  })
  const drawing = parseLocalDrawing(JSON.stringify(flangeManifest(flange, !legacy, !legacy)))
  const dimensions = drawing.entities.flatMap((item, index) => {
    if (item.type !== 'linear_dimension' && item.type !== 'angular_dimension') return []
    return [{ dimensionId: item.id, value: item.expected, handle: (index + 1).toString(16), anchor: item.base }]
  })
  const cadReadback = { schemaVersion: 1, dwgSha256: hash(bytes).toUpperCase(), dimensions }
  const sheet = { versionId: jobId, flange, drawing, cadReadback,
    ...(!legacy && { inspection: flangeInspection(jobId, flange, drawing) }) }
  const publish = async (content: unknown) => {
    const json = JSON.stringify(content)
    await writeFile(path, json)
    return hash(json)
  }
  await writeFile(dwgPath, bytes)
  const record = { jobId, flange, dwgPath, summary: '已回读', featureHash: await publish(sheet),
    ...(!legacy && { inputHash: hash(JSON.stringify({ drawing, flange })) }) }
  return { record, sheet, path, publish, expected: { jobId, flange } }
}

it('locates a saved audit by native handle, enforcing ownership and both file digests', async () => {
  const { record, sheet, publish, path } = await delivery()
  const dimension = sheet.cadReadback.dimensions[0]
  if (!dimension) throw new Error('法兰缺少回读尺寸')
  const maiyulaoAudit = {
    status: 'completed', version: '13.4.0', total_dims: 4, dim_anomalies_total: 1, degraded: false,
    dim_anomalies: [{ handle: '00' + dimension.handle, shown: '250', measured_cad: 180, layer: 'DIMENSIONS' }],
    spec_audit: { error_count: 0, warning_count: 0, truncated: false, findings: [] },
  }
  const featureHash = await publish({ ...sheet, maiyulaoAudit })
  await store.save(session, { ...record, featureHash, auditSummary: '尺寸异常 1 项。' })
  const reopened = new CadLocalResultStore(directory, root)
  const request = { action: 'audit-read', jobId: record.jobId, sessionId: session }
  const audit = await readDrawingAudit(request, reopened, root)
  expect(audit).toMatchObject({ completed: true, partial: false, name: '法兰.dwg', anomalies: 1, errors: 0 })
  expect(audit.issues[0]?.detail).toContain('图上标注 250 · 几何回读 180')
  expect(audit.issues[0]?.location).toContain('坐标')
  expect(await reopened.list(session, [])).toMatchObject([{ jobId: record.jobId, hasAudit: true }])
  await expect(readDrawingAudit({ ...request, sessionId: 'another' }, reopened, root)).rejects.toThrow('所选图版')
  await expect(readDrawingAudit({ ...request, action: 'audit-recheck' }, reopened, root)).rejects.toThrow('启用')
  await writeFile(record.dwgPath, dwg + 'changed')
  await expect(readDrawingAudit(request, reopened, root)).rejects.toThrow('摘要')
  await writeFile(path, '{}')
  await expect(readDrawingAudit(request, reopened, root)).rejects.toThrow('清单已变化')
})

it('locates missing callouts, mismatched values and coincident geometry independently of the kernel counts', async () => {
  const { record, sheet, publish } = await delivery()
  const maiyulaoAudit = {
    status: 'completed', version: '13.4.0', total_dims: 4, dim_anomalies_total: 0, degraded: false,
    spec_audit: { error_count: 0, warning_count: 0, truncated: false, findings: [] },
  }
  const request = { action: 'audit-read', jobId: record.jobId, sessionId: session }
  const characteristic = sheet.inspection?.characteristics.find(row => row.dimensionId === 'outer-dimension')
  if (!sheet.inspection || !characteristic) throw new Error('缺少外径检验特性')
  const inspection = { ...sheet.inspection, characteristics: [
    { ...characteristic, nominal: 202 }, { ...characteristic, name: '缺失尺寸', dimensionId: 'missing-dimension' },
  ] }
  const edge = { type: 'line', id: 'edge', layer: 'OUTLINE', start: [10, 3], end: [12, 8] }
  const circle = { type: 'circle', id: 'ring', layer: 'OUTLINE', center: [5, 6], radius: 10 }
  const entities = [...sheet.drawing.entities, edge, circle, { ...edge, id: 'axis', layer: 'CENTER' },
    { ...edge, id: 'reversed', start: edge.end, end: edge.start }, { ...circle, id: 'repeated' }]
  const featureHash = await publish({ ...sheet, maiyulaoAudit, inspection, drawing: { ...sheet.drawing, entities } })
  await store.save(session, { ...record, featureHash, auditSummary: '文件规范检查完成' })
  const audit = await readDrawingAudit(request, store, root)
  expect(audit).toMatchObject({ errors: 0, warnings: 0, anomalies: 0 })
  expect(audit.issues.map(issue => issue.title)).toEqual([
    '外径 · 数值不符', '缺失尺寸 · 缺少标注', '同层直线重合', '同层圆重合',
  ])
  expect(audit.issues.every(issue => issue.category === 'review')).toBe(true)
  expect(audit.issues[0]?.location).toContain('端视图')
  expect(audit.issues[1]?.location).toContain('missing-dimension')
  expect(audit.issues[2]?.detail).toContain('edge 与 reversed')
  expect(audit.issues[3]?.detail).toContain('ring 与 repeated')
})

it('checks inspection coverage by native source even when the candidate and feature counts agree', async () => {
  const { record, sheet, publish } = await delivery()
  const rows = sheet.inspection?.characteristics
  if (!rows) throw new Error('缺少检验清单')
  const balloons = rows.map((row, index) => {
    const reading = sheet.cadReadback.dimensions.find(item => item.dimensionId === row.dimensionId)
    if (!reading) throw new Error('缺少尺寸回读')
    return {
      raw_callout: String(row.nominal), nominal: row.nominal, layer: 'DIMENSIONS', unit: 'mm',
      ...(index ? { handle: '00' + reading.handle } : { xy: reading.anchor }),
    }
  })
  const pmi = { ok: true, layout: 'Model', degraded: false, balloon_count: balloons.length, balloons }
  const report = {
    status: 'completed', version: '13.4.0', total_dims: rows.length, dim_anomalies_total: 0, degraded: false,
    spec_audit: { error_count: 0, warning_count: 0, truncated: false, findings: [] }, mcad: { pmi },
  }
  const read = async () => {
    const featureHash = await publish({ ...sheet, maiyulaoAudit: report })
    await store.save(session, { ...record, featureHash, auditSummary: '文件规范检查完成' })
    return readDrawingAudit({ action: 'audit-read', jobId: record.jobId, sessionId: session }, store, root)
  }
  const valid = await read()
  expect(valid.notes).toContain('气泡候选已关联 4 / 4 项检验特性。')
  expect(valid.issues).toEqual([])
  const [first, second, third] = balloons
  if (!first || !second || !third) throw new Error('缺少法兰候选')
  first.layer = 'NOTES'
  second.nominal += 1
  third.unit = '°'
  const changed = await read()
  expect(changed.notes).toContain('气泡候选已关联 1 / 4 项检验特性。')
  expect(changed.issues.map(item => item.detail).join(' ')).toMatch(/同图层标注位置.*未找到同版原图.*几何回读.*候选单位/u)
})

it('核对首孔方向参考角和原生度数，检验特性仅统计加工尺寸', async () => {
  const { record, sheet, publish } = await delivery()
  const angle = sheet.cadReadback.dimensions.find(row => row.dimensionId === 'pattern-g1-angle-dimension')
  if (!angle) throw new Error('缺少首孔角回读')
  const balloons = sheet.cadReadback.dimensions.map(row => ({
    raw_callout: String(row.value) + (row === angle ? '°' : ''), nominal: row.value, unit: row === angle ? 'deg' : 'mm',
    layer: 'DIMENSIONS', xy: row.anchor,
  }))
  const candidate = balloons.find(row => row.unit === 'deg')
  if (candidate?.nominal === undefined) throw new Error('缺少角度候选或原生读数')
  const report = {
    status: 'completed', version: '13.4.0', total_dims: balloons.length, dim_anomalies_total: 0, degraded: false,
    spec_audit: { error_count: 0, warning_count: 0, truncated: false, findings: [] },
    mcad: { pmi: { ok: true, layout: 'Model', degraded: false, balloon_count: balloons.length, balloons } },
  }
  const read = async () => {
    const featureHash = await publish({ ...sheet, maiyulaoAudit: report })
    await store.save(session, { ...record, featureHash, auditSummary: '已审图' })
    return readDrawingAudit({ action: 'audit-read', jobId: record.jobId, sessionId: session }, store, root)
  }
  const valid = await read()
  expect(valid.issues).toEqual([])
  expect(valid.notes).toEqual(['气泡候选已关联 4 / 4 项检验特性。', '参考尺寸单列 · G1 首孔角'])
  candidate.unit = 'mm'
  expect((await read()).issues).toMatchObject([{ title: 'G1 首孔角 · 气泡待核', detail: '候选单位与参考尺寸不符。' }])
  candidate.unit = 'deg'
  candidate.nominal += 1
  expect((await read()).issues[0]?.detail).toContain('几何回读')
  candidate.nominal = angle.value
  candidate.xy = [angle.anchor[0] + 1, angle.anchor[1]]
  expect((await read()).issues[0]?.title).toBe('未关联候选 · 30°')
})

it('resumes only the latest verified panel delivery for the same upload and account', async () => {
  const { record, expected } = await delivery()
  const reviewOrigin = hash('account/session/upload/turn')
  await store.save(session, { ...record, reviewOrigin })
  const reopened = new CadLocalResultStore(directory, root)
  expect(await reopened.reviewParent(session, reviewOrigin)).toEqual(expected)
  await expect(reopened.reviewParent(session, hash('different'))).rejects.toThrow()
  expect(await reopened.reviewParent('other', reviewOrigin)).toBeNull()
  await writeFile(record.dwgPath, dwg + 'tampered')
  await expect(reopened.reviewParent(session, reviewOrigin)).rejects.toThrow()
  await reopened.save(session, (await delivery()).record)
  expect(await reopened.reviewParent(session, reviewOrigin)).toBeNull()
})

it('selects a persisted revision by its original bytes, independent of the latest job and file name', async () => {
  const first = await delivery()
  const other = await delivery(dwg + 'other')
  await store.save(session, first.record)
  await store.save(session, other.record)
  await store.save(session, { jobId: randomUUID(), summary: '普通图', dwgPath: first.record.dwgPath })
  const reopened = new CadLocalResultStore(directory, root)
  expect(await reopened.matchFlange(session, digest)).toEqual(first.expected)
  expect(await reopened.matchFlange(session, hash(dwg + 'other'))).toEqual(other.expected)
  expect(await reopened.matchFlange(session, hash('unrelated'))).toBeNull()
  expect(await reopened.matchFlange('session/two', digest)).toBeNull()
  for (const invalid of [digest.toUpperCase(), digest + '\n', digest.slice(1), 'g'.repeat(64)]) {
    expect(await reopened.matchFlange(session, invalid)).toBeNull()
  }
})

it('recovers a single-record legacy flange without pitch circle, angle view, input hash or inspection snapshot', async () => {
  const { record, expected } = await delivery(dwg, true)
  const path = join(root, hash(session) + '.json')
  await writeFile(path, JSON.stringify({ ...record, sessionId: session, version: 1 }))
  expect(await new CadLocalResultStore(root, root).matchFlange(session, digest)).toEqual(expected)
})

it('ignores recovered paths and an in-memory latest result after its persisted record disappears', async () => {
  const { record } = await delivery()
  await store.list(session, [{ dwgPath: record.dwgPath, turn: 1 }])
  expect(await store.matchFlange(session, digest)).toBeNull()
  await store.save(session, record)
  await unlink(join(directory, hash(session) + '.json'))
  expect(store.current(session)).toBeDefined()
  expect(await store.matchFlange(session, digest)).toBeNull()
})

it('requires one unique verified version even after warming the lookup', async () => {
  const first = await delivery()
  const second = await delivery()
  await store.save(session, first.record)
  expect(await store.matchFlange(session, digest)).toEqual(first.expected)
  await store.save(session, second.record)
  expect(await store.matchFlange(session, digest)).toBeNull()
})

it('rejects a competing version saved during verification and rechecks only possible hits', async () => {
  const first = await delivery()
  const other = await delivery(dwg + 'other')
  const competing = await delivery()
  await store.save(session, first.record)
  await store.save(session, other.record)
  expect(await store.matchFlange(session, digest)).toEqual(first.expected)
  const read = features.readFeatureSheet
  const checked = vi.spyOn(features, 'readFeatureSheet').mockImplementationOnce(async (result) => {
    const snapshot = await read(result)
    await new CadLocalResultStore(directory, root).save(session, competing.record)
    return snapshot
  })
  expect(await store.matchFlange(session, digest)).toBeNull()
  expect(checked).toHaveBeenCalledTimes(1)
  expect(checked).toHaveBeenCalledWith(expect.objectContaining({ jobId: first.record.jobId }))
})

it('rechecks original and feature bytes on every hit, including missing files', async () => {
  const { record, expected, path, sheet, publish } = await delivery()
  await store.save(session, { ...record, pdfSource: { dwgHash: digest } })
  expect(await store.matchFlange(session, digest)).toEqual(expected)
  await writeFile(record.dwgPath, dwg + 'changed')
  expect(await store.matchFlange(session, digest)).toBeNull()
  expect(await store.matchFlange(session, hash(dwg + 'changed'))).toBeNull()
  await writeFile(record.dwgPath, dwg)
  await publish({ ...sheet, extra: true })
  expect(await store.matchFlange(session, digest)).toBeNull()
  await unlink(path)
  expect(await store.matchFlange(session, digest)).toBeNull()
  await publish(sheet)
  await unlink(record.dwgPath)
  expect(await store.matchFlange(session, digest)).toBeNull()
})

it('rejects inconsistent stored recipe, input hash, PDF source and missing feature hash', async () => {
  const { record } = await delivery()
  const { featureHash, ...partial } = record
  const flange = { ...record.flange, recipe: { ...record.flange.recipe, holeCount: 6 } }
  for (const invalid of [partial, { ...record, flange }, { ...record, inputHash: digest },
    { ...record, pdfSource: { dwgHash: hash('stale') } }, { ...record, featureHash: hash(featureHash) }]) {
    await store.save(session, invalid)
    expect(await store.matchFlange(session, digest)).toBeNull()
  }
})

it('checks version identity, geometry and native dimensions even with a matching feature hash', async () => {
  const { record, sheet, publish } = await delivery()
  const { cadReadback, drawing } = sheet
  const dimensions = cadReadback.dimensions.map(item => ({ ...item, value: 1 }))
  const entities = drawing.entities.map(item => item.type === 'circle' ? { ...item, radius: 5 } : item)
  for (const change of [
    { versionId: randomUUID() }, { drawing: { ...drawing, drawing_id: randomUUID() } },
    { drawing: { ...drawing, entities } }, { cadReadback: null },
    { cadReadback: { ...cadReadback, dimensions } }, { cadReadback: { ...cadReadback, dimensions: [] } },
    { cadReadback: { ...cadReadback, dwgSha256: hash('stale') } },
  ]) {
    const featureHash = await publish({ ...sheet, ...change })
    await store.save(session, { ...record, featureHash, inputHash: undefined })
    expect(await store.matchFlange(session, digest)).toBeNull()
  }
})
