/** Desktop-owned drawing records scoped to one managed session. */
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { isDrawingSavePath, parseDrawingJournal } from './cad-drawing-journal.ts'
import { CadDrawingTask, type CadReadiness, type DrawingReceipt } from './cad-drawing-task.ts'
import { applyDrawingEvent, drawingIsTerminal, type DrawingEvent, type DrawingEventData, type DrawingSaveResult, type DrawingSnapshot } from './cad-drawing-events.ts'
import type { FlangeRecipe } from './cad-flange.ts'

/** Own a session's task history and active tasks for a single host process. */
export class CadDrawingSession {
  readonly #events = new Map<string, DrawingEvent[]>()
  readonly #active = new Map<string, CadDrawingTask>()
  readonly #snapshots = new Map<string, DrawingSnapshot>()

  /** Open an existing drawing journal without dispatching any CAD operations.
   * @param file Journal path selected by the host for this session.
   * @param readiness Live authenticated CAD connection owner.
   * @param maxHoles Maximum entities in the hole batch.
   */
  constructor(private readonly file: string, private readonly readiness: CadReadiness, private readonly maxHoles: number,
    private readonly publish?: (event: DrawingEvent) => void) {
    let contents: Uint8Array
    try {
      contents = readFileSync(file)
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return
      throw error
    }
    for (const event of parseDrawingJournal(contents, maxHoles)) this.#remember(event)
  }

