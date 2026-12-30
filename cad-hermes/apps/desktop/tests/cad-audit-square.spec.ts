/** MY05 / MY09 方头历史版按保存的企标、详图和同版 DWG 复核。 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { readDrawingAudit } from '../src/cad-audit-read.ts'
import { readInspection } from '../src/cad-inspection-read.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { CadLocalResultStore, localResultView } from '../src/cad-local-result-store.ts'
import { stemVersion, type StemVersion } from '../src/cad-part-version.ts'
import { stemInspection, stemManifest } from '../src/cad-stem-manifest.ts'
import * as kernel from '../src/maiyulao-kernel.ts'
import * as rules from '../src/cad-rule.ts'

const sessionId = 'square-review'
const featureId = 'stem-detail-2-square'
const id = featureId + '-side-dimension'
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
afterEach(() => { vi.restoreAllMocks() })

function fixture(hit = true) {
  const drawingId = randomUUID()
  const ruleScope = { series: '阀杆系列 V1', operation: '精铣', end: 'right' }
  const squareRule = {
    ...ruleScope, version: 3, side: 14.5, location: '更改单 第 5 页', releaseId: randomUUID(),
    validFrom: '2025-01-01', validUntil: '2025-12-31',
  }
  const square = { length: 18, side: 14.5, angleDegrees: 30, original: '原图 □14.5' }
  const recipe = { units: 'mm', segments: [
    { length: 50, diameter: 30, square: { ...square, angleDegrees: 0 } },
    { length: 70, diameter: 40, square },
  ] }
  return stemFixture(stemVersion.parse({ drawingId, parentId: drawingId, recipe, ruleScope, ...(hit && { squareRule }) }))
}

function stemFixture(stem: StemVersion) {
  const { drawingId } = stem
  const versionId = randomUUID()
  const drawing = parseLocalDrawing(JSON.stringify(stemManifest(stem.recipe, drawingId, stem.squareRule)))
  const inspection = { ...stemInspection(stem.recipe, drawingId, stem.squareRule), versionId, parentId: drawingId }
  const dimensions = drawing.entities.flatMap((item, i) => item.type === 'linear_dimension' ? [{
    dimensionId: item.id, value: item.expected, handle: (256 + i).toString(16), anchor: item.base,
  }] : [])
  const dwg = 'AC1032'.padEnd(1200)
  const cadReadback = { schemaVersion: 1, dwgSha256: hash(dwg), dimensions }
  const notes = drawing.entities.flatMap((item, i) => item.type === 'text' && item.layer === 'NOTES' ? [{
    source_document_id: 0, space: 'Model', block_path: [], etype: 'TEXT', layer: item.layer,
    handle_hex: (512 + i).toString(16), text: item.text, points: [structuredClone(item.insert)], height: item.height, rotation_deg: 0,
  }] : [])
  const balloons = dimensions.filter(item => !inspection.characteristics.find(row =>
    row.dimensionId === item.dimensionId)?.reference).map(item => ({
    source_handle: item.handle, raw_callout: String(item.value), nominal: item.value, unit: 'mm',
  }))
  const report = {
    status: 'completed', version: '13.4.0', degraded: false, total_dims: dimensions.length, dim_anomalies_total: 0,
    spec_audit: { error_count: 0, warning_count: 0, truncated: false, findings: [] },
    mcad: { pmi: { ok: true, degraded: false, layout: 'Model', balloon_count: balloons.length, balloons } },
    drawingNotes: notes,
  }
  return { sheet: { versionId, stem, drawing, inspection, cadReadback }, dwg, report }
}

async function open(input: ReturnType<typeof fixture>, audit?: unknown) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'halv-audit-square-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const folder = await mkdtemp(join(root, 'HALV-CAD-'))
  const dwgPath = join(folder, '方头阀杆.dwg')
  const { versionId: jobId, stem } = input.sheet
  const json = JSON.stringify({ ...input.sheet, maiyulaoAudit: audit })
  await writeFile(dwgPath, input.dwg)
  await writeFile(join(folder, '图纸特性.json'), json)
  const saved = { jobId, stem, dwgPath, featureHash: hash(json), summary: '已回读', ...(audit !== undefined && { auditSummary: '已检查' }) }
  const directory = join(root, 'results')
  const active = join(root, 'skills')
  const skill = join(active, 'maiyulao-cad')
  await mkdir(skill, { recursive: true })
  await writeFile(join(skill, 'skill.json'), JSON.stringify({
    schemaVersion: 1, skillId: 'maiyulao-cad', runtime: { kind: 'host-tool', tools: ['halv_maiyulao_cad'] },
  }))
  await new CadLocalResultStore(directory, root).save(sessionId, saved)
  const store = new CadLocalResultStore(directory, root)
  const request = { jobId, sessionId }
  return {
    saved, store,
    audit: (action = 'audit-read') => readDrawingAudit({ action, ...request }, store, active),
    inspect: () => readInspection({ action: 'inspection-read', ...request }, store),
  }
}

it('历史图按右端冻结版本打开，两端同值仍分别核对，两向测点可读', async () => {
  const lookup = vi.spyOn(rules, 'resolveSquareRule').mockResolvedValue(null)
  const invoke = vi.spyOn(kernel, 'runKernel')
  const { saved, store, audit, inspect } = await open(fixture())
  expect(localResultView(saved).hasAudit).toBe(true)
  expect(await store.list(sessionId, [])).toMatchObject([{ hasAudit: true }])
  const result = await audit()
  expect(result).toMatchObject({ completed: false, localOnly: true, issues: [] })
  expect(result.notes.join('')).toContain('右端方头 · 阀杆系列 V1 · 精铣 · 本版企标 v3 · □14.5 mm · 更改单 第 5 页')
  expect(result.notes.join('')).toContain('2025-01-01 至 2025-12-31')
  const item = (await inspect()).characteristics.find(row => row.dimensionId === id)
  expect(item?.positions.map(point => point.angleDegrees)).toEqual([30, 120])
  expect(lookup).not.toHaveBeenCalled()
  expect(invoke).not.toHaveBeenCalled()
})

it('未命中手填与未选用企标的图版有明确区别', async () => {
  const { saved, audit, inspect } = await open(fixture(false))
  expect((await audit()).notes.join('')).toContain('出图时未命中企标')
  expect((await inspect()).ruleVersion).toBe('stem-machining/1')
  expect(localResultView({ ...saved, stem: { ...saved.stem, ruleScope: undefined } }).hasAudit).toBeUndefined()
  expect(localResultView({ ...saved, featureHash: undefined }).hasAudit).toBeUndefined()
})

it.each([true, false])('没有内核记录的螺纹图从历史清单查看原版要求，有 DWG 回读时可复查 %s', async (readback) => {
  const drawingId = randomUUID()
  const thread = { kind: 'external', diameter: 24, pitch: 2, grade: '6g', hand: 'left', length: 16, rootDiameter: 21 }
  const recipe = { units: 'mm', segments: [{ diameter: 40, length: 90 }, { diameter: 24, length: 40, thread }] }
  const input = stemFixture(stemVersion.parse({ drawingId, parentId: drawingId, recipe }))
  if (!readback) Reflect.deleteProperty(input.sheet, 'cadReadback')
  const { saved, store, audit } = await open(input)
  expect(localResultView(saved).hasAudit).toBe(true)
  expect(await store.list(sessionId, [])).toMatchObject([{ hasAudit: true }])
  const result = await audit()
  expect(result).toMatchObject({ localOnly: true, completed: false, notes: ['右端外螺纹 · 本版要求 M24×2-6g 左旋 · 螺距 2 mm'] })
  const invoke = vi.spyOn(kernel, 'runKernel')
  if (!readback) {
    expect(result.missingReadback).toBe(true)
    await expect(audit('audit-recheck')).rejects.toThrow('缺少回读记录')
    expect(invoke).not.toHaveBeenCalled()
    return
  }
  const { drawingNotes, ...report } = input.report
  invoke.mockResolvedValueOnce({ ok: true, ...report }).mockResolvedValueOnce({
    ok: true, active_layout: 'Model', degraded: false, truncated: false, invalid_entities_skipped: 0,
    total: drawingNotes.length, entities: drawingNotes,
  })
  const checked = await audit('audit-recheck')
  expect(checked).toMatchObject({ completed: true, partial: false, issues: [] })
  expect(checked.notes.join('')).toContain('M24×2-6g 左旋 · 句柄')
  expect((await audit()).localOnly).toBe(true)
})

it('早期企标图版只提供保存的清单依据，没有可信回读时拒绝执行内核复查', async () => {
  const input = fixture()
  Reflect.deleteProperty(input.sheet, 'cadReadback')
  const invoke = vi.spyOn(kernel, 'runKernel')
  const { audit } = await open(input)
  const local = await audit()
  expect(local).toMatchObject({ completed: false, localOnly: true, missingReadback: true, issues: [] })
  expect(local.notes.join('')).toContain('本版企标 v3')
  await expect(audit('audit-recheck')).rejects.toThrow('缺少回读记录')
  expect(invoke).not.toHaveBeenCalled()
})

it.each(['交换端侧', '重复标注', '缺右端', '缺右端测点'])('方头转角%s时不能显示全部关联或进入检验', async (kind) => {
  const input = fixture()
  const { characteristics } = input.sheet.inspection
  const [left, right] = characteristics.filter(row => row.parameter === 'angleDegrees')
  if (!left || !right) throw new Error('缺少方头转角检验项')
  if (kind === '交换端侧') {
    const saved = { featureId: left.featureId, viewId: left.viewId, positions: left.positions }
    Object.assign(left, { featureId: right.featureId, viewId: right.viewId, positions: right.positions })
    Object.assign(right, saved)
  }
  if (kind === '重复标注') right.dimensionId = left.dimensionId
  if (kind === '缺右端') characteristics.splice(characteristics.indexOf(right), 1)
  if (kind === '缺右端测点') right.positions.pop()
  const { audit, inspect } = await open(input, input.report)
  const result = await audit()
  expect(result.notes.join('')).not.toContain('已关联')
  expect(result.issues.some(item => item.detail.includes('转角检验项') && item.location.includes('右端'))).toBe(true)
  await expect(inspect()).rejects.toThrow('转角检验项')
})

it.each(['来源', '端侧', '关联', '测点', '重复', '图面', '棱边', '轮廓', '转角'])('定位并阻止方头%s错配进入检验', async (kind) => {
  const input = fixture()
  const { inspection, drawing } = input.sheet
  const target = inspection.characteristics.find(row => row.dimensionId === id)
  const feature = inspection.features.find(row => row.id === featureId)
  const requirement = drawing.requirements?.find(row => row.id === target?.requirementId)
  const span = drawing.entities.find(row => row.id === id)
  const face = drawing.entities.find(row => row.id === featureId + '-face')
  const note = drawing.entities.find(row => row.id === featureId + '-note-1')
  if (!target || !feature || !requirement || span?.type !== 'linear_dimension' || face?.type !== 'polyline' ||
      !face.points[0] || note?.type !== 'text') throw new Error('方头详图夹具缺失')
  if (kind === '来源') target.source.status = '历史版本 2'
  if (kind === '端侧') Object.assign(feature, { end: 'left' })
  if (kind === '关联') target.featureId = 'stem-detail-1-square'
  if (kind === '测点') target.positions.pop()
  if (kind === '重复') inspection.characteristics.push(target)
  if (kind === '图面') requirement.statement = '□14 mm'
  if (kind === '棱边') span.start[1] += 0.01
  if (kind === '轮廓') face.points[0][0] += 0.01
  if (kind === '转角') note.text = '□14.5  转角 0°'
  const { audit, inspect } = await open(input)
  const issue = (await audit()).issues.find(item => item.title === '右端方头对边待核')
  expect(issue?.location).toContain(id + ' · 句柄 ')
  await expect(inspect()).rejects.toThrow('右端方头')
})

it('两端角度文字与内核候选独立核对，无需额外制造气泡', async () => {
  const input = fixture()
  const { audit } = await open(input, input.report)
  const result = await audit()
  expect(result.issues).toEqual([])
  expect(result.candidates).toBe(input.report.mcad.pmi.balloons.length)
  expect(result.notes.join('')).toContain('DWG 文字 2 项')
  expect(result.notes.join('')).toContain('右端方头 · □14.5  转角 30° · 句柄')
})

it('内核未能提取 PMI 时，仍检查独立读取的右端转角文字', async () => {
  const input = fixture()
  input.report.mcad.pmi.ok = false
  const note = input.report.drawingNotes.find(item => item.text.includes('转角 30°'))
  if (!note) throw new Error('缺少右端注记')
  note.text = '□14.5  转角 15°'
  const result = await (await open(input, input.report)).audit()
  expect(result).toMatchObject({ partial: true, candidates: null })
  expect(result.issues).toHaveLength(1)
  expect(result.issues[0]?.detail).toContain('DWG 文字')
  expect(result.issues[0]?.location).toContain('右端')
  expect(result.notes.join('')).not.toContain('已关联')
})

it('历史版复查读取同一副本。文字截断保留内核结果，复查不回写原图版', async () => {
  const input = fixture()
  const { audit } = await open(input)
  const { drawingNotes, ...report } = input.report
  const query = {
    ok: true, active_layout: 'Model', degraded: false, truncated: false, invalid_entities_skipped: 0,
    total: drawingNotes.length, entities: drawingNotes,
  }
  const invoke = vi.spyOn(kernel, 'runKernel')
    .mockResolvedValueOnce({ ok: true, ...report }).mockResolvedValueOnce(query)
    .mockResolvedValueOnce({ ok: true, ...report }).mockResolvedValueOnce({ ...query, truncated: true })
  const verified = await audit('audit-recheck')
  expect(verified).toMatchObject({ completed: true, partial: false, issues: [] })
  expect(verified.notes.join('')).toContain('DWG 文字 2 项')
  expect(invoke.mock.calls[0]?.[0]).toBe(invoke.mock.calls[1]?.[0])
  expect(invoke.mock.calls[1]?.[1]).toMatchObject({ operation: 'query', optionsJson: { layer: 'NOTES', layout: 'Model' } })
  const incomplete = await audit('audit-recheck')
  expect(incomplete).toMatchObject({ completed: true, partial: true, candidates: verified.candidates })
  expect(incomplete.issues.filter(item => item.title.includes('方头转角'))).toHaveLength(2)
  expect((await audit()).localOnly).toBe(true)
  expect(invoke).toHaveBeenCalledTimes(4)
})

it.each(['错字', '错位', '重复', '句柄复用', '降级'])('文字%s时不能把本地注记当作 DWG 证据', async (kind) => {
  const input = fixture()
  const notes = input.report.drawingNotes
  const note = notes.find(item => item.text.includes('转角 30°'))
  if (!note?.points[0]) throw new Error('缺少右端注记')
  if (kind === '错字') note.text = '□14  转角 30°'
  if (kind === '错位') note.points[0][1] += 1
  if (kind === '重复') notes.push({ ...note, handle_hex: 'FFF' })
  if (kind === '句柄复用') note.handle_hex = '00' + String(input.sheet.cadReadback.dimensions[0]?.handle)
  const report = { ...input.report, drawingNotes: kind === '降级' ? null : notes }
  const result = await (await open(input, report)).audit()
  expect(result.partial).toBe(kind === '降级')
  const issue = result.issues.find(item => item.location.includes(featureId + '-note-1'))
  expect(issue?.title).toBe('方头转角 · 气泡待核')
})
