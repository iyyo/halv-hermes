/** Renderer readers for the session-scoped drawing review IPC. */
import { z } from 'zod'
import { cadRestoreRecognitionSchema } from '../cad-restore-recognition.ts'
import { cadRestorePartReviewState } from '../cad-restore-parts.ts'

const id = z.string().min(1)
const precisionHash = z.string().regex(/^[a-f0-9]{64}$/u)
const state = z.enum(['awaiting_review', 'reviewed', 'generating', 'completed', 'reconciling', 'failed'])
const reviewState = z.enum(['needs_review', 'accepted', 'ignored'])

const summarySchema = z.object({
  jobId: id, revision: z.int().positive(), state, name: z.string(),
  entityCount: z.int().nonnegative(), dimensionCount: z.int().nonnegative(),
})

const draftSchema = z.object({
  jobId: id, revision: z.int().positive(), state,
  recognition: cadRestoreRecognitionSchema,
  notToScalePageIds: z.array(id).optional(),
  dimensionReviews: z.record(id, reviewState),
  entityReviews: z.record(id, reviewState),
  partReviews: z.record(id, cadRestorePartReviewState).default({}),
  calibrationMode: z.enum(['unknown', 'model_calibrated', 'sheet_scale_only', 'estimated']),
  error: z.string().max(4096).optional(),
})

/** Persisted review state returned by the desktop process. */
export type RestoreDraft = z.infer<typeof draftSchema>
/** Lightweight item in the current session's review history. */
export type RestoreDraftSummary = z.infer<typeof summarySchema>
const connectionRestoreReceiptSchema = z.object({
  jobId: id, revision: z.literal(1), state: z.literal('awaiting_review'), lastSeq: z.literal(1), duplicate: z.boolean(),
  sourceJobId: precisionHash, sourceRevision: z.int().positive(),
})
/** Editable dimension values stay textual until submit validation. */
export interface RestoreDimensionEdit {
  id: string
  value: string
  unit: RestoreDraft['recognition']['units']
  accepted: boolean
}
/** Narrow preload surface consumed by review components. */
export interface RestoreReviewApi {
  cadDrawing(request: unknown): Promise<unknown>
  cadDrawingSubscribe?(listener: (event: { sessionId: string; type: string; jobId?: string; opened?: boolean }) => void): () => void
}

/** Read a list response and reject ambiguous duplicate task identities. */
export function readRestoreDrafts(value: unknown): RestoreDraftSummary[] {
  const drafts = z.array(summarySchema).parse(value)
  if (new Set(drafts.map(draft => draft.jobId)).size !== drafts.length) throw new Error('invalid_restore_draft_list')
  return drafts
}

/** Read a draft response and bind it to the requested task. */
export function readRestoreDraft(value: unknown, jobId: string): RestoreDraft {
  const draft = draftSchema.parse(value)
  if (draft.jobId !== jobId) throw new Error('invalid_restore_draft_identity')
  return draft
}

/** Validate generation acknowledgement before disabling further writes. */
export function readRestoreGeneration(value: unknown, jobId: string) {
  const result = z.object({ jobId: id, state: z.enum(['generating', 'completed', 'reconciling']) }).parse(value)
  if (result.jobId !== jobId) throw new Error('invalid_restore_draft_identity')
  return result
}

/** Validate the source drawing identity before showing a connection draft as created. */
export function readConnectionRestoreReceipt(value: unknown, jobId: string, revision: number) {
  const result = connectionRestoreReceiptSchema.parse(value)
  if (result.sourceJobId !== jobId || result.sourceRevision !== revision) throw new Error('invalid_connection_restore_identity')
  return result
}

/** Resolve the preload lazily so loading this module needs no desktop global. */
export function restoreReviewApi(): RestoreReviewApi | undefined {
  return (window as Window & { dshDesktop?: RestoreReviewApi }).dshDesktop
}

/** Check user-entered positive dimensions before IPC. */
export function validRestoreDimensions(dimensions: readonly RestoreDimensionEdit[]): boolean {
  return dimensions.every(item => item.value.trim() !== '' && Number.isFinite(Number(item.value)) && Number(item.value) > 0 &&
    (!item.accepted || item.unit !== 'unknown'))
}
