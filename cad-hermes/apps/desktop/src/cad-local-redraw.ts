import { z } from 'zod'
import type { LocalDrawingFiles } from './cad-local-delivery.ts'
import type { resolvePart } from './cad-part-version.ts'
import type { ReadbackDiff } from './cad-readback-diff.ts'

export type RedrawInfo = { canRedraw: true; readbackDiff?: ReadbackDiff[] }
export type ConfirmedParts = Awaited<ReturnType<typeof resolvePart>>
export type DrawOptions = { retryFromReview?: true; reviewOrigin?: string; focusGroupId?: string; featureSheet?: string }
export type Draw = (input: string, sessionId: string, jobId: string, summary?: string,
  options?: DrawOptions, snapshot?: ConfirmedParts) => Promise<LocalDrawingFiles>
type Snapshot = { jobId: string; owner: string | undefined; input: string; parts: ConfirmedParts }
const retry = z.strictObject({ action: z.literal('local-redraw'), sessionId: z.string().min(1).max(256), jobId: z.uuid() })

/** Keep only the latest unpublished attempt per conversation in Main. */
export function createRedraw(owner: () => string | undefined, draw: Draw) {
  const failed = new Map<string, Snapshot>()
  return {
    clear(sessionId: string) { failed.delete(sessionId) },
    remember(sessionId: string, snapshot: Snapshot) {
      failed.delete(sessionId)
      const oldest = failed.keys().next().value
      if (failed.size >= 8 && oldest !== undefined) failed.delete(oldest)
      failed.set(sessionId, snapshot)
    },
    async redraw(this: void, request: unknown) {
      const { sessionId, jobId } = retry.parse(request)
      const snapshot = failed.get(sessionId)
      if (!snapshot || snapshot.jobId !== jobId || snapshot.owner !== owner()) {
        throw new Error('本次绘图已失效，请重新确认参数。')
      }
      await draw(snapshot.input, sessionId, jobId, undefined, undefined, snapshot.parts)
      return { jobId }
    },
  }
}
