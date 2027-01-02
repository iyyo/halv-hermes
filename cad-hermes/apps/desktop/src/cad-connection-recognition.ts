import { projectionCandidateId, type PrecisionReview } from './cad-precision-contract.ts'
import type { SectionBindingDecision, SectionRegionDecision, ProjectionDecision } from './cad-precision-contract.ts'
import type { CadRestoreRecognition } from './cad-restore-recognition.ts'

type ConnectionGeometry = NonNullable<PrecisionReview['connectionGeometry']>
type PdfSection = NonNullable<ConnectionGeometry['pdfSectionEvidence']>
type SectionPartition = NonNullable<PdfSection['viewPartitions']>[number]
type ProfileBinding = PdfSection['bindings'][number] | NonNullable<PdfSection['regionBindings']>[number]
type Point = [number, number]
type Bounds = [number, number, number, number]
type AffineTransform = [number, number, number, number, number, number]
type Page = CadRestoreRecognition['pages'][number]
type SourceFile = CadRestoreRecognition['sourceFiles'][number]

export type CadConnectionRecognitionSource = {
  sourceFile: SourceFile
  page: Page
  coordinateScale?: number
  pdfPageSize?: { width: number; height: number; left?: number; bottom?: number; rotation?: 0 | 90 | 180 | 270 }
  sectionBindingDecisions?: readonly SectionBindingDecision[] | undefined
  sectionRegionDecisions?: readonly SectionRegionDecision[] | undefined
  projectionDecisions?: readonly ProjectionDecision[] | undefined
}

function number(value: number) {
  return Number(value.toFixed(9))
}

function applyTransform(matrix: AffineTransform, point: readonly [number, number]): Point {
  const [a, b, c, d, e, f] = matrix
  return [a * point[0] + c * point[1] + e, b * point[0] + d * point[1] + f]
}

function validTransform(matrix: AffineTransform | undefined) {
  return Boolean(matrix && Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]) > 1e-9)
}

// Both sides must be exhausted exactly once. PDF indices refer to the page arrays, not partition offsets.
function uniqueBindings(ids: string[], bindings: ProfileBinding[], indices: number[], total: number) {
  if (!ids.length || ids.length !== bindings.length || ids.length !== indices.length) return false
  const originals = new Set(ids)
  const members = new Set(indices)
  return bindings.every((binding) => {
    const [index] = binding.candidateIndices
    const id = 'handle' in binding ? binding.handle : binding.regionId
    return binding.status === 'matched' && binding.candidateIndices.length === 1 &&
      index !== undefined && Number.isInteger(index) && index >= 0 && index < total &&
      originals.delete(id) && members.delete(index)
  })
}

function profileMatches(section: ConnectionGeometry['sectionView'], pdf: PdfSection, view: SectionPartition) {
  const handles = section.segments?.map(segment => segment.handle) ?? []
  const regions = section.regions ?? []
  const declared = new Set(section.handles)
  if (section.handles.length !== handles.length || !handles.every(handle => declared.delete(handle))) return false
  const edges = new Set(handles)
  if (!regions.every(region => region.handles.every(handle => edges.delete(handle)))) return false
  return uniqueBindings(handles, pdf.bindings, view.segmentIndices, pdf.segments.length) &&
    uniqueBindings(regions.map(region => region.id), pdf.regionBindings ?? [], view.contourIndices, pdf.closedContours.length)
}

function modelBounds(evidence: ConnectionGeometry): Bounds {
  const end = evidence.connectionEnd.bounds
  const section = evidence.sectionView.bounds
  if (!section) return end
  return [Math.min(end[0], section[0]), Math.min(end[1], section[1]),
    Math.max(end[2], section[2]), Math.max(end[3], section[3])]
}

function scaleFor(evidence: ConnectionGeometry, page: Page, requested?: number) {
  if (requested !== undefined) return requested
  const [, , right, bottom] = modelBounds(evidence)
  return Math.min(1, (page.width - 40) / Math.max(right, 1), (page.height - 40) / Math.max(bottom, 1))
}

