/** Wire data for a single desktop drawing card. */
import type { FlangeBatch, FlangeRecipe } from './cad-flange.ts'

export type DrawingSave = Readonly<{ attemptId: string; jobId: string; documentId: string; path: string }>
export type DrawingSaveResult = 'saved' | 'failed'

export type DrawingEventData =
  | { readonly type: 'recipe'; readonly revision: number; readonly recipe: Partial<FlangeRecipe>; readonly sourceJobId?: string | undefined }
  | { readonly type: 'text_delta'; readonly revision: number; readonly text: string }
  | { readonly type: 'planning'; readonly stage: 'binding' | 'accepted' | 'planning' | 'failed' | 'ready' | 'missing'; readonly profileVersion?: number | undefined; readonly error?: string | undefined; readonly message?: string | undefined }
  | { readonly type: 'confirmed'; readonly revision: number }
  | { readonly type: 'draft_pending' }
  | { readonly type: 'draft_checked'; readonly documentId?: string | undefined }
  | { readonly type: 'batch_dispatched'; readonly documentId: string; readonly sequence: number; readonly payloadHash: string }
  | { readonly type: 'dispatch_cleared' }
  | { readonly type: 'reconciliation_required'; readonly reason?: 'save_timeout' | undefined }
  | { readonly type: 'cancellation_requested' }
  | { readonly type: 'cancelled' }
  | { readonly type: 'save_started'; readonly save: DrawingSave }
  | { readonly type: 'save_failed' }
  | { readonly type: 'completed' }
  | { readonly type: 'batch_applied'; readonly batch: FlangeBatch; readonly entityCount: number }

export interface DrawingEvent {
  readonly jobId: string
  readonly seq: number
  readonly time: number
  readonly data: DrawingEventData
}

export interface DrawingSnapshot {
  readonly sourceJobId?: string | undefined
  readonly jobId: string
  readonly lastSeq: number
  readonly time: number
  readonly revision: number
  readonly recipe: Partial<FlangeRecipe>
  readonly planning?: Extract<DrawingEventData, { type: 'planning' }>
  readonly message?: string
  readonly confirmed: boolean
  readonly phase: 'waiting_confirmation' | 'drawing' | 'saving' | 'reconciling' | 'cancelled' | 'completed' | 'failed'
  readonly batches: readonly Extract<DrawingEventData, { type: 'batch_applied' }>[]
  readonly documentId?: string
  readonly pendingDraft?: boolean
  readonly cancellationRequested?: boolean
  readonly pending?: Extract<DrawingEventData, { type: 'batch_dispatched' }> | undefined
  readonly pendingSave?: DrawingSave | undefined
  readonly artifactPath?: string
  readonly reconciliationReason?: 'save_timeout' | undefined
}

/** @returns Whether the journal has reached an immutable task outcome. */
export function drawingIsTerminal(phase: DrawingSnapshot['phase']): boolean {
  return phase === 'cancelled' || phase === 'completed'
}

/** Apply one contiguous event after a snapshot or cursor, ignoring duplicates.
 * @param snapshot Last contiguous snapshot, if one is available.
 * @param event The incoming task event.
 * @returns The updated snapshot, or the previous value for a duplicate.
 */