  /** Accept a proposal after verifying CAD readiness.
   * @param recipe Complete proposed flange recipe.
   * @param sourceJobId Previous drawing task in this session, when revising a drawing.
   * @returns The task bound to the verified connection.
   */
  start(recipe: Partial<FlangeRecipe>, sourceJobId?: string): CadDrawingTask {
    if (sourceJobId && !this.#snapshots.has(sourceJobId)) throw new Error('unknown_drawing_job')
    const id = randomUUID()
    const task = new CadDrawingTask(id, this.readiness, recipe, this.maxHoles, event => this.#commit(event), sourceJobId)
    this.#active.set(id, task)
    return task
  }

  /** Update a pending proposal in the current session. */
  revise(jobId: string, recipe: Partial<FlangeRecipe>): void {
    const task = this.#resumeUnwritten(jobId)
    if (!task) throw new Error('drawing_requires_reconciliation')
    task.revise(recipe)
  }

  /** Persist planning progress only for the revision that initiated it. */
  planning(jobId: string, revision: number, event: Extract<DrawingEventData, { type: 'planning' }>): boolean {
    const snapshot = this.#snapshots.get(jobId)
    if (!snapshot || snapshot.revision !== revision || snapshot.phase !== 'waiting_confirmation') return false
    const task = this.#active.get(jobId)
    if (task) task.planning(event)
    else this.#commit({ jobId, seq: snapshot.lastSeq + 1, time: Date.now(), data: event })
    return true
  }

  /** Persist a model text fragment before notifying renderer subscribers. */
  textDelta(jobId: string, revision: number, text: string): boolean {
    const snapshot = this.#snapshots.get(jobId)
    if (!snapshot || snapshot.revision !== revision || snapshot.phase !== 'waiting_confirmation') return false
    const task = this.#active.get(jobId)
    if (task) task.textDelta(revision, text)
    else this.#commit({ jobId, seq: snapshot.lastSeq + 1, time: Date.now(), data: { type: 'text_delta', revision, text } })
    return true
  }

  /** Stop a task once no CAD write is outstanding. */
  cancel(jobId: string): void {
    const snapshot = this.#snapshots.get(jobId)
    if (!snapshot) throw new Error('unknown_drawing_job')
    if (drawingIsTerminal(snapshot.phase)) return
    const task = this.#active.get(jobId)
    if (task) task.cancel()
    else if (snapshot.pending || snapshot.pendingSave || snapshot.pendingDraft) {
      if (!snapshot.cancellationRequested) this.#commit({ jobId, seq: snapshot.lastSeq + 1, time: Date.now(), data: { type: 'cancellation_requested' } })
    } else this.#commit({ jobId, seq: snapshot.lastSeq + 1, time: Date.now(), data: { type: 'cancelled' } })
  }

  /** Persist draft dispatch or a stopped native inspection before any further writes. */
  draft(jobId: string, data: Extract<DrawingEventData, { type: 'draft_pending' | 'draft_checked' }>): void {
    const snapshot = this.#snapshots.get(jobId)
    if (!snapshot) throw new Error('unknown_drawing_job')
    this.#commit({ jobId, seq: snapshot.lastSeq + 1, time: Date.now(), data })
    this.#active.delete(jobId)
    if (!drawingIsTerminal(this.#snapshots.get(jobId)!.phase) && this.readiness.current()) this.#active.set(jobId, this.#restore(this.#snapshots.get(jobId)!))
  }

  /** Persist a native runner timeout or explicit pause. */
  pause(jobId: string, reason?: 'save_timeout'): void {
    const snapshot = this.#snapshots.get(jobId)
    if (!snapshot) throw new Error('unknown_drawing_job')
    const task = this.#active.get(jobId)
    if (task) {
      try {
        task.pause(reason)
      } catch (error) {
        this.#active.delete(jobId)
        throw error
      }
    }
    else if ((snapshot.pending || snapshot.pendingSave || snapshot.pendingDraft) && snapshot.phase !== 'reconciling') {
      this.#commit({ jobId, seq: snapshot.lastSeq + 1, time: Date.now(), data: { type: 'reconciliation_required', ...(reason ? { reason } : {}) } })
    }
  }

  /** @returns Drawing task IDs in the current managed session. */
  list(): readonly string[] {
    return [...this.#snapshots.keys()]
  }

  /** Confirm the revision from the current card.
   * @param jobId Drawing task in the current session.
   * @param revision Revision displayed to the operator.
   */
  confirm(jobId: string, revision: number): void {
    const task = this.#resumeUnwritten(jobId)
    if (!task) throw new Error('drawing_requires_reconciliation')
    task.confirm(revision)
  }

  /** Read the next batch from the trusted CAD runner.
   * @param jobId Task owned by the session.
   * @param documentId Draft identifier issued by the native bridge.
   * @returns Next unsaved batch, if any.
   */
  nextBatch(jobId: string, documentId: string) {
    const task = this.#resumeUnwritten(jobId)
    if (!task) throw new Error('drawing_requires_reconciliation')
    return task.nextBatch(documentId)
  }

  /** Commit a receipt delivered by the authenticated CAD connection.
   * @param receipt CAD document and persisted batch checkpoint.
   */
  acknowledge(receipt: DrawingReceipt): void {
    const task = this.#active.get(receipt.jobId)
    if (!task) throw new Error('drawing_requires_reconciliation')
    task.acknowledge(receipt)
  }

  /** Start final save only while the pinned draft is available. */
  beginSave(jobId: string, path: string) {
    if (!isDrawingSavePath(path)) throw new Error('invalid_cad_save_path')
    const task = this.#active.get(jobId)
    if (!task?.isReady()) throw new Error('drawing_requires_reconciliation')
    return task.beginSave(path)
  }

  /** Record a verified result for the current attempt. */
  finishSave(jobId: string, attemptId: string, result: DrawingSaveResult): void {
    const task = this.#active.get(jobId)
    if (!task) throw new Error('drawing_requires_reconciliation')
    task.finishSave(attemptId, result)
  }

  /** @returns The journaled save whose outcome still needs verification. */
  pendingSave(jobId: string) {
    return this.#snapshots.get(jobId)?.pendingSave
  }

  /** Restore a dispatched task after the trusted bridge reopens the pinned draft and reads its saved markers.
   * @param jobId Task owned by this session.
   * @param documentId Identity read from the reopened draft.
   * @param receipts Complete checkpoint list from that saved draft, in sequence order.
   * @param save Verified outcome from the trusted runner for the outstanding attempt.
   */
  reconcile(jobId: string, documentId: string, receipts: readonly DrawingReceipt[],
    save?: { attemptId: string; result: DrawingSaveResult }): void {
    const snapshot = this.#snapshots.get(jobId)
    if (!snapshot?.documentId || documentId !== snapshot.documentId || drawingIsTerminal(snapshot.phase)) throw new Error('cad_draft_mismatch')
    if (save && save.attemptId !== snapshot.pendingSave?.attemptId) throw new Error('invalid_cad_save')
    this.#active.delete(jobId)
    const task = this.#restore(snapshot)
    task.reconcile(receipts)
    if (save) task.finishSave(save.attemptId, save.result)
    else if (snapshot.pendingSave) task.pause()
    this.#active.set(jobId, task)
  }

  /** Display a snapshot and replay suffix from a session-scoped cursor.
   * @param jobId Drawing task in the current session.
   * @param afterSeq Last event applied by the renderer.
   * @returns Drawing view with its recovery phase and event suffix.
   */
  read(jobId: string, afterSeq: number) {
    const snapshot = this.#snapshots.get(jobId)
    if (!snapshot) throw new Error('unknown_drawing_job')
    const active = this.#resumeUnwritten(jobId)?.isReady() === true
    const phase = !active && !drawingIsTerminal(snapshot.phase) && snapshot.phase !== 'failed' &&
      (snapshot.documentId || snapshot.batches.length || snapshot.pendingDraft) ? 'reconciling' : snapshot.phase
    const legacyDraft = phase === 'reconciling' && !snapshot.documentId && snapshot.batches.length > 0
    return { snapshot, phase, legacyDraft, cadReady: active && phase !== 'reconciling', events: (this.#events.get(jobId) ?? []).filter(event => event.seq > afterSeq) }
  }

  #resumeUnwritten(jobId: string): CadDrawingTask | undefined {
    const active = this.#active.get(jobId)
    if (active?.isReady()) return active
    const snapshot = this.#snapshots.get(jobId)
    if (!snapshot || drawingIsTerminal(snapshot.phase) || snapshot.documentId || snapshot.batches.length || snapshot.pendingDraft || !this.readiness.current()) return undefined
    const task = this.#restore(snapshot)
    this.#active.set(jobId, task)
    return task
  }

  #restore(snapshot: DrawingSnapshot): CadDrawingTask {
    return new CadDrawingTask(snapshot.jobId, this.readiness, snapshot, this.maxHoles, event => this.#commit(event))
  }

  #remember(event: DrawingEvent): void {
    const snapshot = applyDrawingEvent(this.#snapshots.get(event.jobId), event)
    const events = this.#events.get(event.jobId) ?? []
    events.push(event)
    this.#events.set(event.jobId, events)
    this.#snapshots.set(event.jobId, snapshot)
  }

  #commit(event: DrawingEvent): void {
    const temp = `${this.file}.${randomUUID()}.tmp`
    mkdirSync(dirname(this.file), { recursive: true })
    try {
      writeFileSync(temp, JSON.stringify({ version: 1, events: [...this.#events.values()].flat().concat(event) }), { flag: 'wx', mode: 0o600, flush: true })
      renameSync(temp, this.file)
    } catch (error) {
      try { unlinkSync(temp) } catch (_cleanupError) { /* Preserve the original storage error. */ }
      throw error
    }
    this.#remember(event)
    try {
      this.publish?.(event)
    } catch (error) {
      console.error('Could not notify renderer of saved drawing event', error)
    }
  }
}