function region(page: Page, points: readonly Point[], margin = 8): Bounds {
  const left = Math.max(0, Math.min(...points.map(point => point[0])) - margin)
  const top = Math.max(0, Math.min(...points.map(point => point[1])) - margin)
  const right = Math.min(page.width, Math.max(...points.map(point => point[0])) + margin)
  const bottom = Math.min(page.height, Math.max(...points.map(point => point[1])) + margin)
  return [number(left), number(top), number(Math.max(right, left + 1)), number(Math.max(bottom, top + 1))]
}

function association(view: 'end' | 'section', featureGroup: string, evidenceType: 'geometry' | 'projection' | 'user-confirmed', needsConfirmation = false) {
  return { view, featureGroup, evidenceType, ...(needsConfirmation ? { needsConfirmation: true } : {}) }
}

function diameterAssociation(target: string, ambiguity: string) {
  return { view: 'end' as const, featureGroup: 'connection-end-A', annotationTarget: target,
    evidenceType: 'table' as const, ambiguity, needsConfirmation: true }
}

// Keep one scale for both axes so rendering to whole pixels cannot distort holes.
function pdfProjection({ page, pdfPageSize: frame }: CadConnectionRecognitionSource) {
  const rotation = frame?.rotation ?? 0
  const swap = rotation === 90 || rotation === 270
  const scale = frame ? Math.min(page.width / (swap ? frame.height : frame.width),
    page.height / (swap ? frame.width : frame.height)) : 1
  function toImage(point: readonly [number, number]): Point {
    const x = (point[0] - (frame?.left ?? 0)) * scale
    const y = (point[1] - (frame?.bottom ?? 0)) * scale
    switch (rotation) {
      case 90: return [number(y), number(x)]
      case 180: return [number(page.width - x), number(y)]
      case 270: return [number(page.width - y), number(page.height - x)]
      default: return [number(x), number(page.height - y)]
    }
  }
  return { toImage, scale, rotation }
}

