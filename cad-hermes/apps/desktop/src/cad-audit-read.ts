import { createHash } from 'node:crypto'
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { z } from 'zod'
import type { AuditIssue, DrawingAudit } from './cad-audit-contract.ts'
import { auditAnnotations } from './cad-audit-annotations.ts'
import { auditBalloonCandidates } from './cad-audit-balloons.ts'
import { auditCandidateLinks, stemNoteId } from './cad-audit-links.ts'
import { auditOverlap } from './cad-audit-overlap.ts'
import { auditPdf } from './cad-audit-pdf.ts'
import { auditStem } from './cad-audit-stem.ts'
import { readFeatureSheet } from './cad-feature-sheet.ts'
import { checkPatternViews } from './cad-flange-inspection-groups.ts'
import { positionStatement } from './cad-flange-position.ts'
import { parseLocalDrawing } from './cad-local-drawing.ts'
import { canReviewDrawing, type CadLocalResultStore } from './cad-local-result-store.ts'
import { squareConflicts, squareRuleNote } from './cad-square-evidence.ts'
import { stemInspection } from './cad-stem-manifest.ts'
import { threadCallout } from './cad-stem-views.ts'
import { auditValveDrawing, valveAuditReport } from './maiyulao-audit.ts'

const request = z.strictObject({
  action: z.enum(['audit-read', 'audit-recheck']),
  sessionId: z.string().min(1).max(256),
  jobId: z.uuid(),
})
const header = z.object({ version: z.string().min(1).max(80), status: z.enum(['completed', 'unavailable']) })
const labels = z.object({
  views: z.array(z.object({ id: z.string(), name: z.string() })).default([]),
  characteristics: z.array(z.object({
    dimensionId: z.string(), name: z.string(), unit: z.string(), nominal: z.number().optional(),
    viewId: z.string().optional(), reference: z.boolean().optional(),
  })),
})
const point = z.tuple([z.number(), z.number()])
const outline = z.discriminatedUnion('type', [
  z.object({ type: z.literal('line'), start: point, end: point, layer: z.string().default('0') }),
  z.object({ type: z.literal('circle'), center: point, radius: z.number().positive(), layer: z.string().default('0') }),
])
type Snapshot = Awaited<ReturnType<typeof readFeatureSheet>>
type Finding = Record<string, unknown>

function text(value: unknown) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return typeof value === 'string' ? value.trim().slice(0, 300) : ''
}

function handle(value: unknown) {
  const hex = text(value).replace(/^0x/iu, '').toUpperCase()
  return /^[A-F0-9]{1,16}$/u.test(hex) ? hex.replace(/^0+/u, '') : ''
}

function location(item: Finding, anchor?: number[]) {
  const xy = point.safeParse([item.x, item.y]).data ?? point.safeParse(item.xy).data ?? anchor
  const id = handle(item.handle)
  return [text(item.layer) && '图层 ' + text(item.layer), id && '句柄 ' + id,
    xy && '坐标 (' + xy.map(n => Number(n.toFixed(3))).join(', ') + ')'].filter(Boolean).join(' · ')
}

function inspectionLabels(snapshot: Snapshot) {
  const data = labels.safeParse(snapshot.sheet.inspection).data
  const views = new Map(data?.views.map(view => [view.id, view.name]))
  return new Map(data?.characteristics.map(row => [row.dimensionId, { ...row, view: views.get(row.viewId ?? '') }]))
}

// The direction diagram measures the smaller sector. The original signed bearing stays in its note.
function flangeReferences(snapshot: Snapshot, names: ReturnType<typeof inspectionLabels>): AuditIssue[] {
  const { flange, drawing } = snapshot.sheet
  if (!flange || !drawing.entities.some(row => row.id?.startsWith('pattern-'))) return []
  try {
    const model = parseLocalDrawing(JSON.stringify(snapshot.drawing))
    const entities = new Map(model.entities.map(row => [row.id, row]))
    const verified = checkPatternViews(flange, model, entities)
    const issues: AuditIssue[] = []
    for (const row of verified?.entities ?? []) {
      if (row.type !== 'angular_dimension' || !row.id.startsWith('pattern-')) continue
      const group = row.id.slice('pattern-'.length, -'-angle-dimension'.length).toUpperCase()
      // 移除误列的加工项，按已核验的孔组顺序单列参考角。
      if (names.delete(row.id)) {
        issues.push({ category: 'review', title: group + ' 首孔角用途冲突',
          detail: '方向示意的参考角被列入检验特性，请核对图版。', location: row.id })
      }
      names.set(row.id, {
        dimensionId: row.id, name: group + ' 首孔角', view: '排孔方向示意', reference: true,
        unit: '°', nominal: row.expected,
      })
    }
    return issues
  } catch (error) {
    return [{ category: 'review', title: '首孔角方向示意待核', location: '法兰端视图',
      detail: error instanceof Error ? error.message : '请核对图版、孔组和参考角标注。' }]
  }
}

