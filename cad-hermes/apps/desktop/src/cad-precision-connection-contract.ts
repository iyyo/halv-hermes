import { z } from 'zod'

const id = z.string().min(1).max(2048)
const point = z.tuple([z.number(), z.number()])
const bounds = z.tuple([z.number(), z.number(), z.number(), z.number()])
const handle = z.string().regex(/^[0-9a-f]{1,32}$/iu)
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/u)
const ratio = z.number().min(0).max(1)
const boundsRatio = z.tuple([ratio, ratio, ratio, ratio]).refine(([x, y, right, bottom]) => x < right && y < bottom)

const pageAnchor = z.strictObject({
  page: z.int().positive(), modelCenter: point, pdfCenter: point, pointsPerUnit: z.number().positive(),
  confidence: z.number().min(0).max(1), method: z.enum(['vector-concentric-circles', 'vector-hole-pattern']),
  boundsRatio: boundsRatio.optional(),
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
const page = z.int().min(1).max(50)
const partCandidate = { page, status: z.literal('candidate'), needsConfirmation: z.literal(true), evidenceFingerprint: fingerprint }
const originRatio = z.tuple([ratio, ratio])
const partToken = z.strictObject({ page, text: z.string().min(1).max(256), x: z.number(), y: z.number(), originRatio })
const serial = z.string().regex(/^[1-9]\d{0,3}$/u)
const partRow = z.strictObject({
  ...partCandidate, serial, name: z.string().min(1).max(8192), material: z.string().max(8192).nullable(),
  partCode: z.string().trim().min(1).max(256).optional(),
  drawingNumber: z.string().trim().min(1).max(256).optional(),
  quantity: z.int().positive().nullable(), tokens: z.array(partToken).min(1).max(32),
})
const partShelf = z.strictObject({
  ...partCandidate, serial, token: partToken, textEnd: point, bend: point,
  pathOriginRatios: z.array(originRatio).min(3).max(128).optional(),
})
function endsAt(path: z.infer<typeof partShelf>['pathOriginRatios'], target?: z.infer<typeof originRatio>) {
  const last = path?.at(-1)
  return !path || Boolean(last && target && last[0] === target[0] && last[1] === target[1])
}
const partLeader = partShelf.extend({ arrowEnd: point, arrowOriginRatio: originRatio })
const sharedPartLeader = partShelf.extend({
  sharedWithSerial: serial, leaderFingerprint: fingerprint, joinPoint: point,
})

/** Printed assembly references stay separate from inspected dimensions and hole numbering. */
export const partEvidence = z.strictObject({
  ...partCandidate, partRows: z.array(partRow).min(1).max(200), leaderCandidates: z.array(partLeader).max(2000),
  sharedLeaderCandidates: z.array(sharedPartLeader).max(200).optional(),
  closedContours: z.array(pdfContour).max(64),
}).refine((evidence) => {
  const numbers = new Set(evidence.partRows.map(row => row.serial))
  const validShelf = (item: z.infer<typeof partShelf>) => item.page === evidence.page && item.token.page === item.page &&
    item.token.text === item.serial && numbers.has(item.serial)
  if (!evidence.partRows.every(row => row.page === evidence.page && row.tokens.every(token => token.page === row.page) &&
    row.tokens.some(token => token.text === row.serial) &&
    [row.partCode, row.drawingNumber].every(value => !value || row.tokens.some(token => token.text === value)))) return false
  if (!evidence.leaderCandidates.every(item => validShelf(item) && endsAt(item.pathOriginRatios, item.arrowOriginRatio))) return false
  const shared = evidence.sharedLeaderCandidates
  if (!shared?.length) return true
  if (numbers.size !== evidence.partRows.length) return false
  const occupied = new Set(evidence.leaderCandidates.map(item => item.serial))
  const fingerprints = new Set(evidence.leaderCandidates.map(item => item.evidenceFingerprint))
  const joined = new Set<string>()
  for (const branch of shared) {
    if (!validShelf(branch) || occupied.has(branch.serial) || fingerprints.has(branch.evidenceFingerprint) ||
      joined.has(branch.leaderFingerprint)) return false
    // The printed number, fingerprint and physical join must each identify the same single arrow.
    const atJoin = ([x, y]: z.infer<typeof point>) => x === branch.joinPoint[0] && y === branch.joinPoint[1]
    const matches = evidence.leaderCandidates.filter(item => item.serial === branch.sharedWithSerial ||
      item.evidenceFingerprint === branch.leaderFingerprint || atJoin(item.bend))
    const owner = matches[0]
    if (matches.length !== 1 || !owner || owner.serial !== branch.sharedWithSerial ||
      owner.evidenceFingerprint !== branch.leaderFingerprint || !atJoin(owner.bend) ||
      !endsAt(branch.pathOriginRatios, owner.pathOriginRatios?.[1])) return false
    occupied.add(branch.serial)
    fingerprints.add(branch.evidenceFingerprint)
    joined.add(branch.leaderFingerprint)
  }
  return true
})
const affineTransform = z.tuple([
  z.number(), z.number(), z.number(), z.number(), z.number(), z.number(),
]).refine(([a, b, c, d]) => Math.abs(a * d - b * c) > 1e-9, '坐标变换不可逆。')
const pdfView = z.strictObject({ id, role: z.enum(['drawing-body', 'connection-end', 'section', 'front-view']),
  bounds, segmentIndices: z.array(z.int().nonnegative()).max(5000),
  contourIndices: z.array(z.int().nonnegative()).max(64), coordinateTransform: affineTransform.optional(),
  confidence: z.number().min(0).max(1), needsConfirmation: z.boolean(),
  reason: id, status: z.enum(['located', 'unresolved']).optional(), evidenceFingerprint: fingerprint })
const pdfBinding = z.strictObject({ handle, candidateIndices: z.array(z.int().nonnegative()).max(5), previewBounds: boundsRatio.optional(),
  status: z.enum(['matched', 'ambiguous', 'unmatched']), confidence: z.number().min(0).max(1),
  needsConfirmation: z.boolean(), evidenceFingerprint: fingerprint })
const pdfRegionCandidate = z.strictObject({ index: z.int().nonnegative(), score: z.number().min(0), bounds,
  area: z.number().positive(), areaError: z.number().min(0) })
const pdfRegionBinding = z.strictObject({
  regionId: id, candidateIndices: z.array(z.int().nonnegative()).max(5), previewBounds: boundsRatio.optional(),
  status: z.enum(['matched', 'ambiguous', 'unmatched']), confidence: z.number().min(0).max(1),
  needsConfirmation: z.boolean(), evidenceFingerprint: fingerprint, category: sectionRegionCategory.optional(),
  expectedBounds: bounds.optional(), expectedArea: z.number().positive().optional(),
  candidates: z.array(pdfRegionCandidate).max(5).optional() })
const pdfEvidence = z.strictObject({ page: z.int().positive(), method: z.literal('vector-section-binding'),
  previewBounds: boundsRatio.optional(),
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
  sectionHint: z.strictObject({ page, boundsRatio, strokeCount: z.int().positive() }).optional(),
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
