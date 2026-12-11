/** Execute confirmed, journaled drawing batches on one probed CAD connection. */
import type { CadDrawingIpc } from './cad-drawing-ipc.ts'
import type { CadNativeReadiness } from './cad-native-readiness.ts'
import { nativeReceipt } from './cad-native-protocol.ts'

export class CadNativeExecutor {
  readonly #running = new Map<string, AbortController>()
  readonly #documents = new Map<string, { connection: string; documentId: string }>()
  readonly #detach: () => void

  constructor(private readonly drawings: CadDrawingIpc, private readonly native: CadNativeReadiness,
    private readonly timeoutMs = 30_000, private readonly reportFailure: (error: Error) => void = () => {}) {
    this.#detach = drawings.subscribe(event => {
      if (event.type === 'confirmed') this.start(event.sessionId, event.jobId)
      if (event.type === 'cancelled' || event.type === 'cancellation_requested') {
        this.#running.get(event.jobId)?.abort()
        const bound = this.#documents.get(event.jobId)
        if (bound) void this.native.request(bound.connection, 'cancel', { jobId: event.jobId, documentId: bound.documentId },
          AbortSignal.timeout(this.timeoutMs)).catch(() => { this.#pause(event.sessionId, event.jobId) })
      }
      if (event.type === 'completed' || event.type === 'cancelled') this.#documents.delete(event.jobId)
    })
  }

  /** Dispatch after the confirmation event has committed and its task state has been installed. */
  start(sessionId: string, jobId: string): void {
    if (this.#running.has(jobId)) return
    const controller = new AbortController()
    this.#running.set(jobId, controller)
    queueMicrotask(() => { void this.#run(sessionId, jobId, controller) })
  }

  /** Inspect the serialized native writer before retrying an uncertain draft creation. */
  async retryDraft(sessionId: string, jobId: string): Promise<void> {
    if (this.#running.has(jobId)) throw new Error('cad_draft_in_progress')
    const connection = this.native.current()
    const before = this.drawings.snapshot(sessionId, jobId)
    if (!connection || !before.pendingDraft) throw new Error('cad_draft_retry_unavailable')
    const result = await this.native.request(connection, 'inspectDraft', { jobId }, AbortSignal.timeout(this.timeoutMs))
    const current = this.drawings.snapshot(sessionId, jobId)
    if (current.lastSeq !== before.lastSeq || result.jobId !== jobId || result.writerStopped !== true) throw new Error('cad_draft_outcome_unknown')
    if (result.result !== 'absent' && (result.result !== 'found' || typeof result.documentId !== 'string' || !/^[\w-]{1,128}$/.test(result.documentId))) {
      throw new Error('cad_draft_outcome_unknown')
    }
    this.drawings.draft(sessionId, jobId, { type: 'draft_checked', ...(result.result === 'found' ? { documentId: result.documentId as string } : {}) })
    if (!current.cancellationRequested) this.start(sessionId, jobId)
  }

  async #run(sessionId: string, jobId: string, controller: AbortController): Promise<void> {
    try {
      controller.signal.throwIfAborted()
      const snapshot = this.drawings.snapshot(sessionId, jobId)
      if (snapshot.phase !== 'drawing' || snapshot.pending || snapshot.pendingSave || snapshot.pendingDraft || snapshot.cancellationRequested) return
      if (!snapshot.documentId) this.drawings.draft(sessionId, jobId, { type: 'draft_pending' })
      const connection = this.native.current()
      if (!connection) throw new Error('cad_not_ready')
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(this.timeoutMs)])
      const draft = snapshot.documentId ? { jobId, documentId: snapshot.documentId }
        : await this.native.request(connection, 'createDraft', { jobId }, signal)
      if (draft.jobId !== jobId || typeof draft.documentId !== 'string' || !/^[\w-]{1,128}$/.test(draft.documentId)) {
        throw new Error('invalid_drawing_document')
      }
      if (!snapshot.documentId) this.drawings.draft(sessionId, jobId, { type: 'draft_checked', documentId: draft.documentId })
      this.#documents.set(jobId, { connection, documentId: draft.documentId })
      for (;;) {
        controller.signal.throwIfAborted()
        const batch = this.drawings.nextBatch(sessionId, jobId, draft.documentId)
        if (!batch) return
        const batchSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(this.timeoutMs)])
        const result = await this.native.request(connection, 'applyBatch', batch, batchSignal)
        this.drawings.acknowledge(sessionId, nativeReceipt(result, batch))
      }
    } catch (_unknownNativeOutcome) {
      this.#pause(sessionId, jobId)
    } finally {
      this.#running.delete(jobId)
    }
  }

  #pause(sessionId: string, jobId: string): void {
    try { this.drawings.pause(sessionId, jobId) }
    catch (_journalFailure) { this.reportFailure(new Error('cad_pause_persistence_failed')) }
  }

  /** Stop waiting without treating an in-flight native transaction as rolled back. */
  dispose(): void {
    this.#detach()
    for (const controller of this.#running.values()) controller.abort()
    this.#documents.clear()
  }
}
