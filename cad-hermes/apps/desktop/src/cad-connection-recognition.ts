import type { PrecisionReview } from './cad-precision-contract.ts'
import type { CadRestoreRecognition } from './cad-restore-recognition.ts'

type ConnectionGeometry = NonNullable<PrecisionReview['connectionGeometry']>
type Point = [number, number]
type Bounds = [number, number, number, number]
type Page = CadRestoreRecognition['pages'][number]
type SourceFile = CadRestoreRecognition['sourceFiles'][number]

export type CadConnectionRecognitionSource = {
  sourceFile: SourceFile
  page: Page
  coordinateScale?: number
  pdfPageSize?: { width: number; height: number }
}

function number(value: number) {
  return Number(value.toFixed(9))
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
  const page = anchor ? {
    ...source.page,
    modelAnchor: {
      sourceCenter: [anchor.pdfCenter[0] * anchor.imageScale,
        source.page.height - anchor.pdfCenter[1] * anchor.imageScale] as Point,
      modelCenter: anchor.modelCenter,
    },
  } : source.page
  const pagePoint = ([x, y]: readonly [number, number]): Point => {
    if (anchor) {
      const pdfX = anchor.pdfCenter[0] + (x - anchor.modelCenter[0]) * anchor.pointsPerUnit
      const pdfY = anchor.pdfCenter[1] + (y - anchor.modelCenter[1]) * anchor.pointsPerUnit
      return [number(pdfX * anchor.imageScale), number(source.page.height - pdfY * anchor.imageScale)]
    }
    return [number(x * scale), number(source.page.height - y * scale)]
  }
  const radiusScale = anchor ? anchor.pointsPerUnit * anchor.imageScale : scale
  const pageCirclePoints = (center: readonly [number, number], radius: number) => {
    const [x, y] = center
    return [pagePoint([x - radius, y - radius]), pagePoint([x + radius, y + radius])] as const
  }
  const sourceRegion = (points: readonly Point[]) => ({ pageId: page.id, bounds: region(page, points) })
  const end = evidence.connectionEnd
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
  for (const segment of evidence.sectionView.segments ?? []) {
    const start = pagePoint(segment.start)
    const finish = pagePoint(segment.end)
    entities.push({ id: `section-view-${segment.handle}`, pageId: page.id,
      geometry: { type: 'line', start, end: finish }, layer: evidence.sectionView.layer,
      sourceRegion: sourceRegion([start, finish]), confidence: evidence.confidence,
      featureAssociation: { ...association('section', 'section-view', 'projection', true), projectionSource: 'connection-end-A' } })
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
