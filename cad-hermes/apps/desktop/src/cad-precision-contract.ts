/** Shared renderer contract for read-only source evidence and explicit user decisions. */
import { z } from 'zod'

const id = z.string().min(1).max(2048)
const ratio = z.number().min(0).max(1)
const titleField = { field: z.enum(['number', 'revision']), value: z.string().trim().min(1).max(256) }
const pdfPageText = z.array(z.boolean()).min(1).max(50)
export const titleEvidence = z.object({
  pdfPageText: pdfPageText.optional(),
  incomplete: z.boolean().optional(),
  dwg: z.array(z.object({ ...titleField, handle: id })),
  pdf: z.array(z.object({ ...titleField, page: z.int().positive() })),
})
const valveDimensionField = z.strictObject({
  name: z.enum(['DN', 'L', 'L2', 'D', 'D1', 'D2', 'b', 'f']), value: z.number().positive(), text: id,
  originRatio: z.tuple([ratio, ratio]).optional(),
})
export const valveDimensionTable = z.strictObject({
  page: z.int().positive(), title: id, units: z.literal('mm'), fields: z.array(valveDimensionField).length(8),
  holePattern: z.strictObject({ count: z.int().positive(), diameter: z.number().positive(), text: id,
    originRatio: z.tuple([ratio, ratio]).optional() }),
})
const connectionPoint = z.tuple([z.number(), z.number()])
const connectionBounds = z.tuple([z.number(), z.number(), z.number(), z.number()])
const connectionHandle = z.string().regex(/^[0-9a-f]{1,32}$/iu)
const connectionPageAnchor = z.strictObject({
  page: z.int().positive(), modelCenter: connectionPoint, pdfCenter: connectionPoint,
  pointsPerUnit: z.number().positive(), confidence: z.number().min(0).max(1),
  method: z.literal('vector-concentric-circles'),
})
const connectionDimension = z.strictObject({
  name: z.enum(['D', 'D1', 'D2', 'holeDiameter', 'holeCount']), value: z.number().positive(),
  handles: z.array(connectionHandle).min(1).max(1994),
})
const connectionSegment = z.strictObject({ handle: connectionHandle, start: connectionPoint, end: connectionPoint })
export const connectionGeometry = z.strictObject({
  version: z.literal(1), units: z.literal('mm'), sourceLayer: id, confidence: z.number().min(0).max(1),
  pageAnchor: connectionPageAnchor.optional(),
  connectionEnd: z.strictObject({
    id, view: z.literal('end'), center: connectionPoint, bounds: connectionBounds,
    outer: z.strictObject({ handle: connectionHandle, diameter: z.number().positive() }),
    bore: z.strictObject({ handle: connectionHandle, diameter: z.number().positive() }),
    pitch: z.strictObject({ handle: connectionHandle.nullable(), diameter: z.number().positive(),
      source: z.enum(['geometry', 'hole-centres']) }),
    holeDiameter: z.number().positive(), holeCount: z.int().positive(),
    holes: z.array(z.strictObject({ handle: connectionHandle, center: connectionPoint,
      radius: z.number().positive(), angleDegrees: z.number().min(0).lt(360) })).min(3).max(1994),
    entityHandles: z.array(connectionHandle).min(3).max(1994),
  }),
  sectionView: z.strictObject({ id, view: z.literal('section'), layer: id,
    handles: z.array(connectionHandle).max(2000), segments: z.array(connectionSegment).max(2000).optional(),
    bounds: connectionBounds.nullable() }),
  projectionCandidates: z.array(z.strictObject({ sourceView: id, targetView: id,
    relation: z.literal('orthographic'), axis: z.enum(['x', 'y']),
    evidence: z.strictObject({ sourceHandles: z.array(connectionHandle).min(1).max(1994),
      targetHandles: z.array(connectionHandle).max(2000) }), needsConfirmation: z.boolean(), reason: id,
  })).max(8),
  dimensions: z.array(connectionDimension).min(4).max(8),
  tableChecks: z.array(z.strictObject({ name: z.enum(['D', 'D1', 'D2', 'holeDiameter', 'holeCount']),
    geometryValue: z.number().positive(), tableValue: z.number().positive(), absoluteError: z.number().min(0),
    status: z.enum(['一致', '差异']), handles: z.array(connectionHandle).min(1).max(1994) })).max(8),
})
const precisionOption = z.object({
  id, label: id, value: z.number(), text: id, page: z.int().positive().optional(),
  pdfBlocked: z.boolean().optional(),
  originRatio: z.tuple([ratio, ratio]).optional(),
})
const precisionRow = z.object({
  pdfBlocked: z.boolean().optional(),
  id, handle: id, view: id, unit: id, status: id, options: z.array(precisionOption),
})
export const precisionDecision = z.strictObject({
  pdfView: z.string().trim().min(1).max(120).optional(),
  id, source: id, value: z.number(), reason: z.string().trim().max(500).optional(),
})
const view = { insertPath: z.array(z.string().regex(/^[a-f0-9]{1,32}$/iu)).min(1).max(12), viewName: id }
const handle = view.insertPath.element
const diameter = z.number().positive().max(1e6)
export const sectionThickness = z.number().positive().max(1e6).refine(value => Number(value.toFixed(8)) === value)
export const flangeChange = z.union([
  z.strictObject({ holeCount: z.int().min(1).max(1994) }),
  z.strictObject({ holeDiameter: diameter }),
  z.strictObject({ pitchDiameter: diameter }),
  z.strictObject({ thickness: sectionThickness }),
  z.strictObject({ fullSection: z.literal(true) }),
])
export type FlangeChange = z.infer<typeof flangeChange>
export function sectionChange(change: FlangeChange) {
  return 'thickness' in change || 'fullSection' in change
}
const sourceGroup = z.strictObject({
  pitchDiameter: diameter, holeDiameter: diameter,
  holes: z.array(z.strictObject({ handle, angleDegrees: z.number().min(0).lt(360) })).min(3).max(1994),
  verifiedSelection: z.strictObject({
    firstHandle: handle, direction: z.enum(['clockwise', 'counterclockwise']),
  }).optional(),
})
function uniform({ holes }: z.infer<typeof sourceGroup>) {
  const step = 360 / holes.length
  const first = holes[0]
  return !!first && holes.every((hole, index) => Math.abs(hole.angleDegrees - first.angleDegrees - step * index) < 1e-5)
}
const flangeCandidate = z.strictObject({
  insertPath: z.array(handle).max(12), outerHandle: handle, boreHandle: handle,
  outerDiameter: diameter, boreDiameter: diameter, ...sourceGroup.shape,
  additionalGroups: z.array(sourceGroup).min(1).max(7).optional(),
  sourceOrder: z.array(z.int().min(1).max(8)).min(2).max(8).optional(),
}).refine((candidate) => {
  const { insertPath, outerHandle, boreHandle, sourceOrder } = candidate
  const groups = [candidate, ...candidate.additionalGroups ?? []]
  if (sourceOrder && (sourceOrder.length !== groups.length || new Set(sourceOrder).size !== groups.length ||
      sourceOrder.some(number => number > groups.length))) return false
  if (!groups.every(uniform)) return false
  if (groups.some(group => group.verifiedSelection)) {
    if (insertPath.length || !groups.every(({ holes, verifiedSelection }) =>
      verifiedSelection && holes.some(hole => hole.handle === verifiedSelection.firstHandle))) return false
  }
  if (groups.some((group, i) => i > 0 && (groups[i - 1]?.pitchDiameter ?? 0) - group.pitchDiameter < 0.01)) return false
  const holes = groups.flatMap(group => group.holes)
  if (holes.length > 1994) return false
  const handles = [...insertPath, outerHandle, boreHandle, ...holes.map(hole => hole.handle)]
  return new Set(handles.map(value => value.toUpperCase())).size === handles.length
})
export const requestedGroup = z.string().regex(/^(?:第[1-9]\d{0,5}组|G[1-9]\d{0,5})$/u)
export const flangeRebuild = z.strictObject({
  candidate: flangeCandidate, change: flangeChange, target: requestedGroup.optional(),
}).refine(item => !item.target || (!!item.candidate.additionalGroups && !sectionChange(item.change)))
const detail = z.object({
  ...view, circleHandle: handle, scale: z.number().gt(1), label: z.string().trim().min(1).max(64),
  leaderHandle: handle, sourceTextHandle: handle, detailTextHandle: handle,
})
const section = z.strictObject({
  label: z.string().regex(/^([A-Z])-\1$/u), scale: z.number().positive(),
  cutSegment: z.int().positive().refine(value => value % 2 === 1).optional(),
  cutHandle: handle, markerHandles: z.tuple([handle, handle]), titleHandle: handle,
}).refine(({ cutHandle, markerHandles, titleHandle }) =>
  new Set([cutHandle, ...markerHandles, titleHandle].map(value => value.toUpperCase())).size === 4)
