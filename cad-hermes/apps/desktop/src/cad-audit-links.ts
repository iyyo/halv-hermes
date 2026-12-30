import { z } from 'zod'
import { surfaceCallout } from './cad-audit-annotations.ts'
import type { auditBalloonCandidates } from './cad-audit-balloons.ts'
import type { AuditIssue } from './cad-audit-contract.ts'
import { frameAnnotation } from './cad-balloon-frame.ts'
import { drawingEntity } from './cad-drawing-entity.ts'
import type { readFeatureSheet } from './cad-feature-sheet.ts'
import { positionStatement } from './cad-flange-position.ts'
import { squareLabel, threadCallout } from './cad-stem-views.ts'
import type { valveAuditReport } from './maiyulao-audit.ts'

type Snapshot = Awaited<ReturnType<typeof readFeatureSheet>>
type Candidate = ReturnType<typeof auditBalloonCandidates>['candidates'][number]
type Notes = z.infer<typeof valveAuditReport>['drawingNotes']
type Label = {
  name: string
  unit: string
  nominal?: number | undefined
  view?: string | undefined
  reference?: boolean | undefined
}
const geometry = z.object({
  id: z.string(), layer: z.string(), type: z.string(),
  text: z.string().optional(), insert: z.tuple([z.number(), z.number()]).optional(),
  height: z.number().optional(), rotation: z.number().optional(),
})

function controlCell(entity: unknown, id: string) {
  if (id !== 'flatness-dimension' && id !== 'position-dimension') return
  const frame = drawingEntity.safeParse(entity).data
  if (frame?.type !== 'feature_control_frame') return
  const [symbol, , ...datums] = frame.cells
  const position = id === 'position-dimension'
  if (position ? symbol.symbol !== 'position' || datums.some(ref => !/^[A-Z]{1,2}$/u.test(ref.datum))
    : symbol.symbol !== 'flatness' || datums.length) return
  return { ...frameAnnotation(frame).label, kind: symbol.symbol, name: position ? '位置度' : '平面度',
    labels: datums.map(datum => datum.datum) }
}

function sources(snapshot: Snapshot, labels: ReadonlyMap<string, Label>) {
  const drawing = z.object({ entities: z.array(z.unknown()) }).parse(snapshot.drawing)
  const entries = new Map(drawing.entities.flatMap((entity) => {
    const parsed = geometry.safeParse(entity).data
    if (!parsed) return []
    const surface = parsed.type === 'surface_finish' ? surfaceCallout(entity) : undefined
    const control = controlCell(entity, parsed.id)
    return [[parsed.id, { ...parsed, surface, control }] as const]
  }))
  const dimensions = new Map(snapshot.readback?.dimensions.map(item => [item.dimensionId, item]))
  return Array.from(labels, ([id, label]) => {
    const entity = entries.get(id)
    const dimension = dimensions.get(id)
    const note = entity?.type === 'text' ? entity : undefined
    return {
      ...label, id, type: entity?.type, layer: entity?.layer,
      anchor: entity?.surface?.insert ?? dimension?.anchor ?? note?.insert,
      surface: entity?.surface, readbackCenter: dimension?.anchor,
      handle: dimension?.handle.toUpperCase().replace(/^0+/u, ''), value: dimension?.value,
      control: entity?.control, text: entity?.control?.text ?? note?.text,
      height: note?.height, rotation: note?.rotation ?? 0,
    }
  })
}

type Source = ReturnType<typeof sources>[number]

export const stemNoteId = /^stem-detail-([1-9]\d*)-(square|thread)-note-1$/u