export function applyDrawingEvent(snapshot: DrawingSnapshot | undefined, event: DrawingEvent): DrawingSnapshot {
  if (snapshot && snapshot.jobId !== event.jobId) throw new Error('wrong_drawing_job')
  if (snapshot && event.seq <= snapshot.lastSeq) return snapshot
  if (event.seq !== (snapshot?.lastSeq ?? 0) + 1) throw new Error('drawing_event_gap')
  const { data, jobId, seq, time } = event
  const cursor = { lastSeq: seq, time }
  if (snapshot?.phase === 'cancelled') throw new Error('drawing_cancelled')
  if (snapshot?.phase === 'completed') throw new Error('drawing_completed')
  if (data.type === 'recipe') {
    if (snapshot?.confirmed || data.revision !== (snapshot?.revision ?? 0) + 1) throw new Error('invalid_recipe_event')
    return { jobId, ...cursor, sourceJobId: snapshot?.sourceJobId ?? data.sourceJobId, revision: data.revision, recipe: data.recipe, confirmed: false, phase: 'waiting_confirmation', batches: [] }
  }
  if (!snapshot) throw new Error('missing_drawing_recipe')
  if (data.type === 'draft_pending') {
    if (!snapshot.confirmed || snapshot.phase !== 'drawing' || snapshot.documentId || snapshot.pendingDraft) throw new Error('invalid_draft_state')
    return { ...snapshot, ...cursor, pendingDraft: true }
  }
  if (data.type === 'draft_checked') {
    if (!snapshot.pendingDraft || (snapshot.phase !== 'drawing' && snapshot.phase !== 'reconciling')) throw new Error('invalid_draft_state')
    return { ...snapshot, ...cursor, pendingDraft: false, ...(data.documentId ? { documentId: data.documentId } : {}),
      phase: snapshot.cancellationRequested ? 'cancelled' : 'drawing' }
  }
  if (data.type === 'planning') return { ...snapshot, ...cursor, planning: data }
  if (data.type === 'text_delta') {
    if (snapshot.confirmed || data.revision !== snapshot.revision || snapshot.phase !== 'waiting_confirmation') return { ...snapshot, ...cursor }
    return { ...snapshot, ...cursor, message: (snapshot.message ?? '') + data.text }
  }
  if (data.type === 'cancelled') return { ...snapshot, ...cursor, phase: 'cancelled' }
  if (data.type === 'cancellation_requested') return { ...snapshot, ...cursor, cancellationRequested: true, phase: 'reconciling' }
  if (data.type === 'reconciliation_required') return { ...snapshot, ...cursor, phase: 'reconciling', reconciliationReason: data.reason }
  if (data.type === 'confirmed') {
    if (snapshot.confirmed || data.revision !== snapshot.revision) throw new Error('invalid_confirmation_event')
    return { ...snapshot, ...cursor, confirmed: true, phase: 'drawing' }
  }
  if (!snapshot.confirmed) throw new Error('unconfirmed_drawing_batch')
  if (data.type === 'save_started') {
    if ((snapshot.phase !== 'saving' && snapshot.phase !== 'failed') || snapshot.pendingSave ||
        !snapshot.documentId || data.save.documentId !== snapshot.documentId || data.save.jobId !== jobId) throw new Error('invalid_cad_save')
    return { ...snapshot, ...cursor, pendingSave: data.save, phase: 'saving' }
  }
  if (data.type === 'completed' || data.type === 'save_failed') {
    if (!snapshot.pendingSave) throw new Error('invalid_cad_save')
    return { ...snapshot, ...cursor, pendingSave: undefined, reconciliationReason: undefined,
      ...(data.type === 'completed' ? { artifactPath: snapshot.pendingSave.path } : {}),
      phase: snapshot.cancellationRequested ? 'cancelled' : data.type === 'completed' ? 'completed' : 'failed' }
  }
  if (data.type === 'dispatch_cleared') {
    if (!snapshot.pending) throw new Error('invalid_cad_dispatch')
    return { ...snapshot, ...cursor, pending: undefined, phase: snapshot.cancellationRequested ? 'cancelled' : 'drawing' }
  }
  if (data.type === 'batch_dispatched') {
    if (snapshot.pending || snapshot.pendingDraft || data.sequence !== snapshot.batches.length + 1 ||
        (snapshot.documentId && snapshot.documentId !== data.documentId)) throw new Error('invalid_cad_dispatch')
    return { ...snapshot, ...cursor, documentId: data.documentId, pending: data }
  }
  if (snapshot.batches.some(entry => entry.batch.id === data.batch.id)) return { ...snapshot, ...cursor }
  const phase = data.batch.id === 'dimensions' ? 'saving' : 'drawing'
  return { ...snapshot, ...cursor, pending: undefined, phase: snapshot.cancellationRequested ? 'cancelled' : phase, batches: [...snapshot.batches, data] }
}