// Only exact coincident edges on the same layer are comparable. A projected axis can share a contour.
function outlineIssues(snapshot: Snapshot): AuditIssue[] {
  const drawing = z.object({ entities: z.array(z.unknown()) }).parse(snapshot.drawing)
  const recipe = snapshot.sheet.flange?.recipe
  const pitches = new Map(recipe?.additionalGroups?.map(group => [group.id + '-pitch-circle', group.pitchDiameter]))
  if (recipe) pitches.set('pitch-circle', recipe.pitchDiameter)
  const checked = new Set<string>()
  const seen = new Map<string, string>()
  const issues: AuditIssue[] = []
  for (const [index, entity] of snapshot.sheet.drawing.entities.entries()) {
    if (entity.type !== 'line' && entity.type !== 'circle') continue
    const shape = outline.safeParse(drawing.entities[index]).data
    if (!shape) continue
    const { layer } = shape
    const geometry = shape.type === 'line'
      ? [shape.start, shape.end].sort((a, b) => a[0] - b[0] || a[1] - b[1])
      : [shape.center, shape.radius]
    const key = JSON.stringify([layer, shape.type, geometry])
    const id = entity.id ?? `图元 ${index + 1}`
    const other = seen.get(key)
    // 不同孔组可以共用同一分度圆。只认原点、半径和孔组编号都与本版匹配的中心线。
    if (layer === 'CENTER' && shape.type === 'circle' && shape.center[0] === 0 && shape.center[1] === 0 &&
        pitches.get(id) === shape.radius * 2 && !checked.has(id)) {
      checked.add(id)
      if (other && checked.has(other) && other !== id) continue
    }
    if (!other) seen.set(key, id)
    else issues.push({
      category: 'review', title: shape.type === 'line' ? '同层直线重合' : '同层圆重合',
      detail: other + ' 与 ' + id + ' 完全重合，请核对加工轮廓。',
      location: location({ layer }, shape.type === 'line' ? shape.start : shape.center),
    })
  }
  return issues
}

function inspectionIssues(snapshot: Snapshot, names: ReturnType<typeof inspectionLabels>): AuditIssue[] {
  const entities = new Map(snapshot.sheet.drawing.entities.map(row => [row.id, row]))
  const dimensions = new Map(snapshot.readback?.dimensions.map(row => [row.dimensionId, row]))
  const issues: AuditIssue[] = []
  for (const [id, item] of names) {
    const entity = entities.get(id)
    const reading = dimensions.get(id)
    // The frame has one combined finding for the face, text, leader and inspection item.
    if (entity?.type === 'text' || (snapshot.sheet.flange && (id === 'flatness-dimension' || id === 'position-dimension'))) continue
    if (reading && (item.nominal === undefined || Math.abs(reading.value - item.nominal) <= 1e-9)) continue
    issues.push({
      category: 'review', title: item.name + (reading ? ' · 数值不符' : ' · 缺少标注'),
      detail: reading ? `检验名义值 ${item.nominal} · 几何回读 ${reading.value} ${item.unit}` : '检验特性缺少对应的原生尺寸，请核对原图。',
      location: [item.view, id, reading && location(reading, reading.anchor)].filter(Boolean).join(' · '),
    })
  }
  return issues
}

