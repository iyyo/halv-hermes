/** Validate desktop drawing IPC before accessing a session journal. */
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { CadDrawingSession } from './cad-drawing-session.ts'
import type { CadReadiness, DrawingReceipt } from './cad-drawing-task.ts'
import { flangeBatches, missingFlangeDimensions, type FlangeRecipe } from './cad-flange.ts'
import type { DrawingBinding, DrawingPlanner } from './cad-drawing-planner.ts'
import { archiveSavedDrawing, saveDrawing, type CadDrawingSaveRunner } from './cad-drawing-save.ts'
import type { CadNativeReadiness } from './cad-native-readiness.ts'

/** Decode numeric dimensions and orientation across the renderer boundary. */
function recipeFrom(value: unknown): Partial<FlangeRecipe> {
  if (!value || typeof value !== 'object') throw new Error('invalid_cad_recipe')
  const recipe = value as Record<string, unknown>
  const dimensions: Partial<Record<'outerDiameter' | 'boreDiameter' | 'holeCount' | 'holeDiameter' | 'pitchDiameter' | 'startAngleDegrees', number>> = {}
  for (const key of ['outerDiameter', 'boreDiameter', 'holeCount', 'holeDiameter', 'pitchDiameter', 'startAngleDegrees'] as const) {
    const entry = recipe[key]
    if (entry === undefined) continue
    if (typeof entry !== 'number' || !Number.isFinite(entry) || (key !== 'startAngleDegrees' && entry <= 0) ||
        (key === 'holeCount' && !Number.isSafeInteger(entry))) throw new Error('invalid_cad_recipe')
    dimensions[key] = entry
  }
  const { direction, units } = recipe
  if ((units !== undefined && units !== 'mm') || (direction !== undefined && direction !== 'clockwise' && direction !== 'counterclockwise')) {
    throw new Error('invalid_cad_recipe')
  }
  return { ...dimensions, units: 'mm', ...(direction ? { direction } : {}) }
}

/** Main-process drawing commands for managed desktop sessions. */
export class CadDrawingIpc {
  readonly #sessions = new Map<string, CadDrawingSession>()
  readonly #planning = new Map<string, Set<AbortController>>()
  readonly #saving = new Set<string>()
  readonly #writing = new Set<string>()
  readonly #subscribers = new Set<(event: { sessionId: string; jobId: string; seq: number; type: string; text?: string }) => void>()

  constructor(private readonly directory: string, private readonly readiness: CadReadiness,
    private readonly maxHoles: number, private readonly managed: () => boolean, private readonly planner?: DrawingPlanner,
    private readonly saveRunner?: CadDrawingSaveRunner, private readonly native?: CadNativeReadiness) {}

  /** Subscribe the trusted main window to persisted drawing events. */
  subscribe(listener: (event: { sessionId: string; jobId: string; seq: number; type: string; text?: string }) => void): () => void {
    this.#subscribers.add(listener)
    return () => this.#subscribers.delete(listener)
  }

  #emit(sessionId: string, jobId: string, seq: number, type: string, text?: string): void {
    for (const listener of this.#subscribers) listener({ sessionId, jobId, seq, type, ...(text === undefined ? {} : { text }) })
  }

