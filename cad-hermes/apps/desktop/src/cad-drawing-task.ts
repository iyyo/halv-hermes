/** In-memory orchestration for a single CAD connection and drawing task. */
import { createHash, randomUUID } from 'node:crypto'
import { applyDrawingEvent, drawingIsTerminal, type DrawingEvent, type DrawingEventData, type DrawingSave, type DrawingSaveResult, type DrawingSnapshot } from './cad-drawing-events.ts'
import { flangeBatches, type FlangeBatch, type FlangeRecipe } from './cad-flange.ts'

export interface CadReadiness {
  /** Revalidate the current CAD connection. Return its identity or undefined. */
  current(): string | undefined
}

type BatchKey = Readonly<{ jobId: string; documentId: string; batchId: FlangeBatch['id']; sequence: number; payloadHash: string }>

export type DrawingBatch = BatchKey & Readonly<{ operations: FlangeBatch['operations'] }>
export type DrawingReceipt = BatchKey & Readonly<{ checkpointSaved: boolean; entityCount: number }>

/** Keep recipe revision, bound document, and confirmed operations together. */
export class CadDrawingTask {
  readonly #events: DrawingEvent[] = []
  readonly #connection: string
  #snapshot: DrawingSnapshot | undefined
  #plan: readonly FlangeBatch[] | undefined
  #document: string | undefined

  /** Start only after a live connection has passed the CAD readiness probe.
   * @param jobId Task identifier allocated by the caller.
   * @param readiness Live CAD readiness owner.
   * @param recipe Initial proposal or replayed task snapshot.
   * @param maxHoles Maximum hole entities permitted in a batch.
   * @param persist Write an event before making the updated state visible.
   * @param sourceJobId Original task for a drawing revision.
   */
  constructor(readonly jobId: string, private readonly readiness: CadReadiness, recipe: Partial<FlangeRecipe> | DrawingSnapshot, private readonly maxHoles: number,
    private readonly persist?: (event: DrawingEvent) => void, sourceJobId?: string) {
    const connection = readiness.current()
    if (!connection) throw new Error('cad_not_ready')
    this.#connection = connection
    if ('lastSeq' in recipe) {
      this.#snapshot = recipe
      this.#document = recipe.documentId
      if (recipe.confirmed) this.#plan = flangeBatches(recipe.recipe, maxHoles)
    } else this.#append({ type: 'recipe', revision: 1, recipe: { ...recipe }, sourceJobId })
  }

