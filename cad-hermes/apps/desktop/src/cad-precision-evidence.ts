/** Translate the local DWG reader's immutable measurements into review choices. */
import { z } from 'zod'
import { positionGroups } from './cad-source-inspection.ts'
import { canDraftConnection } from './cad-connection-flange.ts'
import { partEvidence } from './cad-precision-connection-contract.ts'
import { connectionGeometry, edgeSegments, flangeScale, matchesProjection, sourceMatches, titleEvidence, valveDimensionTable,
  type PrecisionOption, type PrecisionReview, type PrecisionRow } from './cad-precision-contract.ts'

const handle = z.string().regex(/^[0-9a-f]{1,32}$/iu)
const path = z.array(handle).max(12)
const ratio = z.number().min(0).max(1)
const dimension = z.object({
  verifiedSectionLabel: z.boolean().optional(),
  type: z.int().optional(),
  sourceCircle: z.object({ insertPath: path.min(1), handle, value: z.number().positive() }).optional(),
  sourceEdges: z.object({
    insertPath: path.min(1), handles: z.tuple([handle, handle]), segments: edgeSegments.optional(),
    value: z.number().positive(),
  }).optional(),
  handle, insertPath: path, status: z.string().min(1), unit: z.enum(['°', 'drawing']),
  nativeMeasurement: z.number().nullable(), definitionMeasurement: z.number().nullable(),
  circles: z.array(z.object({ handle, value: z.number() })),
  linearEdges: z.object({ handles: z.array(handle), value: z.number() }).nullable(),
  labels: z.array(z.object({ handle, text: z.string(), value: z.number().nullable() })),
  pdfCandidateIndices: z.array(z.int().nonnegative()).optional(),
})
export const precisionHash = z.string().regex(/^[a-f0-9]{64}$/u)
const report = z.object({
  positionGroups: positionGroups.optional(),
  hasBalloonReadings: z.boolean().optional(),
  flangeScale: flangeScale.optional(), conflictCount: z.int().nonnegative().optional(),
  incomplete: z.boolean().optional(), viewMatchesIncomplete: z.boolean().optional(),
  viewMatches: sourceMatches.optional(),
  tableEvidence: valveDimensionTable.optional(),
  tableAmbiguous: z.boolean().optional(),
  partEvidence: partEvidence.optional(),
  connectionGeometry: connectionGeometry.optional(),
  titleEvidence: titleEvidence.optional(),
  sourceSha256: precisionHash, pdfSha256: precisionHash.optional(), units: z.int().nonnegative(),
  pdfPageSizes: z.array(z.strictObject({
    page: z.int().positive(), width: z.number().positive(), height: z.number().positive(),
  })).max(50).optional(),
  dimensions: z.array(dimension).max(200),
  inserts: z.array(z.object({ path, name: z.string() })).max(500),
  pdfCandidates: z.array(z.object({
    page: z.int().positive(), text: z.string(), value: z.number(),
    outline: z.literal(true).optional(),
    originRatio: z.tuple([ratio, ratio]).optional(),
  })).max(100).optional(),
})

const radiusType = 4

function dimensionLink(item: z.infer<typeof dimension>) {
  const { sourceCircle, sourceEdges } = item
  return {
    id: [...item.insertPath, item.handle].join('/'),
    insertPath: sourceCircle?.insertPath ?? sourceEdges?.insertPath ?? item.insertPath,
    circles: sourceCircle ? [sourceCircle.handle] : item.circles.map(circle => circle.handle),
    edges: sourceEdges?.handles ?? item.linearEdges?.handles ?? [],
    ...(sourceEdges?.segments ? { segments: sourceEdges.segments } : {}),
    ...(item.type === radiusType ? { radius: true as const } : {}),
  }
}

function choices(item: z.infer<typeof dimension>, data: z.infer<typeof report>) {
  const options: PrecisionOption[] = []
  const add = (id: string, label: string, value: number | null) => {
    if (value !== null) options.push({ id, label, value, text: String(Number(value.toPrecision(14))) })
  }
  for (const circle of item.sourceCircle ? [item.sourceCircle] : item.circles) {
    const label = item.sourceCircle ? [...item.sourceCircle.insertPath, circle.handle].join('/') : circle.handle
    add('circle-' + circle.handle, '圆实体 ' + label, circle.value)
  }
  if (item.sourceEdges) {
    const { insertPath, handles, segments, value } = item.sourceEdges
    const labels = handles.map((handle, index) => {
      const segment = segments?.[index]
      return segment ? handle + '#' + String(segment) : handle
    })
    add('edges', '边线 ' + insertPath.join('/') + ' · ' + labels.join(' / '), value)
  } else if (item.linearEdges) {
    add('edges', '边线 ' + item.linearEdges.handles.join(' / '), item.linearEdges.value)
  }
  add('native', '原生测量', item.nativeMeasurement)
  add('definition', '定义点测量', item.definitionMeasurement)
  for (const label of item.labels) {
    if (label.value === null) continue
    options.push({ id: 'text-' + label.handle, label: '标注文字 ' + label.handle, text: label.text, value: label.value })
  }
  for (const index of item.pdfCandidateIndices ?? []) {
    const candidate = data.pdfCandidates?.[index]
    if (!candidate || !data.pdfSha256) throw new Error('PDF 候选与读图记录不匹配。')
    const label = 'PDF 第 ' + String(candidate.page) + (candidate.outline ? ' 页轮廓读数' : ' 页候选')
    options.push({ ...candidate, id: 'pdf-' + String(index), label })
  }
  return options
}

