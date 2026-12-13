/** System-selected final exports through the probed CAD connection. */
import { isDrawingSavePath } from './cad-drawing-journal.ts'
import type { CadDrawingSaveRunner } from './cad-drawing-save.ts'
import type { DrawingSave, DrawingSaveResult } from './cad-drawing-events.ts'
import type { CadNativeReadiness } from './cad-native-readiness.ts'
import { nativeSaveResult } from './cad-native-protocol.ts'
import type { FlangeOperation } from './cad-flange.ts'

export interface CadSystemFiles {
  archive?(jobId: string, path: string, preview: readonly FlangeOperation[]): Promise<void>
  choosePath(): Promise<string | undefined>
  open(path: string, reveal: boolean): Promise<void>
}

export class CadNativeSaveRunner implements CadDrawingSaveRunner {
  readonly #outcomes = new Map<string, { request: DrawingSave; connection: string; result: DrawingSaveResult }>()
  readonly timeoutMs = 30_000

  async archive(request: DrawingSave, preview: readonly FlangeOperation[]): Promise<void> {
    await this.files.archive?.(request.jobId, request.path, preview)
  }

  constructor(private readonly native: CadNativeReadiness, private readonly files: CadSystemFiles) {}

  /** Return only a validated system dialog selection. */
  async choosePath(): Promise<string | undefined> {
    const path = await this.files.choosePath()
    if (path !== undefined && !isDrawingSavePath(path)) throw new Error('invalid_cad_save_path')
    return path
  }

  /** Commit an outcome only after native save/reopen and writer termination checks. */
  async save(request: DrawingSave, signal: AbortSignal, connection: string): Promise<DrawingSaveResult> {
    if (!isDrawingSavePath(request.path)) throw new Error('invalid_cad_save_path')
    const fields = await this.native.request(connection, 'save', request, signal)
    const result = nativeSaveResult(fields, request)
    this.#outcomes.set(request.attemptId, { request, connection, result })
    return result
  }

  /** Query a stopped writer before an explicit journal reconciliation, including after restart. */
  async inspect(request: DrawingSave): Promise<void> {
    const connection = this.native.current()
    if (!connection || !isDrawingSavePath(request.path)) throw new Error('cad_not_ready')
    const fields = await this.native.request(connection, 'inspect', request, AbortSignal.timeout(this.timeoutMs))
    const result = nativeSaveResult(fields, request)
    this.#outcomes.set(request.attemptId, { request, connection, result })
  }

  /** Supply only the exact inspected attempt on the unchanged connection. */
  verifyStopped(request: DrawingSave, connection: string): DrawingSaveResult | undefined {
    const known = this.#outcomes.get(request.attemptId)
    if (connection !== this.native.current() || known?.connection !== connection ||
        known.request.jobId !== request.jobId || known.request.documentId !== request.documentId ||
        known.request.path !== request.path) return undefined
    return known.result
  }

  /** Open only a validated journal artifact through the operating system. */
  async open(path: string, reveal: boolean): Promise<void> {
    if (!isDrawingSavePath(path)) throw new Error('invalid_cad_save_path')
    await this.files.open(path, reveal)
  }
}