export function connectionGeometryToRecognition(
  evidence: ConnectionGeometry, source: CadConnectionRecognitionSource,
): CadRestoreRecognition {
  if (source.sourceFile.attachmentId !== source.page.sourceAttachmentId) throw new Error('识别稿来源文件与页面不匹配。')
  const scale = scaleFor(evidence, source.page, source.coordinateScale)
  if (!Number.isFinite(scale) || scale <= 0) throw new Error('连接端识别稿比例无效。')
  const pdf = pdfProjection(source)
  const anchor = source.pdfPageSize ? evidence.pageAnchor : undefined
  const rotation = anchor ? pdf.rotation : 0
  const pdfEvidence = evidence.pdfSectionEvidence
  const partitions = pdfEvidence?.viewPartitions?.filter(item => item.id === 'section-view') ?? []
  const [sectionPartition] = partitions
  const sectionTransform = sectionPartition?.coordinateTransform
  const sectionTransformAvailable = !sectionPartition || validTransform(sectionTransform)
  const page = anchor ? {
    ...source.page,
    modelAnchor: {
      sourceCenter: pdf.toImage(anchor.pdfCenter),
      modelCenter: anchor.modelCenter,
      ...(rotation ? { rotation } : {}),
    },
  } : source.page
  const pagePointWithTransform = (point: readonly [number, number], matrix?: AffineTransform): Point => {
    if (matrix && (source.pdfPageSize || source.page.coordinateSpace === 'pdf-points')) {
      return pdf.toImage(applyTransform(matrix, point))
    }
    return [number(point[0] * scale), number(source.page.height - point[1] * scale)]
  }
  const anchorTransform = anchor
    ? [anchor.pointsPerUnit, 0, 0, anchor.pointsPerUnit,
      anchor.pdfCenter[0] - anchor.modelCenter[0] * anchor.pointsPerUnit,
      anchor.pdfCenter[1] - anchor.modelCenter[1] * anchor.pointsPerUnit] as AffineTransform
    : undefined
  const pagePoint = (point: readonly [number, number]) => pagePointWithTransform(point, anchorTransform)
  const sectionPagePoint = (point: readonly [number, number]) => pagePointWithTransform(point, sectionTransform ?? anchorTransform)
  const radiusScale = anchor ? anchor.pointsPerUnit * pdf.scale : scale
  const frontView = pdfEvidence?.viewPartitions?.find(item => item.id === 'front-view')
  const pdfSectionSegmentCount = sectionPartition?.segmentIndices.length ?? 0
  const sourceSectionSegmentCount = evidence.sectionView.segments?.length ?? 0
  // A detached side profile can be calibrated even if the drawing lacks a separate front view.
  const alignedProfile = pdfEvidence?.previewBounds && evidence.pageAnchor?.method === 'vector-hole-pattern' &&
    evidence.pageAnchor.page === pdfEvidence.page && pdfEvidence.page === page.pageNumber &&
    partitions.length === 1 && sectionPartition?.role === 'section' && sectionPartition.status === 'located' && sectionTransformAvailable &&
    profileMatches(evidence.sectionView, pdfEvidence, sectionPartition)
  const useCadSection = sectionTransformAvailable && (!pdfEvidence?.previewBounds || alignedProfile)
  const usePdfVectorTrace = Boolean(sectionPartition && pdfEvidence &&
    (!useCadSection || (!alignedProfile && frontView?.status === 'unresolved') ||
      pdfSectionSegmentCount > Math.max(sourceSectionSegmentCount * 2, 32)))
  const pageCirclePoints = (center: readonly [number, number], radius: number) => {
    const [x, y] = center
    return [pagePoint([x - radius, y - radius]), pagePoint([x + radius, y + radius])] as const
  }
  const sourceRegion = (points: readonly Point[]) => ({ pageId: page.id, bounds: region(page, points) })
  const end = evidence.connectionEnd
  const sectionDecisions = new Map(source.sectionBindingDecisions?.map(item => [item.handle, item]) ?? [])
  const regionDecisions = new Map(source.sectionRegionDecisions?.map(item => [item.regionId, item]) ?? [])
  const projectionDecisions = new Map(source.projectionDecisions?.map(item => [item.id, item]) ?? [])
  const projectionConfirmed = evidence.projectionCandidates.some((candidate) => {
    const decision = projectionDecisions.get(projectionCandidateId(candidate))
    return decision?.status === 'accepted' && decision.evidenceFingerprint === candidate.evidenceFingerprint
  })
  const circle = (id: string, center: readonly [number, number], radius: number,
    group: string,
    featureAssociation: CadRestoreRecognition['entities'][number]['featureAssociation'] = association('end', group, 'geometry')) => ({
    id, pageId: page.id, geometry: { type: 'circle' as const, center: pagePoint(center), radius: number(radius * radiusScale) },
    layer: evidence.sourceLayer, sourceRegion: sourceRegion(pageCirclePoints(center, radius)), confidence: evidence.confidence,
    featureAssociation,
  })
  const entities: CadRestoreRecognition['entities'] = [
    circle('connection-end-A-outer', end.center, end.outer.diameter / 2, 'connection-end-A'),
    circle('connection-end-A-bore', end.center, end.bore.diameter / 2, 'connection-end-A'),
    { ...circle('hole-pattern-a', end.center, end.pitch.diameter / 2, 'hole-pattern-a'), layer: 'CONNECTION_NOTES' },
    ...end.holes.map((hole, index) => circle(`hole-a-${index + 1}`, hole.center, hole.radius, 'hole-pattern-a',
      { ...association('end', 'hole-pattern-a', 'geometry'), projectionSource: 'connection-end-A' })),
  ]
  const regions = evidence.sectionView.regions ?? []
  const categoryOf = (region: typeof regions[number]) => region.category ??
    (region.kind === 'material' || region.kind === 'void' ? region.kind : 'unknown')
  const confirmedRegions = new Set(regions.filter((region) => {
    const binding = evidence.pdfSectionEvidence?.regionBindings?.find(item => item.regionId === region.id)
    const decision = binding && regionDecisions.get(region.id)
    const category = categoryOf(region)
    const categoryConfirmed = region.category === undefined || (decision?.category !== undefined && decision.category !== 'unknown')
    return projectionConfirmed && decision?.status === 'accepted' && decision.evidenceFingerprint === binding?.evidenceFingerprint &&
      categoryConfirmed && category !== 'unknown'
  }).flatMap(region => region.handles))
  if (useCadSection) {
    for (const region of regions) {
      const binding = evidence.pdfSectionEvidence?.regionBindings?.find(item => item.regionId === region.id)
      const decision = binding && regionDecisions.get(region.id)
      if (decision?.status === 'rejected') continue
      const confirmed = decision?.status === 'accepted' && decision.evidenceFingerprint === binding?.evidenceFingerprint
        && projectionConfirmed && (region.category === undefined || (decision.category !== undefined && decision.category !== 'unknown'))
      const category = decision?.category ?? categoryOf(region)
      if ((usePdfVectorTrace || alignedProfile) && !confirmed) continue
      const points = region.points.map(point => sectionPagePoint(point))
      entities.push({ id: `section-region-${region.id}`, pageId: page.id,
        geometry: { type: 'polyline', points, closed: true }, layer: evidence.sectionView.layer,
        sourceRegion: sourceRegion(points), confidence: evidence.confidence,
        featureAssociation: confirmed
          ? { ...association('section', 'section-view', 'user-confirmed'), category, projectionSource: 'connection-end-A',
            ...(decision.candidateIndex === undefined ? {} : { candidateIndex: decision.candidateIndex }) }
          : { ...association('section', 'section-view', 'projection', true), category, projectionSource: 'connection-end-A' } })
      if (confirmed && category === 'material' && region.kind === 'material') {
        const first = points[0]
        const last = points[points.length - 1]
        const hatchPoints = first?.[0] === last?.[0] && first?.[1] === last?.[1] ? points.slice(0, -1) : points
        entities.push({ id: `section-hatch-${region.id}`, pageId: page.id,
          geometry: { type: 'hatch', points: hatchPoints }, layer: 'HATCH', sourceRegion: sourceRegion(points), confidence: evidence.confidence,
          featureAssociation: { ...association('section', 'section-view', 'user-confirmed'), category, projectionSource: 'connection-end-A',
            ...(decision.candidateIndex === undefined ? {} : { candidateIndex: decision.candidateIndex }) } })
      }
    }
  }
  if (usePdfVectorTrace && sectionPartition && pdfEvidence) {
    const traceAssociation = {
      ...association('section', 'pdf-vector-trace', 'geometry', true),
      ambiguity: '源 DWG 缺少完整主剖面，当前仅引用同版 PDF 矢量线稿，需人工确认后才能进入模型校准。',
    }
    for (const [traceIndex, segmentIndex] of [...new Set(sectionPartition.segmentIndices)].entries()) {
      const segment = pdfEvidence.segments[segmentIndex]
      if (!segment) continue
      const start = pdf.toImage(segment.start)
      const finish = pdf.toImage(segment.end)
      entities.push({ id: `pdf-section-trace-${traceIndex + 1}`, pageId: page.id,
        geometry: { type: 'line', start, end: finish }, layer: 'PDF_SECTION_TRACE',
        sourceRegion: sourceRegion([start, finish]), confidence: sectionPartition.confidence,
        featureAssociation: traceAssociation })
    }
    for (const [traceIndex, contourIndex] of [...new Set(sectionPartition.contourIndices)].entries()) {
      const contour = pdfEvidence.closedContours[contourIndex]
      if (!contour) continue
      const points = contour.points.map(pdf.toImage)
      entities.push({ id: `pdf-section-contour-${traceIndex + 1}`, pageId: page.id,
        geometry: { type: 'polyline', points, closed: contour.closed }, layer: 'PDF_SECTION_TRACE',
        sourceRegion: sourceRegion(points), confidence: sectionPartition.confidence,
        featureAssociation: traceAssociation })
    }
  } else if (useCadSection) {
    for (const segment of evidence.sectionView.segments ?? []) {
      if (confirmedRegions.has(segment.handle)) continue
      const start = sectionPagePoint(segment.start)
      const finish = sectionPagePoint(segment.end)
      const binding = evidence.pdfSectionEvidence?.bindings.find(item => item.handle === segment.handle)
      const decision = binding && sectionDecisions.get(segment.handle)
      const confirmed = decision?.status === 'accepted' && decision.evidenceFingerprint === binding?.evidenceFingerprint
      const featureAssociation = confirmed
        ? { ...association('section', 'section-view', 'user-confirmed'), projectionSource: 'connection-end-A',
          ...(decision.candidateIndex === undefined ? {} : { candidateIndex: decision.candidateIndex }) }
        : { ...association('section', 'section-view', 'projection', true), projectionSource: 'connection-end-A' }
      entities.push({ id: `section-view-${segment.handle}`, pageId: page.id,
        geometry: { type: 'line', start, end: finish }, layer: evidence.sectionView.layer,
        sourceRegion: sourceRegion([start, finish]), confidence: evidence.confidence,
        featureAssociation })
    }
  }
  const [left, top, right, bottom] = end.bounds
  const labels = [
    ['hole-callout-a', `${end.holeCount}-Ø${number(end.holeDiameter)}`, [right + 35, top + 20] as Point, 'hole-pattern-a'],
    ['outer-callout-a', `Ø${number(end.outer.diameter)}`, [left, top - 20] as Point, 'connection-end-A-outer'],
    ['bore-callout-a', `Ø${number(end.bore.diameter)}`, [left, bottom + 20] as Point, 'connection-end-A-bore'],
    ['pitch-callout-a', `Ø${number(end.pitch.diameter)}`, [right + 35, bottom - 20] as Point, 'hole-pattern-a'],
  ] as const
  for (const [id, value, point, target] of labels) {
    const insert = pagePoint(point)
    entities.push({ id, pageId: page.id, geometry: { type: 'text', insert, value, height: number(5 * radiusScale), rotation },
      layer: 'CONNECTION_NOTES', sourceRegion: sourceRegion([insert]), confidence: evidence.confidence,
      featureAssociation: { ...diameterAssociation(target, '尺寸表已确认数值，原图文字落点需要人工核对。'), evidenceType: 'table' } })
  }
  const dimension = (id: string, value: number, target: string, center = end.center) => {
    const start = pagePoint([center[0] - value / 2, center[1]])
    const finish = pagePoint([center[0] + value / 2, center[1]])
    return { id, pageId: page.id, kind: 'diameter' as const, value, unit: 'mm' as const,
      source: 'printed-dimension' as const, sourceRegion: sourceRegion([start, finish]), confidence: evidence.confidence,
      measurement: { start, end: finish, angle: rotation }, featureAssociation: diameterAssociation(target, '尺寸表数值与 DWG 连接端几何一致，标注归属仍需人工确认。') }
  }
  // The group callout belongs to the pattern. The measured diameter crosses an actual hole.
  const representative = end.holes[0]
  if (!representative) throw new Error('连接端缺少可标注的连接孔。')
  const dimensions: CadRestoreRecognition['dimensions'] = [
    dimension('outer-diameter-a', end.outer.diameter, 'connection-end-A-outer'),
    dimension('bore-diameter-a', end.bore.diameter, 'connection-end-A-bore'),
    dimension('pcd-a', end.pitch.diameter, 'hole-pattern-a'),
    dimension('hole-diameter-a', end.holeDiameter, 'hole-a-1', representative.center),
  ]
  return { schemaVersion: 1, sourceFiles: [source.sourceFile], pages: [page], units: 'mm', entities, dimensions }
}
