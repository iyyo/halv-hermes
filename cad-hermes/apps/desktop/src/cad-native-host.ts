/** Own the dedicated native transport and reconcile authenticated journal checkpoints. */
import type { CadDrawingIpc } from './cad-drawing-ipc.ts'
import type { CadNativeReadiness } from './cad-native-readiness.ts'
import type { CadNativeSaveRunner } from './cad-native-save-runner.ts'
import type { CadNativeExecutor } from './cad-native-executor.ts'
import { launchDedicatedAutoCad } from './cad-native-launch.ts'
import { recoverNativeDrawing } from './cad-native-recovery.ts'
import { resolveCadNativeInstallation } from './cad-native-installation.ts'
import type { CadNativeStatus } from './cad-native-status.ts'

function failureFor(error: unknown): NonNullable<CadNativeStatus['failure']> {
  const code = error instanceof Error ? error.message : ''
  if (code === 'cad_bridge_release_resource_missing' || code === 'cad_bridge_release_installation_required' ||
      code === 'cad_bridge_installation_paths_invalid') {
    return 'installation_missing'
  }
  if (code === 'cad_publisher_signature_rejected' || code === 'cad_plugin_signer_rejected') return 'signature_rejected'
  if (code === 'cad_executable_metadata_missing' || code === 'cad_editor_version_rejected') return 'version_rejected'
  if (code === 'cad_editor_architecture_rejected') return 'architecture_rejected'
  if (code === 'cad_native_probe_failed') return 'probe_failed'
  if (code === 'cad_native_startup_timeout') return 'startup_timeout'
  if (code === 'cad_pipe_peer_rejected') return 'pipe_peer_rejected'
  if (/^cad_(?:windows_helper_|editor_launch_failed|launch_paths_invalid|bridge_private_root_unavailable|root_acl_rejected|pipe_acl_rejected|plugin_not_loaded)/.test(code)) {
    return 'instance_start_failed'
  }
  return 'unknown'
}

export class CadNativeHost {
  readonly #saveChecks = new Map<string, Promise<boolean>>()
  #close: (() => Promise<void>) | undefined
  #connecting: Promise<void> | undefined
  readonly #abort = new AbortController()

  constructor(private readonly drawings: CadDrawingIpc, private readonly native: CadNativeReadiness,
    private readonly save: CadNativeSaveRunner, private readonly executor: CadNativeExecutor,
    private readonly maxHoles: number, private readonly installation = {
      platform: process.platform,
      packaged: process.resourcesPath !== undefined,
      resourcesPath: process.resourcesPath ?? '',
      userData: process.env.APPDATA ?? '',
      executable: process.execPath,
    }) {}

  /** Launch the signed bridge installed with the desktop application. */
  connect(): Promise<void> {
    if (this.#connecting) return this.#connecting
    if (this.native.current()) return Promise.resolve()
    this.native.clearFailure()
    this.#connecting = (async () => {
      const { pluginPath, bridgeRoot, publisherExecutable, initializeRoot } = await resolveCadNativeInstallation(this.installation)
      await this.#close?.()
      const transport = await launchDedicatedAutoCad({ pluginPath, bridgeRoot, publisherExecutable, initializeRoot, signal: this.#abort.signal })
      this.#close = transport.close
      if (this.#abort.signal.aborted) {
        await transport.close()
        this.#abort.signal.throwIfAborted()
      }
      try {
        if (!await this.native.attach(transport.pipe) || this.#abort.signal.aborted) throw new Error('cad_native_probe_failed')
      } catch (error) {
        await transport.close()
        this.native.disconnect()
        throw error
      }
    })().catch(error => {
      this.native.reportFailure(this.native.currentFailure() ?? failureFor(error))
      throw error
    }).finally(() => { this.#connecting = undefined })
    return this.#connecting
  }

  /** A manual check and the history poll may observe the same outstanding writer. */
  #checkSave(sessionId: string, jobId: string, attemptId: string) {
    const key = JSON.stringify([sessionId, jobId, attemptId])
    const active = this.#saveChecks.get(key)
    if (active) return active
    const snapshot = this.drawings.snapshot(sessionId, jobId)
    if (snapshot.pendingSave?.attemptId !== attemptId) return Promise.resolve(false)
    const check = recoverNativeDrawing(this.drawings, this.native, this.save, sessionId, jobId, this.maxHoles)
      .finally(() => { this.#saveChecks.delete(key) })
    this.#saveChecks.set(key, check)
    return check
  }

  /** Validate through the normal IPC entry before using any session or task identifier. */
  async invoke(request: unknown) {
    const result = await this.drawings.invoke(request)
    if (!request || typeof request !== 'object' || !('action' in request)) return result
    if (request.action === 'verify-save' && 'sessionId' in request && typeof request.sessionId === 'string' &&
        'jobId' in request && typeof request.jobId === 'string' && 'attemptId' in request && typeof request.attemptId === 'string') {
      const { sessionId, jobId, attemptId } = request
      await this.#checkSave(sessionId, jobId, attemptId)
      return this.drawings.snapshot(sessionId, jobId).phase
    }
    if (request.action === 'retry-draft' && 'sessionId' in request && typeof request.sessionId === 'string' &&
        'jobId' in request && typeof request.jobId === 'string') {
      await this.executor.retryDraft(request.sessionId, request.jobId)
      return result
    }
    if (request.action === 'refresh-native') {
      try { await this.connect() } catch (_connectionError) { /* Status exposes a safe diagnostic code. */ }
      return this.native.diagnostics(true)
    }
    if (request.action !== 'list' || !('sessionId' in request) || typeof request.sessionId !== 'string' || !Array.isArray(result)) return result
    for (const view of result) {
      if (view.phase !== 'reconciling') continue
      try {
        if (view.snapshot.pendingSave) {
          await this.#checkSave(request.sessionId, view.snapshot.jobId, view.snapshot.pendingSave.attemptId)
          continue
        }
        if (view.snapshot.pendingDraft && view.snapshot.cancellationRequested) {
          await this.executor.retryDraft(request.sessionId, view.snapshot.jobId)
          continue
        }
        if (await recoverNativeDrawing(this.drawings, this.native, this.save, request.sessionId, view.snapshot.jobId, this.maxHoles)) {
          this.executor.start(request.sessionId, view.snapshot.jobId)
        }
      } catch (_unverifiedNativeState) { console.error('cad_native_recovery_unverified') }
    }
    return this.drawings.invoke(request)
  }

  /** Stop host waits and release the owned pipe without terminating unrelated CAD processes. */
  dispose(): void {
    this.#abort.abort()
    this.executor.dispose()
    this.native.disconnect()
    void this.#close?.()
  }
}
