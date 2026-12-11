/** Recover only positively identified, stopped native writers without replaying unknown operations. */
import { createHash } from 'node:crypto'
import type { CadDrawingIpc } from './cad-drawing-ipc.ts'
import type { CadNativeReadiness } from './cad-native-readiness.ts'
import type { CadNativeSaveRunner } from './cad-native-save-runner.ts'
import type { DrawingReceipt } from './cad-drawing-task.ts'
import { flangeBatches } from './cad-flange.ts'
import { nativeReceipt } from './cad-native-protocol.ts'

/** Query every committed checkpoint and the outstanding writer before changing durable state. */
export async function recoverNativeDrawing(drawings: CadDrawingIpc, native: CadNativeReadiness,
  save: CadNativeSaveRunner, sessionId: string, jobId: string, maxHoles: number): Promise<boolean> {
  const snapshot = drawings.snapshot(sessionId, jobId)
  const connection = native.current()
  if (!connection || !snapshot.documentId || snapshot.phase === 'completed' || snapshot.phase === 'cancelled') return false
  const plan = flangeBatches(snapshot.recipe, maxHoles)
  const count = snapshot.batches.length + Number(!!snapshot.pending)
  if (!count) return false
  const receipts: DrawingReceipt[] = []
  for (let index = 0; index < count; index++) {
    const geometry = plan[index]!
    const batch = { jobId, documentId: snapshot.documentId, batchId: geometry.id, sequence: index + 1,
      payloadHash: createHash('sha256').update(JSON.stringify(geometry.operations)).digest('hex'), operations: geometry.operations }
    const { operations: _operations, ...key } = batch
    const result = await native.request(connection, 'inspectBatch', key, AbortSignal.timeout(30_000))
    if (result.writerStopped !== true) return false
    receipts.push(nativeReceipt(result.receipt, batch))
  }
  if (snapshot.pendingSave) await save.inspect(snapshot.pendingSave)
  if (connection !== native.current() || drawings.snapshot(sessionId, jobId).lastSeq !== snapshot.lastSeq) return false
  drawings.reconcile(sessionId, jobId, snapshot.documentId, receipts, snapshot.pendingSave?.attemptId)
  return true
}