function locateMatches(data: z.infer<typeof report>): PrecisionReview['viewMatches'] {
  const dimensions = data.dimensions.filter(item => item.unit === 'drawing' && item.pdfCandidateIndices?.length)
    .map(item => ({ item, link: dimensionLink(item) }))
  if (!data.pdfSha256 || !data.viewMatches) return data.viewMatches
  const occurrences = new Map<number, number>()
  const locations = data.viewMatches.map((match) => {
    const candidates = new Map<number, string>()
    for (const { item, link } of dimensions) {
      const circle = link.insertPath.join('/') === match.insertPath.join('/') && link.circles.includes(match.circleHandle)
      const projected = match.projections.some(view => matchesProjection(link, view))
      if (!circle && !projected) continue
      for (const index of item.pdfCandidateIndices ?? []) {
        const candidate = data.pdfCandidates?.[index]
        if (candidate?.outline) continue
        const value = candidate?.value
        const expected = item.type === radiusType ? match.diameter / 2 : match.diameter
        if (value !== undefined && Math.abs(value - expected) <= 1e-6) {
          occurrences.set(index, (occurrences.get(index) ?? 0) + 1)
          candidates.set(index, link.id)
        }
      }
    }
    return candidates.size === 1 ? candidates.entries().next().value : undefined
  })
  return data.viewMatches.map((match, position) => {
    // A PDF label shared by dimensions or repeated instances cannot pinpoint either one.
    const location = locations[position]
    if (!location || occurrences.get(location[0]) !== 1) return match
    const [index, dimensionId] = location
    const candidate = data.pdfCandidates?.[index]
    if (!candidate?.originRatio) return match
    return { ...match, pdfLocation: { page: candidate.page, originRatio: candidate.originRatio, dimensionId } }
  })
}

/** Preserve block instance identity even when the same definition is inserted multiple times. */
export function precisionEvidence(input: unknown) {
  const data = report.parse(input)
  const pages = data.titleEvidence?.pdfPageText
  if (data.partEvidence && (!data.pdfSha256 || !pages?.[data.partEvidence.page - 1])) {
    throw new Error('装配明细缺少对应的 PDF 原页，请重新读图。')
  }
  if (pages && (!data.pdfSha256 || data.titleEvidence?.pdf.some(title => !title.page || title.page > pages.length) ||
      data.pdfCandidates?.some(candidate => candidate.page > pages.length))) throw new Error('PDF 来源或页码无效。')
  if (data.flangeScale?.pdfPageText && !data.pdfSha256) throw new Error('比例审阅缺少 PDF 来源。')
  const units = new Map([[1, 'in'], [2, 'ft'], [4, 'mm'], [5, 'cm'], [6, 'm']]).get(data.units) ?? '图纸单位'
  const views = new Map(data.inserts.map(item => [item.path.join('/'), item.name]))
  const rows: PrecisionRow[] = []
  const previousSectionRows: PrecisionRow[] = []
  for (const item of data.dimensions) {
    if (item.status === '一致') {
      // Recreate only the previous reader's unresolved composite labels for this exact attachment.
      if (item.verifiedSectionLabel && !item.insertPath.length && item.labels.length === 1) {
        const labels = item.labels.map(label => ({ ...label, value: null }))
        previousSectionRows.push({ id: item.handle, handle: item.handle, view: '模型空间', unit: units,
          status: '待核', options: choices({ ...item, labels }, data) })
      }
      continue
    }
    const instance = item.insertPath.join('/')
    const view = instance ? (views.get(instance) ?? '块') + ' · ' + instance : '模型空间'
    rows.push({
      id: [...item.insertPath, item.handle].join('/'), handle: item.handle, view,
      unit: item.unit === '°' ? '°' : units, status: item.status, options: choices(item, data),
    })
  }
  if (new Set(rows.map(row => row.id)).size !== rows.length) throw new Error('原图尺寸编号重复，请重新读图。')
  const incomplete = Boolean(data.incomplete || data.viewMatchesIncomplete)
  const inspectionEvidence = data.viewMatches?.length ? {
    paired: Boolean(data.pdfSha256), incomplete,
    links: data.dimensions.filter(item =>
      item.status !== '一致' && item.unit === 'drawing' && (item.sourceCircle || item.sourceEdges || item.insertPath.length))
      .map(dimensionLink),
  } : undefined
  const scale = !incomplete && !data.titleEvidence?.incomplete && !data.dimensions.length && !data.viewMatches?.length &&
    data.conflictCount === 0 && (data.units === 0 || data.units === 1) ? data.flangeScale : undefined
  const connectionDraft = data.units === 4 && data.conflictCount === 0 && !incomplete && !rows.length &&
    !data.viewMatches?.length && !scale && canDraftConnection(data)
  return { rows, units, dwg: data.sourceSha256, pdf: data.pdfSha256, titles: data.titleEvidence, connectionDraft,
    pdfPageSizes: data.pdfPageSizes, tableEvidence: data.tableEvidence, tableAmbiguous: data.tableAmbiguous,
    partEvidence: data.partEvidence,
    connectionGeometry: data.connectionGeometry, scale, previousSectionRows,
    positionGroups: data.positionGroups, hasBalloonReadings: data.hasBalloonReadings,
    matches: locateMatches(data), inspectionEvidence, incomplete }
}