export const edgeSegments = z.tuple([z.int().positive().nullable(), z.int().positive().nullable()])
const sourceMatch = z.object({
  ...view, circleHandle: id, diameter: z.number().positive(), modelSpace: z.literal(true).optional(),
  blockTransform: z.object({ rotation: z.number().min(0).lt(360), scale: z.number().positive() }).optional(),
  detail: detail.optional(),
  enlargements: z.array(z.object({ insertPath: view.insertPath, scale: z.number().gt(1) })).max(64).optional(),
  projections: z.array(z.object({
    ...view, edgeHandles: z.tuple([id, id]), axis: z.enum(['x', 'y']), modelSpace: z.literal(true).optional(),
    axisAngle: z.number().min(0).lt(180).optional(),
    edgeSegments: edgeSegments.optional(),
    section: section.optional(),
  })).min(1).max(3),
}).refine((match) => {
  const sections = match.projections.filter(view => view.section).length
  if (sections > 1 || match.projections.length - sections > 2) return false
  const rotation = match.blockTransform?.rotation ?? 0
  return match.projections.every(({ axis, axisAngle }) => {
    if (rotation % 90 === 0) return axisAngle === undefined
    const expected = (rotation + (axis === 'x' ? 0 : 90)) % 180
    return axisAngle !== undefined && Math.abs(axisAngle - expected) < 1e-7
  })
})
export const sourceMatches = z.array(sourceMatch).max(200)
export const viewMatches = z.array(sourceMatch.safeExtend({
  pdfLocation: z.object({
    page: z.int().positive(), originRatio: z.tuple([ratio, ratio]), dimensionId: id,
  }).optional(),
})).max(200)
export const viewDecision = z.strictObject({ id, status: z.enum(['same', 'different']) })
export type ViewDecision = z.infer<typeof viewDecision>
type Match = z.infer<typeof viewMatches>[number]

