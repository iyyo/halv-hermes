import { z } from 'zod'
import { frameCells } from './cad-frame-cells.ts'
import { cadRestorePartReviewState } from './cad-restore-parts.ts'

const id = z.string().min(1).max(128).regex(/^[^\u0000-\u001f]+$/u)
const finite = z.number()
const positive = finite.positive()
const unit = z.enum(['mm', 'cm', 'in', 'unknown'])
const point = z.tuple([finite, finite])
const bounds = z.tuple([finite, finite, finite, finite])
const sourceRegion = z.strictObject({ pageId: id, bounds })

const sourceFile = z.strictObject({
  attachmentId: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  name: z.string().min(1).max(255).regex(/^[^\\/\u0000-\u001f]+$/u),
  bytes: z.int().positive(),
  format: z.enum(['pdf', 'png', 'jpeg', 'webp', 'gif', 'tiff']),
})

const page = z.strictObject({
  id,
  sourceAttachmentId: sourceFile.shape.attachmentId,
  pageNumber: z.int().positive(),
  kind: z.enum(['vector-pdf', 'raster-pdf', 'image', 'photo']),
  coordinateSpace: z.enum(['pdf-points', 'image-pixels']),
  width: positive,
  height: positive,
  modelAnchor: z.strictObject({
    sourceCenter: point, modelCenter: point, rotation: z.literal([0, 90, 180, 270]).optional(),
  }).optional(),
})

const entityGeometry = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('line'), start: point, end: point }),
  z.strictObject({ type: z.literal('polyline'), points: z.array(point).min(2), closed: z.boolean() }),
  z.strictObject({ type: z.literal('hatch'), points: z.array(point).min(3).max(128) }),
  z.strictObject({ type: z.literal('spline'), points: z.array(point).min(3).max(2000) }),
  z.strictObject({ type: z.literal('circle'), center: point, radius: positive }),
  z.strictObject({ type: z.literal('arc'), center: point, radius: positive, startAngle: finite, endAngle: finite }),
  z.strictObject({ type: z.literal('text'), insert: point, value: z.string().min(1), height: positive, rotation: finite }),
  z.strictObject({ type: z.literal('feature_control_frame'), insert: point, height: positive, cells: frameCells(positive, true) }),
])

export const cadRestoreFeatureAssociationSchema = z.strictObject({
  view: z.enum(['front', 'end', 'top', 'side', 'section', 'detail', 'assembly', 'unknown']).optional(),
  featureGroup: id.optional(),
  category: z.enum(['material', 'void', 'shaft', 'fastener', 'adjacent-part', 'unknown']).optional(),
  annotationTarget: id.optional(),
  projectionSource: id.optional(),
  evidenceType: z.enum(['geometry', 'printed-dimension', 'leader', 'projection', 'table', 'user-confirmed']).optional(),
  ambiguity: z.string().max(240).optional(),
  candidateIndex: z.int().nonnegative().optional(),
  needsConfirmation: z.boolean().optional(),
})

const entity = z.strictObject({
  id,
  pageId: id,
  geometry: entityGeometry,
  layer: z.string().regex(/^[\p{L}\p{N}_ -]{1,64}$/u).optional(),
  sourceRegion,
  confidence: finite.min(0).max(1),
  featureAssociation: cadRestoreFeatureAssociationSchema.optional(),
})

const dimension = z.strictObject({
  id,
  pageId: id,
  kind: z.enum(['linear', 'diameter', 'radius']),
  value: positive,
  unit,
  source: z.enum(['printed-dimension', 'user-baseline']),
  sourceRegion,
  confidence: finite.min(0).max(1),
  measurement: z.strictObject({ start: point, end: point, angle: finite.optional() }).optional(),
  featureAssociation: cadRestoreFeatureAssociationSchema.optional(),
})

const associationChange = z.strictObject({
  type: z.literal('set-feature-association'),
  itemType: z.enum(['entity', 'dimension']),
  itemId: id,
  association: cadRestoreFeatureAssociationSchema.nullable(),
})

export const cadRestoreRecognitionSchema = z.strictObject({
  schemaVersion: z.literal(1),
  sourceFiles: z.array(sourceFile).min(1),
  pages: z.array(page).min(1),
  units: unit,
  entities: z.array(entity),
  dimensions: z.array(dimension),
})

