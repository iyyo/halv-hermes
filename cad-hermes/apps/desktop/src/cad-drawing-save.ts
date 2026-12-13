/** Coordinate final export through a trusted CAD runner. */
import type { DrawingSave, DrawingSaveResult } from './cad-drawing-events.ts'
import type { CadDrawingSession } from './cad-drawing-session.ts'
import type { FlangeOperation } from './cad-flange.ts'

export interface CadDrawingSaveRunner {
  archive?(request: DrawingSave, preview: readonly FlangeOperation[]): Promise<void>
  /** Return the absolute DWG destination selected in the native dialog. */
  choosePath(): Promise<string | undefined>
  /** Write only through the specified connection and report saved after reopening and verifying the export. */
  save(request: DrawingSave, signal: AbortSignal, connection: string): Promise<DrawingSaveResult>
  /** Return an outcome only after the bound CAD connection verifies the old writer cannot write again. */
  verifyStopped?(request: DrawingSave, connection: string): DrawingSaveResult | undefined
  /** Open an artifact whose path came from the session journal. */
  open(path: string, reveal: boolean): Promise<void>
  readonly timeoutMs: number
}

/** Save the pinned draft once and require reconciliation if the result is unknown. */
export async function saveDrawing(session: CadDrawingSession, jobId: string, runner: CadDrawingSaveRunner,
  writing: Set<string>): Promise<void> {
  const path = await runner.choosePath()
  if (path === undefined) return
  const { request, connection } = session.beginSave(jobId, path)
  writing.add(jobId)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), runner.timeoutMs)
  const expired = new Promise<never>((_resolve, reject) => {
    controller.signal.addEventListener('abort', () => reject(new Error('cad_save_timeout')), { once: true })
  })
  let result: DrawingSaveResult
  try {
    const write = Promise.resolve().then(() => runner.save(request, controller.signal, connection)).finally(() => { writing.delete(jobId) })
    result = await Promise.race([write, expired])
  } catch (_unknownOutcome) {
    session.pause(jobId, controller.signal.aborted ? 'save_timeout' : undefined)
    return
  } finally {
    clearTimeout(timer)
  }
  try {
    session.finishSave(jobId, request.attemptId, result)
  } catch (error) {
    session.pause(jobId)
    throw error
  }
  if (result === 'saved') archiveSavedDrawing(session, request, runner)
}

export function archiveSavedDrawing(session: CadDrawingSession, request: DrawingSave, runner: CadDrawingSaveRunner): void {
  if (!runner.archive) return
  const { snapshot } = session.read(request.jobId, Number.MAX_SAFE_INTEGER)
  const preview = snapshot.batches.flatMap(({ batch }) => batch.operations)
  void runner.archive(request, preview).catch(_archiveError => {
    console.warn('CAD 图纸已保存在本机，后台归档失败')
  })
}
