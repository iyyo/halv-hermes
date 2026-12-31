import { projectionCandidateId, type PrecisionReview } from './cad-precision-contract.ts'
import type { SectionBindingDecision, SectionRegionDecision, ProjectionDecision } from './cad-precision-contract.ts'
import type { CadRestoreRecognition } from './cad-restore-recognition.ts'

type ConnectionGeometry = NonNullable<PrecisionReview['connectionGeometry']>
type Point = [number, number]
type Bounds = [number, number, number, number]
type AffineTransform = [number, number, number, number, number, number]
type Page = CadRestoreRecognition['pages'][number]
type SourceFile = CadRestoreRecognition['sourceFiles'][number]

export type CadConnectionRecognitionSource = {
  sourceFile: SourceFile
  page: Page
  coordinateScale?: number
  pdfPageSize?: { width: number; height: number }
  sectionBindingDecisions?: readonly SectionBindingDecision[]
  sectionRegionDecisions?: readonly SectionRegionDecision[]
  projectionDecisions?: readonly ProjectionDecision[]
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

function association(view: 'end' | 'section', featureGroup: string, evidenceType: 'geometry' | 'projection', needsConfirmation = false) {
  return { view, featureGroup, evidenceType, ...(needsConfirmation ? { needsConfirmation: true } : {}) }
}

function diameterAssociation(target: string, ambiguity: string) {
  return { view: 'end' as const, featureGroup: 'connection-end-A', annotationTarget: target,
    evidenceType: 'table' as const, ambiguity, needsConfirmation: true }
}

function pagePdfPoint(page: Page, point: readonly [number, number], imageScale = 1): Point {
  return [number(point[0] * imageScale), number(page.height - point[1] * imageScale)]
}

export function connectionGeometryToRecognition(
  evidence: ConnectionGeometry, source: CadConnectionRecognitionSource,
): CadRestoreRecognition {
  if (source.sourceFile.attachmentId !== source.page.sourceAttachmentId) throw new Error('识别稿来源文件与页面不匹配。')
  const scale = scaleFor(evidence, source.page, source.coordinateScale)
  if (!Number.isFinite(scale) || scale <= 0) throw new Error('连接端识别稿比例无效。')
  const anchor = evidence.pageAnchor && source.pdfPageSize
    ? {
      ...evidence.pageAnchor,
      imageScale: Math.min(source.page.width / source.pdfPageSize.width, source.page.height / source.pdfPageSize.height),
    } : undefined
  const sectionPartition = evidence.pdfSectionEvidence?.viewPartitions?.find(item => item.id === 'section-view')
  const sectionTransform = sectionPartition?.coordinateTransform
  const sectionTransformAvailable = !sectionPartition || validTransform(sectionTransform)
  const imageScale = source.pdfPageSize
    ? Math.min(source.page.width / source.pdfPageSize.width, source.page.height / source.pdfPageSize.height)
    : source.page.coordinateSpace === 'pdf-points' ? 1 : undefined
  const page = anchor ? {
    ...source.page,
    modelAnchor: {
      sourceCenter: [anchor.pdfCenter[0] * anchor.imageScale,
        source.page.height - anchor.pdfCenter[1] * anchor.imageScale] as Point,
      modelCenter: anchor.modelCenter,
    },
  } : source.page
  const pagePointWithTransform = (point: readonly [number, number], matrix?: AffineTransform): Point => {
    if (matrix && imageScale !== undefined) {
      const [pdfX, pdfY] = applyTransform(matrix, point)
      return [number(pdfX * imageScale), number(source.page.height - pdfY * imageScale)]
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
  const radiusScale = anchor ? anchor.pointsPerUnit * anchor.imageScale : scale
  const pdfEvidence = evidence.pdfSectionEvidence
  const frontView = pdfEvidence?.viewPartitions?.find(item => item.id === 'front-view')
  const pdfSectionSegmentCount = sectionPartition?.segmentIndices.length ?? 0
  const sourceSectionSegmentCount = evidence.sectionView.segments?.length ?? 0
  const usePdfVectorTrace = Boolean(sectionPartition && pdfEvidence &&
    (!sectionTransformAvailable || frontView?.status === 'unresolved' ||
      pdfSectionSegmentCount > Math.max(sourceSectionSegmentCount * 2, 32)))
  const pdfImageScale = imageScale ?? 1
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
    featureAssociation = association('end', group, 'geometry')) => ({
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
  if (sectionTransformAvailable) {
    for (const region of regions) {
      const binding = evidence.pdfSectionEvidence?.regionBindings?.find(item => item.regionId === region.id)
      const decision = binding && regionDecisions.get(region.id)
      if (decision?.status === 'rejected') continue
      const confirmed = decision?.status === 'accepted' && decision.evidenceFingerprint === binding?.evidenceFingerprint
        && projectionConfirmed && (region.category === undefined || (decision.category !== undefined && decision.category !== 'unknown'))
      const category = decision?.category ?? categoryOf(region)
      if (usePdfVectorTrace && !confirmed) continue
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
    for (const [traceIndex, segmentIndex] of sectionPartition.segmentIndices.entries()) {
      const segment = pdfEvidence.segments[segmentIndex]
      if (!segment) continue
      const start = pagePdfPoint(page, segment.start, pdfImageScale)
      const finish = pagePdfPoint(page, segment.end, pdfImageScale)
      entities.push({ id: `pdf-section-trace-${traceIndex + 1}`, pageId: page.id,
        geometry: { type: 'line', start, end: finish }, layer: 'PDF_SECTION_TRACE',
        sourceRegion: sourceRegion([start, finish]), confidence: sectionPartition.confidence,
        featureAssociation: traceAssociation })
    }
    for (const [traceIndex, contourIndex] of sectionPartition.contourIndices.entries()) {
      const contour = pdfEvidence.closedContours[contourIndex]
      if (!contour) continue
      const points = contour.points.map(point => pagePdfPoint(page, point, pdfImageScale))
      entities.push({ id: `pdf-section-contour-${traceIndex + 1}`, pageId: page.id,
        geometry: { type: 'polyline', points, closed: contour.closed }, layer: 'PDF_SECTION_TRACE',
        sourceRegion: sourceRegion(points), confidence: sectionPartition.confidence,
        featureAssociation: traceAssociation })
    }
  } else if (sectionTransformAvailable) {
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
    entities.push({ id, pageId: page.id, geometry: { type: 'text', insert, value, height: number(5 * radiusScale), rotation: 0 },
      layer: 'CONNECTION_NOTES', sourceRegion: sourceRegion([insert]), confidence: evidence.confidence,
      featureAssociation: { ...diameterAssociation(target, '尺寸表已确认数值，原图文字落点需要人工核对。'), evidenceType: 'table' } })
  }
  const dimension = (id: string, value: number, radius: number, target: string) => {
    const start = pagePoint([end.center[0] - radius, end.center[1]])
    const finish = pagePoint([end.center[0] + radius, end.center[1]])
    return { id, pageId: page.id, kind: 'diameter' as const, value, unit: 'mm' as const,
      source: 'printed-dimension' as const, sourceRegion: sourceRegion([start, finish]), confidence: evidence.confidence,
      measurement: { start, end: finish, angle: 0 }, featureAssociation: diameterAssociation(target, '尺寸表数值与 DWG 连接端几何一致，标注归属仍需人工确认。') }
  }
  const dimensions: CadRestoreRecognition['dimensions'] = [
    dimension('outer-diameter-a', end.outer.diameter, end.outer.diameter / 2, 'connection-end-A-outer'),
    dimension('bore-diameter-a', end.bore.diameter, end.bore.diameter / 2, 'connection-end-A-bore'),
    dimension('pcd-a', end.pitch.diameter, end.pitch.diameter / 2, 'hole-pattern-a'),
    dimension('hole-diameter-a', end.holeDiameter, end.holeDiameter / 2, 'hole-pattern-a'),
  ]
  return { schemaVersion: 1, sourceFiles: [source.sourceFile], pages: [page], units: 'mm', entities, dimensions }
}
