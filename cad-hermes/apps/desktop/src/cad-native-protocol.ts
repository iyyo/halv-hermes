/** Structured operations accepted by the authenticated native CAD pipe. */
import type { DrawingBatch, DrawingReceipt } from './cad-drawing-task.ts'
import type { DrawingSave } from './cad-drawing-events.ts'
import type { CadVerifiedPipe } from './cad-native-readiness.ts'

/** Native transport after current-user ACL, peer PID and plugin signature verification. */
export interface CadExecutionPipe extends CadVerifiedPipe {
  /** Send one correlated NDJSON request. Abort stops waiting, never establishes writer termination. */
  request(operation: string, payload: object, signal: AbortSignal): Promise<unknown>
}

/** Bound waiting even if a transport ignores cancellation, while discarding late results. */
export async function nativeWait<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  let abort: (() => void) | undefined
  try {
    const expired = new Promise<never>((_resolve, reject) => {
      abort = () => reject(new Error('cad_native_interrupted'))
      signal.addEventListener('abort', abort, { once: true })
    })
    return await Promise.race([operation, expired])
  } finally {
    if (abort) signal.removeEventListener('abort', abort)
  }
}

/** Validate the connection envelope on every native response. */
export function nativeFields(value: unknown, connectionId: string, pid: number): Record<string, unknown> {
  if (!value || typeof value !== 'object') throw new Error('invalid_cad_native_response')
  const fields = value as Record<string, unknown>
  if (fields.connectionId !== connectionId || fields.pid !== pid) throw new Error('cad_native_identity_changed')
  return fields
}

/** Validate a checkpoint before it reaches the durable drawing journal. */
export function nativeReceipt(value: unknown, batch: DrawingBatch): DrawingReceipt {
  if (!value || typeof value !== 'object') throw new Error('invalid_cad_receipt')
  const fields = value as Record<string, unknown>
  for (const key of ['jobId', 'documentId', 'batchId', 'sequence', 'payloadHash'] as const) {
    if (fields[key] !== batch[key]) throw new Error('invalid_cad_receipt')
  }
  if (fields.checkpointSaved !== true || fields.entityCount !== batch.operations.length) throw new Error('invalid_cad_receipt')
  return { ...batch, checkpointSaved: true, entityCount: batch.operations.length }
}

/** Require a final export to be reopened and matched to its pinned task and document. */
export function nativeSaveResult(fields: Record<string, unknown>, request: DrawingSave): 'saved' | 'failed' {
  for (const key of ['attemptId', 'jobId', 'documentId', 'path'] as const) {
    if (fields[key] !== request[key]) throw new Error('invalid_cad_save')
  }
  if (fields.writerStopped !== true) throw new Error('cad_save_outcome_unknown')
  if (fields.result === 'failed') return 'failed'
  if (fields.result !== 'saved' || fields.reopened !== true || fields.verified !== true) throw new Error('cad_save_outcome_unknown')
  return 'saved'
}