const confirmation = z.discriminatedUnion('kind', [z.strictObject({
  kind: z.literal('user-message'),
  sessionId: id,
  userMessageId: id,
  userEventSeq: z.int().positive(),
  confirmedAt: z.int().nonnegative(),
}), z.strictObject({ kind: z.literal('desktop-review'), sessionId: id, actionId: z.uuid(), confirmedAt: z.int().nonnegative() })])

const reviewChange = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('set-units'), units: unit }),
  z.strictObject({ type: z.literal('set-entity-review'), entityId: id, state: z.enum(['needs_review', 'accepted', 'ignored']) }),
  z.strictObject({ type: z.literal('confirm-dimension'), dimensionId: id, value: positive, unit }),
  z.strictObject({ type: z.literal('ignore-dimension'), dimensionId: id }),
  z.strictObject({ type: z.literal('add-user-baseline'), dimension }),
  z.strictObject({ type: z.literal('set-part-review'), partId: id, state: cadRestorePartReviewState }),
  associationChange,
])

const pageTransform = z.strictObject({
  pageId: id,
  method: z.enum(['uniform', 'affine', 'projective']),
  matrix: z.tuple([finite, finite, finite, finite, finite, finite, finite, finite, finite]),
})

const residual = z.strictObject({
  dimensionId: id,
  expected: positive,
  actual: positive,
  absoluteError: finite.min(0),
})

const calibration = z.strictObject({
  mode: z.enum(['model_calibrated', 'sheet_scale_only', 'estimated']),
  units: unit,
  evidenceDimensionIds: z.array(id),
  transforms: z.array(pageTransform),
  residuals: z.array(residual),
})

const eventData = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('recognition_ready'), requestId: id, sourceEventSeq: z.int().positive(), recognition: cadRestoreRecognitionSchema }),
  z.strictObject({ type: z.literal('review_updated'), revision: z.int().positive(), changes: z.array(reviewChange).min(1),
    notToScalePageIds: z.array(id).optional(), confirmation }),
  z.strictObject({ type: z.literal('review_submitted'), revision: z.int().positive(), calibration, confirmation }),
])

export const cadRestoreReviewEventSchema = z.strictObject({
  sessionId: id,
  jobId: id,
  seq: z.int().positive(),
  time: z.int().nonnegative(),
  data: eventData,
})

export const cadRestoreReviewJournalSchema = z.strictObject({ version: z.literal(1), events: z.array(cadRestoreReviewEventSchema) })

export type CadRestoreUnit = z.infer<typeof unit>
export type CadRestoreRecognition = z.infer<typeof cadRestoreRecognitionSchema>
export type CadRestoreFeatureAssociation = z.infer<typeof cadRestoreFeatureAssociationSchema>
export type CadRestoreReviewChange = z.infer<typeof reviewChange>
export type CadRestoreCalibration = z.infer<typeof calibration>
export type CadRestoreReviewEventData = z.infer<typeof eventData>
export type CadRestoreReviewEvent = z.infer<typeof cadRestoreReviewEventSchema>
export type CadRestoreUserConfirmation = z.infer<typeof confirmation>

export interface CadRestoreRecognitionLimits {
  readonly maxJournalBytes: number
  readonly maxEvents: number
  readonly maxSourceFileBytes: number
  readonly maxSourceFiles: number
  readonly maxPages: number
  readonly maxEntities: number
  readonly maxDimensions: number
  readonly maxReviewChangesPerEvent: number
  readonly maxCoordinateMagnitude: number
  readonly maxTextLength: number
}

function validateLimits(limits: CadRestoreRecognitionLimits): void {
  const counts = [limits.maxJournalBytes, limits.maxEvents, limits.maxSourceFileBytes, limits.maxSourceFiles,
    limits.maxPages, limits.maxEntities, limits.maxDimensions, limits.maxReviewChangesPerEvent, limits.maxTextLength]
  if (counts.some(value => !Number.isSafeInteger(value) || value < 1) ||
      !Number.isFinite(limits.maxCoordinateMagnitude) || limits.maxCoordinateMagnitude <= 0) {
    throw new Error('invalid_cad_restore_limits')
  }
}

function withinBounds(region: CadRestoreRecognition['entities'][number]['sourceRegion'], pageValue: CadRestoreRecognition['pages'][number]): boolean {
  const [left, top, right, bottom] = region.bounds
  return left >= 0 && top >= 0 && right > left && bottom > top && right <= pageValue.width && bottom <= pageValue.height
}