function detailText(source: Source, snapshot: Snapshot, notes: Notes) {
  // The value cell has its own authenticated DWG TEXT handle, independent of PMI and the NOTES layer.
  if (source.id === 'flatness-dimension' || source.id === 'position-dimension') {
    const { control, handle, readbackCenter, value } = source
    if (!control || source.layer !== 'DIMENSIONS' || !handle || !readbackCenter || !samePosition(readbackCenter, control.at)) {
      return { reason: '形位框缺少对应的 DWG 数值格文字回读。' }
    }
    const recipe = snapshot.sheet.flange?.recipe
    const position = control.kind === 'position' ? recipe?.position : undefined
    if (control.kind === 'position' && (!position ||
        control.labels.join('/') !== position.datums.map(ref => ref.label).join('/'))) {
      return { reason: '位置度形位框与本版基准顺序不符。' }
    }
    if (source.reference || source.unit !== 'mm' || source.nominal !== value ||
        control.text !== (position ? 'Ø' : '') + String(value) || (position ?? recipe?.flatness)?.tolerance !== value) {
      return { reason: control.name + '形位框回读与本版公差或检验特性不符。' }
    }
    return { reason: '', handle }
  }
  const match = stemNoteId.exec(source.id)
  if (!match || notes === undefined) return
  const segment = snapshot.sheet.stem?.recipe.segments[Number(match[1]) - 1]
  const thread = match[2] === 'thread' ? segment?.thread : undefined
  const square = match[2] === 'square' ? segment?.square : undefined
  const callout = thread ? threadCallout(thread) : undefined
  const { anchor } = source
  if (!anchor || source.layer !== 'NOTES' || source.reference || (!square && !thread)) {
    return { reason: '详图注记或检验用途与本版参数不符。' }
  }
  if (square && (source.text !== squareLabel(square) || source.unit !== '°' || source.nominal !== square.angleDegrees)) {
    return { reason: '方头注记或转角与本版参数不符。' }
  }
  if (thread && (source.text !== callout?.label || source.unit !== 'mm' || source.nominal !== thread.pitch)) {
    return { reason: '螺纹规格、旋向或螺距与本版参数不符。' }
  }
  if (!notes) return { reason: 'DWG 详图文字读取不完整，请重新审图或核对原图。' }
  const matches = notes.filter(({ points: [[x, y]] }) => Math.hypot(x - anchor[0], y - anchor[1]) <= 1e-6)
  const [note] = matches
  if (!note || matches.length !== 1) return { reason: '详图标注位置的 DWG 文字缺失或重复。' }
  const handle = note.handle_hex.toUpperCase().replace(/^0+/u, '')
  if (notes.some(other => other !== note && other.handle_hex.toUpperCase().replace(/^0+/u, '') === handle) ||
      snapshot.readback?.dimensions.some(row => row.handle.toUpperCase().replace(/^0+/u, '') === handle)) {
    return { reason: '详图文字句柄与其他图元重复。' }
  }
  if (note.text !== source.text || note.rotation_deg !== source.rotation || note.height !== source.height) {
    return { reason: 'DWG 文字、字高或方向与详图不符。', handle }
  }
  return { reason: '', handle, threadSpec: callout?.spec }
}

// These are unrounded model-space positions, independent of the rounded anomaly coordinates.
function samePosition(xy: [number, number], anchor: [number, number]) {
  return Math.abs(xy[0] - anchor[0]) <= 1e-6 && Math.abs(xy[1] - anchor[1]) <= 1e-6
}

function candidateTargets(candidate: Candidate, rows: Source[]) {
  if (candidate.layout.toLowerCase() !== 'model') return []
  const { sourceHandle, xy, layer } = candidate
  if (sourceHandle) {
    const direct = rows.filter(row => row.handle === sourceHandle)
    if (direct.length) return direct
  }
  if (!xy || !layer) return []
  // A contradictory handle at a verified text location also needs review.
  return rows.filter(row => (!sourceHandle || (row.handle && row.text)) &&
    row.layer === layer && row.anchor && samePosition(xy, row.anchor))
}

function textCandidate(candidate: Candidate) {
  return /^m?text$/iu.test(candidate.source) || /^m?text$/iu.test(candidate.category)
}

