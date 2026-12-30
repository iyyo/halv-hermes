/** 同一份 DWG 审图报告内的气泡候选与尺寸异常，索引均指向原始数组。 */
import { z } from 'zod'

const fields = z.record(z.string(), z.unknown()).catch({})
const point = z.tuple([z.number(), z.number()])
const box = z.tuple([z.number(), z.number(), z.number(), z.number()])
type Fields = z.infer<typeof fields>
type Point = z.infer<typeof point>

function text(value: unknown) {
  return typeof value === 'string' ? value.trim() : ''
}

function numeric(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function handle(value: unknown) {
  const hex = text(value).replace(/^0x/iu, '').toUpperCase()
  return /^[A-F0-9]{1,16}$/u.test(hex) ? hex.replace(/^0+/u, '') : ''
}

function callout(value: string) {
  return value.trim().replace(/%%[cC]|[⌀Φφø]/gu, 'Ø').replace(/Ø\s+/gu, 'Ø').replace(/\s+/gu, ' ')
}

function holeCount(raw: string) {
  const group = /^(\d+)\s*[×xX*-]\s*Ø\d/u.exec(callout(raw))
  if (!group) return null
  const count = Number(group[1])
  return Number.isSafeInteger(count) && count > 0 ? count : null
}

// 内核将异常的 x、y 分别舍入至小数点后两位，PMI 的 xy 保留完整精度。
function samePoint(a: Point, b: Point) {
  return Math.abs(a[0] - b[0]) <= 0.005000001 && Math.abs(a[1] - b[1]) <= 0.005000001
}

function sourceOf(row: Fields, xy: Point | null, layout: string, annotations: Fields[]) {
  const source = fields.parse(row.source)
  const handles = new Set([row.source_handle, row.annotation_handle, source.handle, row.handle]
    .map(handle).filter(Boolean))
  const raw = callout(text(row.raw_callout))
  if (xy && raw && !handles.size) {
    for (const annotation of annotations) {
      if (annotation.layout && annotation.layout !== layout) continue
      if (annotation.target_etype !== 'DIMENSION' || callout(text(annotation.text)) !== raw) continue
      const location = point.safeParse(annotation.text_xy).data
      const target = handle(annotation.points_to_handle)
      if (target && location && samePoint(location, xy)) handles.add(target)
    }
  }
  return [...handles]
}

function readCandidates(rows: unknown[], layout: string, annotations: Fields[]) {
  const unique = new Map<string, number[]>()
  return rows.flatMap((entry, index) => {
    const row = fields.parse(entry)
    const rawCallout = typeof row.raw_callout === 'string' ? row.raw_callout : ''
    const xy = point.safeParse(row.xy).data ?? null
    const bbox = box.safeParse(row.bbox).data ?? null
    const rowLayout = text(row.layout) || layout
    const handles = sourceOf(row, xy, rowLayout, annotations)
    const data = {
      layout: rowLayout,
      layer: text(row.layer),
      category: text(row.category),
      source: text(row.source),
      sourceHandle: handles.length === 1 ? handles[0] ?? null : null,
      rawCallout,
      nominal: numeric(row.nominal),
      unit: text(row.unit),
      lowerDev: numeric(row.lower_dev),
      upperDev: numeric(row.upper_dev),
      minLimit: numeric(row.min_limit),
      maxLimit: numeric(row.max_limit),
      holeCount: holeCount(rawCallout),
      xy,
    }
    const sourceIndexes = [index]
    let reason = ''
    if (handles.length > 1) reason = '标注来源对应多个原图句柄。'
    else if (!rawCallout.trim()) reason = '缺少原始标注。'
    else if (!data.sourceHandle && !(xy && data.layer)) reason = '缺少原图句柄或完整的图层和标注坐标。'
    if (!reason) {
      const key = JSON.stringify({ ...data, rawCallout: callout(rawCallout) })
      const existing = unique.get(key)
      if (existing) {
        existing.push(index)
        return []
      }
      unique.set(key, sourceIndexes)
    }
    return [{ ...data, sourceIndexes, balloonNo: numeric(row.balloon_no), bbox,
      suggestedGauge: text(row.suggested_gauge), reason }]
  })
}

function readAnomaly(entry: unknown, layout: string) {
  const row = fields.parse(entry)
  return {
    handle: handle(row.handle),
    layout: text(row.layout) || layout,
    layer: text(row.layer),
    xy: point.safeParse([row.x, row.y]).data ?? point.safeParse(row.xy).data ?? null,
    shown: text(row.shown) || text(row.override_text),
    measuredCad: numeric(row.measured_cad),
    kind: text(row.kind),
    severity: text(row.severity),
  }
}

type Candidate = ReturnType<typeof readCandidates>[number]
type Anomaly = ReturnType<typeof readAnomaly> & { index: number }
type Match = { anomaly: Anomaly; by: 'handle' | 'position' }

function locate(anomaly: Anomaly, rows: Candidate[]) {
  const possible: Candidate[] = []
  const direct: Candidate[] = []
  const located: Candidate[] = []
  const shown = callout(anomaly.shown)
  for (const row of rows) {
    if (anomaly.layout && row.layout && anomaly.layout !== row.layout) continue
    if (anomaly.handle && row.sourceHandle) {
      if (row.sourceHandle === anomaly.handle) direct.push(row)
      continue
    }
    if (anomaly.layer && row.layer && anomaly.layer !== row.layer) continue
    const sameText = shown && shown === callout(row.rawCallout)
    if (anomaly.xy && row.xy) {
      if (!samePoint(anomaly.xy, row.xy)) continue
      if (sameText && anomaly.layer && row.layer && !row.reason) located.push(row)
      possible.push(row)
    } else if (sameText) possible.push(row)
  }
  if (direct.length) return { targets: direct, by: 'handle' as const }
  if (located.length) return { targets: located, by: 'position' as const }
  return { targets: possible, by: null }
}

function correlate(rows: Candidate[], findings: unknown[], layout: string) {
  const matches = new Map<Candidate, Match[]>()
  const reviews = new Map<Candidate, string>()
  const unmatchedAnomalies: (Anomaly & { reason: string })[] = []
  const seen = new Set<string>()
  for (const [index, entry] of findings.entries()) {
    const data = readAnomaly(entry, layout)
    if (data.handle || (data.xy && data.layer && data.shown)) {
      const key = JSON.stringify(data)
      if (seen.has(key)) continue
      seen.add(key)
    }
    const anomaly = { ...data, index }
    const { targets, by } = locate(anomaly, rows)
    const [target] = targets
    if (by && target && targets.length === 1) {
      const group = matches.get(target) ?? []
      group.push({ anomaly, by })
      matches.set(target, group)
      continue
    }
    let reason = '未找到对应原图标注的气泡候选。'
    if (targets.length > 1) reason = '尺寸异常对应多个气泡候选。'
    else if (target) reason = '标注来源、图层或坐标证据不足。'
    for (const row of targets) reviews.set(row, reason)
    unmatchedAnomalies.push({ ...anomaly, reason })
  }
  for (const [row, group] of matches) {
    if (group.length === 1) continue
    const reason = '同一气泡候选对应多条尺寸异常。'
    reviews.set(row, reason)
    for (const { anomaly } of group) unmatchedAnomalies.push({ ...anomaly, reason })
    matches.delete(row)
  }
  return { matches, reviews, unmatchedAnomalies }
}

function assess(row: Candidate, match: Match | undefined, incomplete: string) {
  const anomaly = match?.anomaly ?? null
  const evidence = { ...row, match: match?.by ?? null, anomaly }
  if (anomaly?.kind === 'manual_override_mismatch') {
    return { ...evidence, status: 'conflict' as const, reason: '手改标注与几何尺寸不符，需人工确认。' }
  }
  const reason = row.reason || (anomaly ? '原图尺寸异常，需核对标注。' : incomplete)
  if (reason) return { ...evidence, status: 'review' as const, reason }
  return { ...evidence, status: 'candidate' as const }
}

/**
 * @param report 当前图版内核 audit 返回的完整 JSON。
 * @param referenceDimensions 同版清单中已核对的原生参考尺寸数量。
 * @returns 按首现顺序去重的候选、冲突与待核计数、未匹配异常和报告问题。候选号仅在本次识别内有效。
 */
export function auditBalloonCandidates(report: unknown, referenceDimensions = 0) {
  const audit = fields.parse(report)
  const pmi = fields.parse(fields.parse(audit.mcad).pmi)
  const balloons: unknown[] = Array.isArray(pmi.balloons) ? pmi.balloons : []
  const annotations: unknown[] = Array.isArray(pmi.annotation_attributions) ? pmi.annotation_attributions : []
  const findings: unknown[] = Array.isArray(audit.dim_anomalies) ? audit.dim_anomalies : []
  const layout = text(pmi.layout) || text(audit.active_layout)
  const rows = readCandidates(balloons, layout, annotations.map(entry => fields.parse(entry)))
  const issues: string[] = []
  if (!Array.isArray(pmi.balloons) || pmi.ok === false) issues.push('缺少可用的气泡识别结果。')
  if (audit.ok === false || audit.degraded || pmi.degraded) issues.push('内核审图或气泡识别降级。')
  if (pmi.balloon_count !== undefined && pmi.balloon_count !== balloons.length) issues.push('气泡明细与候选总数不符。')
  if (audit.dim_anomalies_truncated || (!Array.isArray(audit.dim_anomalies) && audit.dim_anomalies_total !== 0) ||
      (audit.dim_anomalies_total !== undefined && audit.dim_anomalies_total !== findings.length)) {
    issues.push('尺寸异常明细不完整。')
  }
  const incomplete = issues.join('')
  const dimensions = numeric(audit.total_dims)
  if (dimensions !== null && dimensions > rows.length + referenceDimensions) {
    issues.push(`原图 ${dimensions} 个尺寸，去重后 ${rows.length} 个气泡候选，请核对参考尺寸及未识别标注。`)
  }
  const { matches, reviews, unmatchedAnomalies } = correlate(rows, findings, text(audit.active_layout) || layout)
  const candidates = rows.map(row => assess(row, matches.get(row)?.[0], reviews.get(row) || incomplete))
  for (const row of candidates) {
    if (row.status === 'review' && row.reason !== incomplete) issues.push(row.reason)
  }
  for (const anomaly of unmatchedAnomalies) issues.push(anomaly.reason)
  return {
    candidates,
    conflictCount: candidates.filter(row => row.status === 'conflict').length,
    reviewCount: candidates.filter(row => row.status === 'review').length,
    duplicateCount: balloons.length - candidates.length,
    unmatchedAnomalies,
    issues: [...new Set(issues)],
  }
}