function geometryPoints(geometry: CadRestoreRecognition['entities'][number]['geometry']): readonly (readonly [number, number])[] {
  switch (geometry.type) {
    case 'line': return [geometry.start, geometry.end]
    case 'polyline':
    case 'hatch':
    case 'spline': return geometry.points
    case 'circle':
    case 'arc': return [geometry.center]
    case 'text':
    case 'feature_control_frame': return [geometry.insert]
  }
}

/** Parse recognition output at the durable boundary and enforce deployment-owned bounds. */
export function parseCadRestoreRecognition(input: unknown, limits: CadRestoreRecognitionLimits): CadRestoreRecognition {
  validateLimits(limits)
  const recognition = cadRestoreRecognitionSchema.parse(input)
  if (recognition.sourceFiles.length > limits.maxSourceFiles || recognition.pages.length > limits.maxPages ||
      recognition.entities.length > limits.maxEntities || recognition.dimensions.length > limits.maxDimensions) {
    throw new Error('cad_restore_recognition_limit_exceeded')
  }

  const files = new Map<string, CadRestoreRecognition['sourceFiles'][number]>()
  for (const file of recognition.sourceFiles) {
    if (file.bytes > limits.maxSourceFileBytes || file.attachmentId !== `sha256:${file.sha256}` || files.has(file.attachmentId)) {
      throw new Error('invalid_cad_restore_source_file')
    }
    files.set(file.attachmentId, file)
  }

  const pages = new Map<string, CadRestoreRecognition['pages'][number]>()
  const sourcePages = new Set<string>()
  for (const pageValue of recognition.pages) {
    const source = files.get(pageValue.sourceAttachmentId)
    const sourcePage = `${pageValue.sourceAttachmentId}:${pageValue.pageNumber}`
    if (!source || pages.has(pageValue.id) || sourcePages.has(sourcePage) ||
        (source.format !== 'pdf' && pageValue.pageNumber !== 1) || pageValue.width > limits.maxCoordinateMagnitude ||
        pageValue.height > limits.maxCoordinateMagnitude) throw new Error('invalid_cad_restore_page')
    sourcePages.add(sourcePage)
    pages.set(pageValue.id, pageValue)
  }

  const ids = new Set<string>()
  const checkRegion = (region: CadRestoreRecognition['entities'][number]['sourceRegion'], pageId: string) => {
    const pageValue = pages.get(pageId)
    if (!pageValue || region.pageId !== pageId || !withinBounds(region, pageValue) ||
        region.bounds.some(value => Math.abs(value) > limits.maxCoordinateMagnitude)) {
      throw new Error('invalid_cad_restore_source_region')
    }
    return pageValue
  }
  for (const item of recognition.entities) {
    if (ids.has(item.id) || item.geometry.type === 'text' && item.geometry.value.length > limits.maxTextLength) {
      throw new Error('invalid_cad_restore_entity')
    }
    ids.add(item.id)
    checkRegion(item.sourceRegion, item.pageId)
    const maximum = limits.maxCoordinateMagnitude
    if (geometryPoints(item.geometry).some(([x, y]) => Math.abs(x) > maximum || Math.abs(y) > maximum)) {
      throw new Error('invalid_cad_restore_geometry')
    }
    if ((item.geometry.type === 'circle' || item.geometry.type === 'arc') && item.geometry.radius > limits.maxCoordinateMagnitude ||
        (item.geometry.type === 'polyline' || item.geometry.type === 'hatch') && item.geometry.points.length > 2000 ||
        item.geometry.type === 'text' && item.geometry.height > limits.maxCoordinateMagnitude) throw new Error('invalid_cad_restore_geometry')
  }
  for (const item of recognition.dimensions) {
    if (ids.has(item.id) || item.value > limits.maxCoordinateMagnitude) throw new Error('invalid_cad_restore_dimension')
    ids.add(item.id)
    const sourcePage = checkRegion(item.sourceRegion, item.pageId)
    if (item.measurement) {
      for (const [x, y] of [item.measurement.start, item.measurement.end]) {
        if (x < 0 || y < 0 || x > sourcePage.width || y > sourcePage.height) throw new Error('尺寸测量点超出原图范围。')
      }
    }
  }
  return recognition
}
