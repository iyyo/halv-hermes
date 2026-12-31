import { z } from 'zod'

const id = z.string().min(1).max(2048)
const point = z.tuple([z.number(), z.number()])
const bounds = z.tuple([z.number(), z.number(), z.number(), z.number()])
const handle = z.string().regex(/^[0-9a-f]{1,32}$/iu)
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/u)

const pageAnchor = z.strictObject({
  page: z.int().positive(), modelCenter: point, pdfCenter: point, pointsPerUnit: z.number().positive(),
  confidence: z.number().min(0).max(1), method: z.literal('vector-concentric-circles'),
})
const dimension = z.strictObject({
  name: z.enum(['D', 'D1', 'D2', 'holeDiameter', 'holeCount']), value: z.number().positive(),
  handles: z.array(handle).min(1).max(1994),
})
const segment = z.strictObject({ handle, start: point, end: point })
export const sectionRegionCategory = z.enum(['material', 'void', 'shaft', 'fastener', 'adjacent-part', 'unknown'])
const sectionRegionKindCandidate = z.strictObject({
  kind: sectionRegionCategory, hatchAllowed: z.boolean(), needsConfirmation: z.boolean(),
})
const region = z.strictObject({
  id, handles: z.array(handle).min(3).max(2000), points: z.array(point).min(4).max(257), bounds,
  area: z.number().positive(), kind: z.enum(['material', 'void', 'unknown']), category: sectionRegionCategory.optional(),
  kindCandidates: z.array(sectionRegionKindCandidate).max(5).optional(), hatchAllowed: z.boolean().optional(),
  needsConfirmation: z.boolean(),
})
const pdfSegment = z.strictObject({ start: point, end: point, length: z.number().positive(),
  directionDegrees: z.number().min(0).lt(180) })
const pdfContour = z.strictObject({ points: z.array(point).min(4).max(257), bounds,
  area: z.number().positive(), closed: z.literal(true) })
const affineTransform = z.tuple([
  z.number(), z.number(), z.number(), z.number(), z.number(), z.number(),
]).refine(([a, b, c, d]) => Math.abs(a * d - b * c) > 1e-9, '坐标变换不可逆。')
const pdfView = z.strictObject({ id, role: z.enum(['drawing-body', 'connection-end', 'section', 'front-view']),
  bounds, segmentIndices: z.array(z.int().nonnegative()).max(5000),
  contourIndices: z.array(z.int().nonnegative()).max(64), coordinateTransform: affineTransform.optional(),
  confidence: z.number().min(0).max(1), needsConfirmation: z.boolean(),
  reason: id, status: z.enum(['located', 'unresolved']).optional(), evidenceFingerprint: fingerprint })
const pdfBinding = z.strictObject({ handle, candidateIndices: z.array(z.int().nonnegative()).max(5),
  status: z.enum(['matched', 'ambiguous', 'unmatched']), confidence: z.number().min(0).max(1),
  needsConfirmation: z.boolean(), evidenceFingerprint: fingerprint })
const pdfRegionCandidate = z.strictObject({ index: z.int().nonnegative(), score: z.number().min(0), bounds,
  area: z.number().positive(), areaError: z.number().min(0) })
const pdfRegionBinding = z.strictObject({ regionId: id, candidateIndices: z.array(z.int().nonnegative()).max(5),
  status: z.enum(['matched', 'ambiguous', 'unmatched']), confidence: z.number().min(0).max(1),
  needsConfirmation: z.boolean(), evidenceFingerprint: fingerprint, category: sectionRegionCategory.optional(),
  expectedBounds: bounds.optional(), expectedArea: z.number().positive().optional(),
  candidates: z.array(pdfRegionCandidate).max(5).optional() })