  /** Replace a proposal before confirmation.
   * @param recipe Current proposed dimensions.
   */
  revise(recipe: Partial<FlangeRecipe>): void {
    this.#assertReady()
    if (this.#plan) throw new Error('drawing_already_confirmed')
    this.#append({ type: 'recipe', revision: (this.#snapshot?.revision ?? 0) + 1, recipe: { ...recipe } })
  }

  /** Record the current revision's remote planning progress. */
  planning(event: Extract<DrawingEventData, { type: 'planning' }>): void {
    this.#append(event)
  }

  /** Record a model text fragment while keeping the active task cursor current. */
  textDelta(revision: number, text: string): void {
    this.#append({ type: 'text_delta', revision, text })
  }

  /** Confirm the currently displayed recipe and freeze its validated geometry.
   * @param revision The revision rendered when the operator confirmed.
   */
  confirm(revision: number): void {
    this.#assertReady()
    const snapshot = this.snapshot()
    if (revision !== snapshot.revision) throw new Error('stale_recipe_revision')
    if (this.#plan) return
    const plan = flangeBatches(snapshot.recipe, this.maxHoles)
    this.#append({ type: 'confirmed', revision })
    this.#plan = plan
  }

  /** Request the next operation batch for the task's one draft document.
   * @param documentId Draft identifier returned by CAD.
   * @returns The next batch, or undefined after every checkpoint is saved.
   */
  nextBatch(documentId: string): DrawingBatch | undefined {
    this.#assertReady()
    if (!this.#plan || !documentId || (this.#document && this.#document !== documentId)) throw new Error('invalid_drawing_document')
    const snapshot = this.snapshot()
    if (snapshot.cancellationRequested) throw new Error('drawing_cancelled')
    if (snapshot.pending || snapshot.pendingDraft || snapshot.phase === 'reconciling') {
      this.pause()
      throw new Error('drawing_requires_reconciliation')
    }
    const batch = this.#batch(snapshot.batches.length + 1, documentId)
    if (batch) {
      this.#append({ type: 'batch_dispatched', documentId, sequence: batch.sequence, payloadHash: batch.payloadHash })
      this.#document = documentId
    }
    return batch
  }

  /** Record that the runner stopped waiting for an outstanding CAD receipt. */
  pause(reason?: 'save_timeout'): void {
    const { pending, pendingSave, pendingDraft, phase } = this.snapshot()
    if ((pending || pendingSave || pendingDraft) && (phase !== 'reconciling' || (reason && this.snapshot().reconciliationReason !== reason))) {
      this.#append({ type: 'reconciliation_required', ...(reason ? { reason } : {}) })
    }
  }

  /** Stop dispatch after the current batch outcome is known. */
  cancel(): void {
    const { phase, pending, pendingSave, pendingDraft, cancellationRequested } = this.snapshot()
    if (drawingIsTerminal(phase)) return
    if (pending || pendingSave || pendingDraft) {
      if (!cancellationRequested) this.#append({ type: 'cancellation_requested' })
      return
    }
    this.#append({ type: 'cancelled' })
  }

  /** Journal the selected destination before asking CAD to write it. */
  beginSave(path: string): { request: DrawingSave; connection: string } {
    this.#assertReady()
    const { documentId } = this.snapshot()
    if (!documentId) throw new Error('invalid_cad_document')
    const save = { attemptId: randomUUID(), jobId: this.jobId, documentId, path }
    this.#append({ type: 'save_started', save })
    return { request: save, connection: this.#connection }
  }

  /** Accept a known outcome for the current save attempt on the bound connection. */
  finishSave(attemptId: string, result: DrawingSaveResult): void {
    this.#assertReady()
    if (this.snapshot().pendingSave?.attemptId !== attemptId || (result !== 'saved' && result !== 'failed')) throw new Error('invalid_cad_save')
    this.#append({ type: result === 'saved' ? 'completed' : 'save_failed' })
  }

  /** Record only a matching, saved CAD checkpoint in task order.
   * @param receipt A receipt from the task's bound CAD connection.
   */
  acknowledge(receipt: DrawingReceipt): void {
    this.#assertReady()
    const expected = this.#checkReceipt(receipt)
    const confirmed = this.snapshot().batches.length
    if (receipt.sequence <= confirmed) return
    if (receipt.sequence !== confirmed + 1) throw new Error('cad_receipt_out_of_order')
    if (this.snapshot().pending?.payloadHash !== receipt.payloadHash) throw new Error('invalid_cad_receipt')
    this.#append({ type: 'batch_applied', batch: { id: expected.batchId, operations: expected.operations }, entityCount: receipt.entityCount })
  }

  /** Validate the reopened document's complete ordered checkpoint list before accepting any missing receipt.
   * @param receipts Checkpoints read from the saved draft by the authenticated bridge.
   */
  reconcile(receipts: readonly DrawingReceipt[]): void {
    this.#assertReady()
    const { batches, pending } = this.snapshot()
    if ((pending && this.#batch(pending.sequence)?.payloadHash !== pending.payloadHash) ||
        receipts.length < batches.length || receipts.length > batches.length + Number(!!pending)) {
      throw new Error('cad_checkpoint_mismatch')
    }
    receipts.forEach((receipt, i) => {
      const batch = this.#checkReceipt(receipt)
      const recorded = batches[i]
      if (receipt.sequence !== i + 1 || (recorded && JSON.stringify(recorded.batch.operations) !== JSON.stringify(batch.operations)) ||
          (!recorded && pending?.payloadHash !== receipt.payloadHash)) throw new Error('cad_checkpoint_mismatch')
    })
    const recovered = receipts[batches.length]
    if (recovered) this.acknowledge(recovered)
    else if (pending) this.#append({ type: 'dispatch_cleared' })
  }

  #checkReceipt(receipt: DrawingReceipt): DrawingBatch {
    const expected = this.#batch(receipt.sequence)
    if (!expected || receipt.jobId !== expected.jobId || receipt.documentId !== expected.documentId ||
        receipt.batchId !== expected.batchId || receipt.payloadHash !== expected.payloadHash ||
        receipt.entityCount !== expected.operations.length || receipt.checkpointSaved !== true) throw new Error('invalid_cad_receipt')
    return expected
  }

  /** @returns The current card state and its replay cursor. */
  snapshot(): DrawingSnapshot {
    if (!this.#snapshot) throw new Error('missing_drawing_recipe')
    return this.#snapshot
  }

  /** Read events missed by a reconnecting card.
   * @param afterSeq Last contiguous sequence read by the client.
   * @returns Events with a greater sequence in delivery order.
   */
  eventsAfter(afterSeq: number): readonly DrawingEvent[] {
    return this.#events.filter(event => event.seq > afterSeq)
  }

  /** @returns Whether the task still owns the verified CAD connection. */
  isReady(): boolean {
    return !drawingIsTerminal(this.snapshot().phase) && this.readiness.current() === this.#connection
  }

  #assertReady(): void {
    if (this.#snapshot?.phase === 'cancelled') throw new Error('drawing_cancelled')
    if (this.#snapshot?.phase === 'completed') throw new Error('drawing_completed')
    if (this.readiness.current() !== this.#connection) throw new Error('cad_not_ready')
  }

  #batch(sequence: number, documentId = this.#document): DrawingBatch | undefined {
    const batch = this.#plan?.[sequence - 1]
    if (!batch || !documentId) return undefined
    return {
      jobId: this.jobId, documentId, batchId: batch.id, sequence, operations: batch.operations,
      payloadHash: createHash('sha256').update(JSON.stringify(batch.operations)).digest('hex'),
    }
  }

  #append(data: DrawingEventData): void {
    const event = { jobId: this.jobId, seq: (this.#snapshot?.lastSeq ?? 0) + 1, time: Date.now(), data }
    const snapshot = applyDrawingEvent(this.#snapshot, event)
    this.persist?.(event)
    this.#snapshot = snapshot
    this.#events.push(event)
  }
}