/** The parent job binds file contents. Each side view has its own geometric identity. */
export function projectionId(match: Match, projection: Match['projections'][number]) {
  const evidence = projection.section
  return JSON.stringify([match.insertPath, match.circleHandle, match.diameter,
    projection.insertPath, projection.axis, projection.edgeHandles, projection.edgeSegments,
    ...(projection.axisAngle === undefined ? [] : [projection.axisAngle]),
    ...(evidence ? ['section', evidence.label, evidence.cutHandle, evidence.markerHandles,
      evidence.titleHandle, evidence.scale] : []),
    ...(evidence?.cutSegment === undefined ? [] : [evidence.cutSegment])])
}

/** Keep the leader and both labels in the identity so a replacement callout needs review. */
export function detailId(match: Match, target: NonNullable<Match['detail']>) {
  return JSON.stringify(['detail', match.insertPath, match.circleHandle, match.diameter,
    target.insertPath, target.circleHandle, target.scale, target.label, target.leaderHandle,
    target.sourceTextHandle, target.detailTextHandle])
}

const deviation = z.number().min(-1e6).max(1e6)
const text = z.string().trim().min(1).refine(value => !/[\p{Cc}\p{Cs}]/u.test(value))
export const precisionItem = z.strictObject({
  id, name: text.max(64), lower: deviation, upper: deviation, basis: text.max(120),
}).refine(item => item.lower < item.upper)
export type PrecisionItem = z.infer<typeof precisionItem>
export const sourceCircle = z.string().regex(/^(?:[a-f0-9]{1,32}\/){1,12}[a-f0-9]{1,32}$/iu)
export const sourcePath = z.string().regex(/^(?:[a-f0-9]{1,32}\/){0,11}[a-f0-9]{1,32}$/iu)
export const viewportHandle = handle

export function sourcePathOf(id: string) {
  return id.slice(0, id.lastIndexOf('/'))
}
/** x is relative to the sheet width, y to the current drawing segment, excluding tables. */
export const inspectionPosition = z.strictObject({ x: ratio, y: ratio })
export type InspectionPosition = z.infer<typeof inspectionPosition>
export const inspectionEvidence = z.object({
  paired: z.boolean(), incomplete: z.boolean(),
  links: z.array(z.object({
    id, insertPath: view.insertPath, circles: z.array(handle), edges: z.array(handle),
    segments: edgeSegments.optional(),
    radius: z.literal(true).optional(),
  })).max(200),
})