  #trackPlanning(jobId: string, controller: AbortController): void {
    const controllers = this.#planning.get(jobId) ?? new Set<AbortController>()
    controllers.add(controller)
    this.#planning.set(jobId, controllers)
  }

  #finishPlanning(jobId: string, controller: AbortController): void {
    const controllers = this.#planning.get(jobId)
    controllers?.delete(controller)
    if (controllers?.size === 0) this.#planning.delete(jobId)
  }

  #abortPlanning(jobId: string): void {
    for (const controller of this.#planning.get(jobId) ?? []) controller.abort()
  }

  async #plan(session: CadDrawingSession, jobId: string, revision: number,
    recipe: Partial<FlangeRecipe>, controller: AbortController, binding: DrawingBinding) {
    const planner = this.planner
    if (!planner) return
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)])
    const { profileVersion } = binding
    try {
      if (!session.planning(jobId, revision, {
        type: 'planning', stage: 'planning', ...(profileVersion === undefined ? {} : { profileVersion }),
      })) return
      const result = await planner.plan(jobId, recipe, signal, text => {
        if (!signal.aborted) session.textDelta(jobId, revision, text)
      })
      const proposal = recipeFrom(result.proposal)
      signal.throwIfAborted()
      if (!isDeepStrictEqual(proposal, recipe)) throw new Error('cad_model_changed_dimensions')
      const missing = missingFlangeDimensions(proposal)
      if (!missing.length) {
        flangeBatches(proposal, this.maxHoles)
        await binding.review?.(proposal as FlangeRecipe, signal)
        signal.throwIfAborted()
      }
      session.planning(jobId, revision, {
        type: 'planning', stage: missing.length ? 'missing' : 'ready', ...(profileVersion === undefined ? {} : { profileVersion }),
      })
    } catch (error) {
      if (controller.signal.aborted) return
      const code = error instanceof Error && /^(cad_|invalid_|missing_|hole_|overlapping_)[a-z0-9_]+$/.test(error.message)
        ? error.message : 'cad_planning_failed'
      session.planning(jobId, revision, { type: 'planning', stage: 'failed', error: code, ...(profileVersion === undefined ? {} : { profileVersion }) })
    } finally {
      this.#finishPlanning(jobId, controller)
    }
  }

  /** Request a batch from native runner code within the main process.
   * @param sessionId Managed session that accepted the task.
   * @param jobId Task owned by the session.
   * @param documentId Draft identifier issued by the native bridge.
   * @returns The next unsaved batch, if any.
   */
  nextBatch(sessionId: string, jobId: string, documentId: string) {
    return this.#activeSession(sessionId).nextBatch(jobId, documentId)
  }

  /** Accept a checkpoint from native runner code within the main process.
   * @param sessionId Managed session that owns the CAD task.
   * @param receipt Persisted checkpoint received from CAD.
   */
  acknowledge(sessionId: string, receipt: DrawingReceipt): void {
    this.#activeSession(sessionId).acknowledge(receipt)
  }

  /** Notify the journal when the trusted runner times out or pauses. */
  pause(sessionId: string, jobId: string): void {
    this.#activeSession(sessionId).pause(jobId)
  }

  /** Read the pinned snapshot for trusted native checkpoint reconciliation. */
  snapshot(sessionId: string, jobId: string) {
    return this.#activeSession(sessionId).read(jobId, Number.MAX_SAFE_INTEGER).snapshot
  }

  /** Journal the native draft lifecycle outside renderer-controlled commands. */
  draft(sessionId: string, jobId: string, data: { type: 'draft_pending' } | { type: 'draft_checked'; documentId?: string }): void {
    this.#activeSession(sessionId).draft(jobId, data)
  }

  /** Reconcile checkpoints read by the trusted native runner, outside renderer IPC.
   * @param sessionId Managed session that owns the task.
   * @param jobId Task whose draft was reopened.
   * @param documentId Identity read from the saved draft.
   * @param receipts Full ordered set of saved checkpoints.
   * @param saveAttemptId Journaled save to verify on the current CAD connection.
   */
  reconcile(sessionId: string, jobId: string, documentId: string, receipts: readonly DrawingReceipt[],
    saveAttemptId?: string): void {
    if (this.#saving.has(jobId) || this.#writing.has(jobId)) throw new Error('cad_save_in_progress')
    const session = this.#activeSession(sessionId)
    const pending = session.pendingSave(jobId)
    if (saveAttemptId !== undefined && (saveAttemptId !== pending?.attemptId || documentId !== pending.documentId)) {
      throw new Error('invalid_cad_save')
    }
    const connection = this.readiness.current()
    const result = pending && saveAttemptId !== undefined && connection
      ? this.saveRunner?.verifyStopped?.(pending, connection) : undefined
    if (connection !== this.readiness.current()) throw new Error('cad_not_ready')
    session.reconcile(jobId, documentId, receipts, result && saveAttemptId ? { attemptId: saveAttemptId, result } : undefined)
    if (result === 'saved' && pending && this.saveRunner) archiveSavedDrawing(session, pending, this.saveRunner)
  }

  #activeSession(sessionId: string): CadDrawingSession {
    if (!this.managed()) throw new Error('cad_management_unavailable')
    const session = this.#sessions.get(sessionId)
    if (!session) throw new Error('unknown_drawing_session')
    return session
  }

  /** Dispatch a validated renderer request scoped to one session.
   * @param request Untrusted IPC payload.
   * @returns Task views or the ID of a newly accepted task.
   */
  async invoke(request: unknown) {
    if (!this.managed()) throw new Error('cad_management_unavailable')
    if (!request || typeof request !== 'object' || !('sessionId' in request) || !('action' in request) ||
        typeof request.sessionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(request.sessionId)) {
      throw new Error('invalid_cad_request')
    }
    if (request.action === 'status') return { cadReady: this.readiness.current() !== undefined, native: await this.native?.diagnostics() }
    if (request.action === 'refresh-native') return this.native?.diagnostics(true)
    if (request.action === 'start' && !this.readiness.current()) throw new Error('cad_not_ready')
    const id = request.sessionId
    let session = this.#sessions.get(id)
    if (!session) {
      const key = createHash('sha256').update(id).digest('hex')
      session = new CadDrawingSession(join(this.directory, `${key}.json`), this.readiness, this.maxHoles, ({ jobId, seq, data }) => {
        this.#emit(id, jobId, seq, data.type === 'planning' ? data.stage : data.type, data.type === 'text_delta' ? data.text : undefined)
      })
      this.#sessions.set(id, session)
    }
    if (request.action === 'list') return session.list().map(jobId => {
      const { snapshot, phase, cadReady, legacyDraft } = session.read(jobId, Number.MAX_SAFE_INTEGER)
      return { snapshot, phase, cadReady, legacyDraft, saveAvailable: this.saveRunner !== undefined }
    })
    if (request.action === 'start' && 'recipe' in request) {
      const recipe = recipeFrom(request.recipe)
      const { jobId } = session.start(recipe)
      if (this.planner) this.#startPlanning(session, jobId, 1, recipe)
      return jobId
    }
    if (!('jobId' in request) || typeof request.jobId !== 'string') throw new Error('invalid_cad_request')
    if (request.action === 'verify-save') {
      const { snapshot, phase } = session.read(request.jobId, Number.MAX_SAFE_INTEGER)
      if (phase !== 'reconciling' || !snapshot.pendingSave || !('attemptId' in request) ||
          request.attemptId !== snapshot.pendingSave.attemptId) throw new Error('invalid_cad_save')
      return phase
    }
    if (request.action === 'save' || request.action === 'open' || request.action === 'reveal') {
      const runner = this.saveRunner
      if (!runner) throw new Error('cad_save_unavailable')
      const jobId = request.jobId
      const { snapshot, phase, cadReady } = session.read(jobId, Number.MAX_SAFE_INTEGER)
      if (request.action !== 'save') {
        if (!snapshot.artifactPath) throw new Error('cad_artifact_unavailable')
        return runner.open(snapshot.artifactPath, request.action === 'reveal')
      }
      if (!cadReady || (phase !== 'saving' && phase !== 'failed') || snapshot.pendingSave || this.#saving.has(jobId)) {
        throw new Error('cad_save_unavailable')
      }
      this.#saving.add(jobId)
      try {
        return await saveDrawing(session, jobId, runner, this.#writing)
      } finally {
        this.#saving.delete(jobId)
      }
    }
    if (request.action === 'cancel') {
      session.cancel(request.jobId)
      this.#abortPlanning(request.jobId)
      return
    }
    if (request.action === 'retry-draft') {
      const { snapshot, phase } = session.read(request.jobId, Number.MAX_SAFE_INTEGER)
      if (phase !== 'reconciling' || !snapshot.pendingDraft || snapshot.cancellationRequested) throw new Error('cad_draft_retry_unavailable')
      return { accepted: true, jobId: request.jobId }
    }
    if (request.action === 'retry' && this.planner) {
      const { snapshot } = session.read(request.jobId, Number.MAX_SAFE_INTEGER)
      if (this.#planning.has(request.jobId)) throw new Error('cad_planning_in_progress')
      if (snapshot.phase !== 'waiting_confirmation' || snapshot.planning?.stage === 'ready' || snapshot.planning?.stage === 'missing') {
        throw new Error('cad_planning_retry_unavailable')
      }
      this.#startPlanning(session, request.jobId, snapshot.revision, snapshot.recipe)
      return { accepted: true, jobId: request.jobId }
    }
    if (request.action === 'revise' && 'recipe' in request && request.recipe && typeof request.recipe === 'object' &&
        'revision' in request && typeof request.revision === 'number') {
      const { snapshot } = session.read(request.jobId, Number.MAX_SAFE_INTEGER)
      if (snapshot.revision !== request.revision) throw new Error('stale_recipe_revision')
      const recipe = recipeFrom({ ...snapshot.recipe, ...request.recipe })
      session.revise(request.jobId, recipe)
      this.#abortPlanning(request.jobId)
      if (this.planner) this.#startPlanning(session, request.jobId, snapshot.revision + 1, recipe)
      return { accepted: true, jobId: request.jobId }
    }
    if (request.action === 'fork' && 'recipe' in request && request.recipe && typeof request.recipe === 'object') {
      const { snapshot } = session.read(request.jobId, Number.MAX_SAFE_INTEGER)
      if ('revision' in request && request.revision !== snapshot.revision) throw new Error('stale_recipe_revision')
      const recipe = recipeFrom({ ...snapshot.recipe, ...request.recipe })
      const { jobId } = session.start(recipe, request.jobId)
      if (this.planner) this.#startPlanning(session, jobId, 1, recipe)
      return jobId
    }
    if (request.action === 'read' && 'afterSeq' in request && typeof request.afterSeq === 'number' &&
        Number.isSafeInteger(request.afterSeq) && request.afterSeq >= 0) return session.read(request.jobId, request.afterSeq)
    if (request.action === 'confirm' && 'revision' in request && typeof request.revision === 'number' &&
        Number.isSafeInteger(request.revision) && request.revision > 0) {
      if (this.planner) {
        const { snapshot } = session.read(request.jobId, Number.MAX_SAFE_INTEGER)
        if (snapshot.revision !== request.revision) throw new Error('stale_recipe_revision')
        if (snapshot.planning?.stage !== 'ready') throw new Error('cad_recipe_not_ready')
      }
      return session.confirm(request.jobId, request.revision)
    }
    throw new Error('invalid_cad_request')
  }

  #startPlanning(session: CadDrawingSession, jobId: string, revision: number, recipe: Partial<FlangeRecipe>): void {
    const controller = new AbortController()
    this.#trackPlanning(jobId, controller)
    session.planning(jobId, revision, { type: 'planning', stage: 'accepted' })
    void this.#bindAndPlan(session, jobId, revision, recipe, controller)
  }

  async #bindAndPlan(session: CadDrawingSession, jobId: string, revision: number,
    recipe: Partial<FlangeRecipe>, controller: AbortController) {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)])
    let planningStarted = false
    try {
      if (!session.planning(jobId, revision, { type: 'planning', stage: 'binding' })) return
      const binding = await this.planner!.bind(jobId, signal)
      const { profileVersion } = binding
      signal.throwIfAborted()
      if (!session.planning(jobId, revision, { type: 'planning', stage: 'accepted', profileVersion })) return
      planningStarted = true
      void this.#plan(session, jobId, revision, recipe, controller, binding)
    } catch (error) {
      if (controller.signal.aborted) return
      const code = error instanceof Error && /^(cad_|invalid_|missing_|hole_|overlapping_)[a-z0-9_]+$/.test(error.message)
        ? error.message : 'cad_planning_failed'
      session.planning(jobId, revision, { type: 'planning', stage: 'failed', error: code })
    } finally {
      if (!planningStarted) this.#finishPlanning(jobId, controller)
    }
  }
}