function dimensionIssues(snapshot: Snapshot, items: Finding[], analysis: ReturnType<typeof auditBalloonCandidates>,
  names: ReturnType<typeof inspectionLabels>): AuditIssue[] {
  const dimensions = new Map(snapshot.readback?.dimensions.map(row => [handle(row.handle), row]))
  const matching = new Map(analysis.candidates.flatMap(row => row.anomaly ? [[row.anomaly.index, row] as const] : []))
  return items.map((item, index) => {
    const reading = dimensions.get(handle(item.handle))
    const target = reading && names.get(reading.dimensionId)
    const shown = text(item.shown) || text(item.override_text)
    const measured = text(item.measured_cad) || text(reading?.value)
    const unit = target?.unit ? ' ' + target.unit : ''
    const detail = [shown && '图上标注 ' + shown, measured && '几何回读 ' + measured + unit].filter(Boolean).join(' · ')
    const candidate = matching.get(index)
    const conflict = candidate?.status === 'conflict'
    const title = target?.name || '尺寸标注异常'
    return {
      category: 'dimension', title: conflict ? title + ' · 气泡候选冲突' : title,
      detail: detail || '请核对标注与实际几何。',
      location: [target?.view, location(item, reading?.anchor)].filter(Boolean).join(' · '),
    }
  })
}

function fileIssue(item: Finding): AuditIssue {
  const level = text(item.severity).toLowerCase()
  const category = level === 'error' ? 'error' : level === 'warning' ? 'warning' : 'review'
  return { category, title: text(item.message) || text(item.title) || '请核对文件规范',
    detail: text(item.hint) || text(item.code), location: location(item) }
}

// The kernel only receives a private copy matching this revision's authenticated readback.
async function recheck(active: string, path: string, digest: string, stem: Snapshot['sheet']['stem']) {
  const folder = await mkdtemp(join(tmpdir(), 'halv-audit-'))
  try {
    const copy = join(folder, basename(path))
    await copyFile(path, copy)
    if (createHash('sha256').update(await readFile(copy)).digest('hex') !== digest.toLowerCase()) {
      throw new Error('图纸已变化，请恢复原版后重试。')
    }
    const audit = await auditValveDrawing(active, copy, undefined, stem)
    if (!audit) throw new Error('请先在工程制图与识读中启用卖鱼佬 CAD。')
    return audit.record
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 3 })
  }
}

/**
 * @param input Revision selected in the conversation.
 * @param store Resolves the session-owned drawing and feature digest.
 * @param active Enabled skills for a user-requested second check.
 * @returns Saved findings, a local review of an archived rule, or a read-only check of the same DWG.
 */