type EvidenceLink = z.infer<typeof inspectionEvidence>['links'][number]

/** Extension points may be reversed. Each segment must stay paired with its own handle. */
export function matchesProjection(link: EvidenceLink, view: Match['projections'][number]) {
  if (link.edges.length !== 2 || link.insertPath.join('/') !== view.insertPath.join('/')) return false
  const sameEdge = (a: number, b: number) => link.edges[a] === view.edgeHandles[b] &&
    (link.segments?.[a] ?? null) === (view.edgeSegments?.[b] ?? null)
  return (sameEdge(0, 0) && sameEdge(1, 1)) || (sameEdge(0, 1) && sameEdge(1, 0))
}

const scaleReading = z.strictObject({ raw: diameter, value: diameter, insertHandle: handle, textHandle: handle })
const sideReading = scaleReading.extend({ decimals: z.int().min(0).max(8) })
const sideScale = z.strictObject({
  scale: z.number().min(1e-4).max(1e4), profileHandles: z.array(handle).length(3),
  thickness: sideReading, faceDiameter: sideReading, faceHeight: sideReading,
})
export const flangeScale = z.strictObject({
  scale: z.number().positive().max(1e6), unit: z.literal('in'),
  outerHandle: handle, holeHandles: z.array(handle).min(3).max(1994),
  outer: scaleReading, hole: scaleReading, pitch: scaleReading,
  side: sideScale.optional(), pdfPageText: pdfPageText.optional(),
}).refine(({ scale, outerHandle, holeHandles, outer, hole, pitch, side }) => {
  const readings = [outer, hole, pitch]
  const handles = [outerHandle, ...holeHandles, ...readings.flatMap(item => [item.insertHandle, item.textHandle])]
  if (side) {
    if (side.faceDiameter.raw / side.scale >= pitch.value - hole.value) return false
    handles.push(...side.profileHandles)
    for (const item of [side.thickness, side.faceDiameter, side.faceHeight]) {
      handles.push(item.insertHandle, item.textHandle)
      const halfStep = 0.5 * 10 ** -item.decimals
      if (Number(item.value.toFixed(item.decimals)) !== item.value ||
          Math.abs(item.raw / side.scale - item.value) > halfStep + 1e-9) return false
    }
  }
  return new Set(handles.map(value => value.toUpperCase())).size === handles.length &&
    pitch.value + hole.value < outer.value && pitch.value * Math.sin(Math.PI / holeHandles.length) > hole.value &&
    readings.every(item => Math.abs(item.raw / item.value - scale) <= scale * 1e-7)
})

export const precisionReview = z.object({
  flangeScale: flangeScale.optional(),
  tableEvidence: valveDimensionTable.optional(),
  connectionGeometry: connectionGeometry.optional(),
  rebuild: flangeRebuild.optional(),
  inspectionItems: z.array(precisionItem).max(200).optional(),
  inspectionNumbers: z.record(sourceCircle, z.int().min(1).max(999999)).optional(),
  inspectionPositions: z.record(sourceCircle, inspectionPosition).optional(),
  inspectionViewports: z.record(sourcePath, viewportHandle).optional(),
  inspectionEvidence: inspectionEvidence.optional(),
  viewMatches: viewMatches.optional(),
  viewDecisions: z.array(viewDecision).max(800).optional(),
  titleEvidence: titleEvidence.optional(),
  jobId: id, name: id, units: id, revision: z.int().positive(),
  rows: z.array(precisionRow).max(200), decisions: z.array(precisionDecision).max(200),
}).refine(review => review.flangeScale
  ? !review.rows.length && !review.viewMatches?.length && !review.rebuild && !review.inspectionItems?.length &&
    !review.connectionGeometry
  : review.rows.length > 0 || !!review.viewMatches?.length || !!review.rebuild ||
    !!review.connectionGeometry || (!!review.titleEvidence?.pdfPageText && !review.inspectionItems?.length && !review.decisions.length))

export type PrecisionReview = z.infer<typeof precisionReview>
export type PrecisionRow = z.infer<typeof precisionRow>
export type PrecisionOption = z.infer<typeof precisionOption>
export type PrecisionDecision = z.infer<typeof precisionDecision>