function nativeAngleMismatch(value: number, candidate: Candidate) {
  if (textCandidate(candidate)) return '文字候选无法核实原生角度标注。'
  const raw = candidate.rawCallout.trim()
  const angle = /^(\+?\d+(?:\.(\d+))?)\s*(?:°|deg|%%d)?$/iu.exec(raw)
  if (!angle) return `候选原文 ${raw.slice(0, 100)} 无法核实为单一角度，请核对标注及单位。`
  // Only the printed angle can be rounded. Keep the native and PMI values at readback precision.
  const decimals = angle[2]?.length ?? 0
  if (Math.abs(Number(angle[1]) - value) > 0.5 * 10 ** -decimals + 1e-9) {
    return `候选原文 ${raw.slice(0, 100)} · 几何回读 ${Number(value.toFixed(8))}°`
  }
  return ''
}

function mismatch(source: Source, candidate: Candidate, threadSpec?: string) {
  if (candidate.status !== 'candidate') return candidate.reason
  if (candidate.sourceHandle && (source.text !== undefined || source.unit === '°' || source.surface)) {
    if (candidate.sourceHandle !== source.handle) {
      return source.control ? '候选句柄与' + source.control.name + '数值格句柄不符。' : '候选句柄与详图文字句柄不符。'
    }
    if (candidate.layer && source.layer && candidate.layer !== source.layer) return '候选图层与原图句柄所在图层不符。'
    if (candidate.xy && source.anchor && !samePosition(candidate.xy, source.anchor)) return '候选坐标与原图句柄位置不符。'
  }
  if (source.control) {
    const { name, kind } = source.control
    if (candidate.source.toUpperCase() !== 'TEXT' || (candidate.category && !['text', kind].includes(candidate.category.toLowerCase()))) {
      return '候选类型与' + name + '形位框的数值格文字不符。'
    }
    if (candidate.rawCallout.trim() !== source.text || candidate.nominal !== source.value || candidate.unit !== 'mm') {
      return '候选原文、数值或单位与' + name + '形位框回读不符。'
    }
    return ''
  }
  let unit = candidate.unit === 'deg' ? '°' : candidate.unit
  if (source.unit === 'μm' || source.surface || candidate.category === 'roughness') {
    if (!source.surface || !source.readbackCenter || !samePosition(source.readbackCenter, source.surface.anchor)) {
      return '粗糙度符号与 DWG 回读位置不符。'
    }
    if (candidate.category !== 'roughness' || candidate.rawCallout.trim() !== source.surface.text) {
      return '候选参数或数值与粗糙度标注不符。'
    }
    if (source.unit !== 'μm' || source.nominal !== source.value) return '粗糙度检验值与 DWG 回读不符。'
    if (unit === 'um') unit = 'μm'
  }
  if (source.text !== undefined) {
    const raw = candidate.rawCallout.trim()
    if (raw !== source.text.trim()) {
      if (candidate.category === 'thread' && raw === threadSpec) return ''
      if (candidate.category === 'thread' && source.id.endsWith('-thread-note-1') && !threadSpec) {
        return '候选缺少完整螺纹注记，请重新审图核对规格和旋向。'
      }
      return '候选文字与详图注记不符。'
    }
    // A combined chamfer note describes an angle but its parsed nominal is a length.
    if (source.unit === '°' && unit === '°' && source.nominal !== undefined && candidate.nominal !== null &&
        Math.abs(candidate.nominal - source.nominal) > 1e-9) {
      return `候选角度 ${candidate.nominal}° · 检验名义值 ${source.nominal}°`
    }
    return ''
  }
  if (source.type === 'linear_dimension' && textCandidate(candidate)) return '文字候选无法核实原生线性标注。'
  if (source.value === undefined || candidate.nominal === null) return '缺少可比的原生读数或候选数值。'
  if (unit !== source.unit) return source.reference ? '候选单位与参考尺寸不符。' : '候选单位与检验特性不符。'
  if (Math.abs(candidate.nominal - source.value) > 1e-9) {
    return `候选值 ${candidate.nominal} · 几何回读 ${source.value} ${source.unit}`
  }
  return unit === '°' ? nativeAngleMismatch(source.value, candidate) : ''
}