export async function readDrawingAudit(input: unknown, store: Pick<CadLocalResultStore, 'read'>,
  active: string, drawingScript?: string): Promise<DrawingAudit> {
  const { sessionId, jobId, action } = request.parse(input)
  const files = await store.read(sessionId, jobId)
  if (files?.jobId !== jobId || !files.featureHash || !canReviewDrawing(files)) {
    throw new Error('所选图版没有可核对的审图记录。')
  }
  const snapshot = await readFeatureSheet(files)
  const stem = snapshot.sheet.stem
  const basis = squareRuleNote(stem)
  const localNotes = basis ? [basis] : []
  const flatness = snapshot.sheet.flange?.recipe.flatness
  if (flatness) {
    const face = flatness.face === 'front' ? '基体正面' : '基体背面'
    const reading = snapshot.readback?.dimensions.find(row => row.dimensionId === 'flatness-dimension')
    const label = `${face}平面度 ${flatness.tolerance} mm · A-A 全剖`
    localNotes.push(reading ? label + ' · DWG 文字句柄 ' + reading.handle : '本版要求 ' + label)
  }
  const position = snapshot.sheet.flange?.recipe.position
  if (position) {
    const reading = snapshot.readback?.dimensions.find(row => row.dimensionId === 'position-dimension')
    const label = positionStatement(position) + ' · 端视图'
    localNotes.push(reading ? label + ' · DWG 文字句柄 ' + reading.handle : '本版要求 ' + label)
  }
  for (const [index, { thread }] of stem?.recipe.segments.entries() ?? []) {
    if (!thread) continue
    const side = index === 0 ? '左端' : '右端'
    const kind = thread.kind === 'internal' ? '内螺纹' : '外螺纹'
    localNotes.push(`${side}${kind} · 本版要求 ${threadCallout(thread).label} · 螺距 ${thread.pitch} mm`)
  }
  const design = stem && stemInspection(stem.recipe, stem.drawingId, stem.squareRule)
  const squares = design ? squareConflicts(snapshot, design) : []
  const name = basename(files.dwgPath)
  const empty = { completed: false, partial: false, dimensions: 0, anomalies: 0, errors: 0, warnings: 0,
    candidates: null, conflicts: 0, review: 0, duplicates: 0 }
  if (!snapshot.readback) {
    if (!localNotes.length || action !== 'audit-read') throw new Error('图版缺少回读记录，请重新生成。')
    const issues = flatness || position ? auditAnnotations(snapshot) : squares
    return { ...empty, jobId, name, version: '未运行', localOnly: true, missingReadback: true, notes: localNotes, issues }
  }
  const raw = action === 'audit-read' ? snapshot.sheet.maiyulaoAudit :
    await recheck(active, files.dwgPath, snapshot.readback.dwgSha256, snapshot.sheet.stem)
  const archived = action === 'audit-read' && !files.auditSummary && raw === undefined
  const { status, version } = archived ? { status: 'unavailable', version: '未运行' } : header.parse(raw)
  const identity = { jobId, name, version }
  const notes: string[] = []
  const pdfIssues = drawingScript ? await auditPdf(files, snapshot, drawingScript, notes) : []
  if (status === 'unavailable' && ((!localNotes.length && !pdfIssues.length && !notes.length) || action === 'audit-recheck')) {
    return { ...identity, ...empty, notes: [], issues: [] }
  }
  const names = inspectionLabels(snapshot)
  const patternIssues = flangeReferences(snapshot, names)
  const local = [
    ...patternIssues, ...inspectionIssues(snapshot, names), ...auditStem(snapshot), ...squares, ...auditAnnotations(snapshot, design),
    ...outlineIssues(snapshot), ...auditOverlap(snapshot), ...pdfIssues,
  ]
  const geometryCount = local.length - pdfIssues.length
  if (geometryCount) notes.push(`图纸特性和轮廓有 ${geometryCount} 项待核对。`)
  if (pdfIssues.length) notes.push(`本版 PDF 有 ${pdfIssues.length} 项待核对。`)
  if (status === 'unavailable') {
    notes.push(...localNotes)
    return { ...identity, ...empty, localOnly: true, dimensions: snapshot.readback.dimensions.length, notes, issues: local }
  }
  if (basis) notes.push(basis)
  const report = valveAuditReport.parse(raw)
  const spec = report.spec_audit
  const pmi = report.mcad?.pmi
  if ((flatness || position) && !pmi?.ok) notes.push(...localNotes)
  const references = snapshot.readback.dimensions.filter(item => names.get(item.dimensionId)?.reference)
  const analysis = auditBalloonCandidates(report, references.length)
  // Independent text can still be checked when the kernel cannot extract PMI.
  const eligible = pmi?.ok ? names : new Map([...names].filter(([id]) =>
    report.drawingNotes !== undefined && stemNoteId.test(id)))
  const candidates = pmi?.ok ? analysis.candidates : []
  const links = eligible.size ? auditCandidateLinks(snapshot, eligible, candidates, report.drawingNotes) : undefined
  if (squares.length) notes.push('方头特性与本版要求不一致，请核对后再统计关联项。')
  else if (links && pmi?.ok) notes.push(...links.notes)
  else if (links) notes.push(...links.verifiedText)
  notes.push(...analysis.issues)
  const partial = report.degraded || pmi?.ok === false || report.drawingNotes === null ||
    spec.truncated || report.dim_anomalies_truncated || report.dim_anomalies.length < report.dim_anomalies_total ||
    spec.findings.length < spec.error_count + spec.warning_count
  return {
    ...identity, completed: true, partial, dimensions: report.total_dims, anomalies: report.dim_anomalies_total,
    errors: spec.error_count, warnings: spec.warning_count, candidates: pmi?.ok ? analysis.candidates.length : null,
    conflicts: analysis.conflictCount, review: analysis.reviewCount, duplicates: analysis.duplicateCount, notes,
    issues: [...dimensionIssues(snapshot, report.dim_anomalies, analysis, names), ...local,
      ...(links?.issues ?? []), ...spec.findings.map(fileIssue)],
  }
}