const pdfEvidence = z.strictObject({ page: z.int().positive(), method: z.literal('vector-section-binding'),
  segmentCount: z.int().nonnegative(), contourCount: z.int().nonnegative(), segments: z.array(pdfSegment).max(5000),
  closedContours: z.array(pdfContour).max(64), bindings: z.array(pdfBinding).max(2000),
  regionBindings: z.array(pdfRegionBinding).max(64).optional(), viewPartitions: z.array(pdfView).max(8).optional() })

export const sectionBindingDecision = z.strictObject({ handle, evidenceFingerprint: fingerprint,
  status: z.enum(['accepted', 'rejected']), candidateIndex: z.int().nonnegative().optional() })
export const sectionRegionDecision = z.strictObject({ regionId: id, evidenceFingerprint: fingerprint,
  status: z.enum(['accepted', 'rejected']), category: sectionRegionCategory.optional(),
  candidateIndex: z.int().nonnegative().optional() })
const projectionLink = z.strictObject({ id,
  relation: z.enum(['outline', 'bore', 'hole-axis', 'centerline', 'section-profile']),
  sourceHandles: z.array(handle).min(1).max(1994), targetHandles: z.array(handle).min(1).max(2000),
  targetRegionIds: z.array(id).max(64).optional(), confidence: z.number().min(0).max(1), needsConfirmation: z.boolean(),
})
const projectionCandidate = z.strictObject({ id: id.optional(), sourceView: id, targetView: id,
  relation: z.literal('orthographic'), axis: z.enum(['x', 'y']), evidence: z.strictObject({
    sourceHandles: z.array(handle).min(1).max(1994), targetHandles: z.array(handle).max(2000),
    links: z.array(projectionLink).max(64).optional(),
  }), needsConfirmation: z.boolean(), reason: id, evidenceFingerprint: fingerprint.optional(),
})
export const projectionDecision = z.strictObject({ id, evidenceFingerprint: fingerprint,
  status: z.enum(['accepted', 'rejected']) })

export const connectionGeometry = z.strictObject({
  version: z.literal(1), units: z.literal('mm'), sourceLayer: id, confidence: z.number().min(0).max(1),
  pageAnchor: pageAnchor.optional(), pdfSectionEvidence: pdfEvidence.optional(),
  connectionEnd: z.strictObject({
    id, view: z.literal('end'), center: point, bounds,
    outer: z.strictObject({ handle, diameter: z.number().positive() }),
    bore: z.strictObject({ handle, diameter: z.number().positive() }),
    pitch: z.strictObject({ handle: handle.nullable(), diameter: z.number().positive(),
      source: z.enum(['geometry', 'hole-centres']) }),
    holeDiameter: z.number().positive(), holeCount: z.int().positive(),
    holes: z.array(z.strictObject({ handle, center: point, radius: z.number().positive(),
      angleDegrees: z.number().min(0).lt(360) })).min(3).max(1994),
    entityHandles: z.array(handle).min(3).max(1994),
  }),
  sectionView: z.strictObject({ id, view: z.literal('section'), layer: id,
    handles: z.array(handle).max(2000), segments: z.array(segment).max(2000).optional(),
    regions: z.array(region).max(64).optional(), bounds: bounds.nullable(),
  }),
  projectionCandidates: z.array(projectionCandidate).max(8),
  dimensions: z.array(dimension).min(4).max(8),
  tableChecks: z.array(z.strictObject({ name: z.enum(['D', 'D1', 'D2', 'holeDiameter', 'holeCount']),
    geometryValue: z.number().positive(), tableValue: z.number().positive(), absoluteError: z.number().min(0),
    status: z.enum(['一致', '差异']), handles: z.array(handle).min(1).max(1994) })).max(8),
})

export type ProjectionCandidate = z.infer<typeof projectionCandidate>
export type SectionRegionCategory = z.infer<typeof sectionRegionCategory>
export function projectionCandidateId(candidate: ProjectionCandidate) {
  return candidate.id ?? JSON.stringify([candidate.sourceView, candidate.targetView, candidate.axis,
    candidate.evidence.sourceHandles, candidate.evidence.targetHandles])
}