/**
 * @param snapshot Authenticated drawing, inspection and native readback of one revision.
 * @param labels Inspection characteristics keyed by dimension id.
 * @param candidates Deduplicated kernel observations, independent of assigned inspection numbers.
 * @param textRows Independent model-space text observations for square ends and threads.
 * @returns Per-feature coverage and actionable gaps for the audit dialog.
 */
export function auditCandidateLinks(snapshot: Snapshot, labels: ReadonlyMap<string, Label>, candidates: Candidate[], textRows?: Notes) {
  const rows = sources(snapshot, labels).map((row) => {
    const note = detailText(row, snapshot, textRows)
    return { ...row, note, handle: note?.handle ?? row.handle }
  })
  const issues: AuditIssue[] = []
  const bySource = new Map<Source, Candidate[]>()
  const ambiguous = new Set<Source>()
  for (const candidate of candidates) {
    const targets = candidateTargets(candidate, rows)
    const [source] = targets
    if (targets.length > 1) {
      for (const target of targets) ambiguous.add(target)
    } else if (source) {
      const matches = bySource.get(source) ?? []
      matches.push(candidate)
      bySource.set(source, matches)
    } else if (candidate.status !== 'conflict') {
      const position = candidate.xy && '坐标 (' + candidate.xy.join(', ') + ')'
      issues.push({
        category: 'review', title: '未关联候选 · ' + (candidate.rawCallout.slice(0, 100) || '标注缺失'),
        detail: candidate.reason || '未找到对应的原图句柄或同图层标注位置。',
        location: [candidate.layout, candidate.layer, candidate.sourceHandle, position].filter(Boolean).join(' · '),
      })
    }
  }
  const required = rows.filter(row => !row.reference)
  const verifiedText: string[] = []
  const threadNotes: string[] = []
  let linked = 0
  for (const row of rows) {
    const matches = bySource.get(row) ?? []
    const [candidate] = matches
    let detail = ''
    if (row.note?.reason) detail = row.note.reason
    else if (row.note?.handle && rows.some(other => other !== row && other.handle === row.handle)) {
      detail = '同一 DWG 文字指向多个检验特性。'
    } else if (ambiguous.has(row)) detail = '同一候选指向多个原图标注。'
    else if (matches.length > 1) detail = '同一原图标注对应多个气泡候选。'
    else if (!candidate && row.reference) continue
    else if (!candidate && row.note?.handle) {
      const position = row.control?.kind === 'position' && snapshot.sheet.flange?.recipe.position
      const statement = position ? positionStatement(position) : `${row.name} ${row.text} mm`
      const text = row.control ? statement + ' · 形位框回读' : row.text
      verifiedText.push([row.view, text, '句柄 ' + row.note.handle].filter(Boolean).join(' · '))
      continue
    } else if (!candidate) detail = '未找到同版原图中对应的气泡候选。'
    else if (candidate.status === 'conflict') continue // Already shown with both values in the dimension findings.
    else detail = mismatch(row, candidate, row.note?.threadSpec)
    if (detail) {
      issues.push({
        category: 'review', title: row.name + ' · 气泡待核', detail,
        location: [row.view, row.id, row.handle && '句柄 ' + row.handle].filter(Boolean).join(' · '),
      })
    } else if (!row.reference) {
      linked++
      if (row.note?.threadSpec && row.note.handle) {
        threadNotes.push([row.view, row.text, '句柄 ' + row.note.handle].filter(Boolean).join(' · '))
      }
    }
  }
  const reference = rows.filter(row => row.reference).map(row => row.name)
  const notes = [`气泡候选已关联 ${linked} / ${required.length} 项检验特性。`]
  if (verifiedText.length) {
    notes[0] = `已关联 ${linked + verifiedText.length} / ${required.length} 项检验特性。气泡候选 ${linked} 项，DWG 文字 ${verifiedText.length} 项。`
    notes.push(...verifiedText)
  }
  notes.push(...threadNotes)
  if (reference.length) notes.push(`参考尺寸单列 · ${reference.join('、')}`)
  return { notes, issues, verifiedText }
}
