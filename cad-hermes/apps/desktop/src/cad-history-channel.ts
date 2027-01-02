import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import type { DesktopHostChannel, DesktopHostChild } from './host-process.ts'

const turn = z.number().int().nonnegative()
const path = z.string().min(1).max(4096).refine(isAbsolute)
const history = z.object({
  uploads: z.array(z.object({
    turn, path, name: z.string(), id: z.string(), imageSource: z.enum(['original', 'preview']).optional(),
  })),
  drawings: z.array(z.object({ turn, dwgPath: path, pdfPath: path.optional() })),
})
type History = z.infer<typeof history>
const empty: History = { uploads: [], drawings: [] }

/** Correlate history requests independently from the serialized drawing writer. */
export class CadHistoryChannel implements DesktopHostChannel {
  private child?: DesktopHostChild
  private readonly pending = new Map<string, (result: History) => void>()

  attach(child: DesktopHostChild) {
    for (const finish of this.pending.values()) finish(empty)
    this.child = child
    return (message: unknown) => {
      if (!message || typeof message !== 'object' || !('type' in message) || message.type !== 'halv-cad-history') return false
      if (child === this.child && 'requestId' in message && typeof message.requestId === 'string' && 'value' in message) {
        this.pending.get(message.requestId)?.(history.safeParse(message.value).data ?? empty)
      }
      return true
    }
  }

  async read(sessionId: string): Promise<History> {
    const child = this.child
    if (!child?.connected || !sessionId || sessionId.length > 256) return empty
    const requestId = randomUUID()
    return new Promise((resolve) => {
      const finish = (result: History) => {
        clearTimeout(timeout)
        this.pending.delete(requestId)
        resolve(result)
      }
      const timeout = setTimeout(() => { finish(empty) }, 10_000)
      this.pending.set(requestId, finish)
      child.send({ type: 'halv-cad-history', requestId, sessionId }, (error) => { if (error) finish(empty) })
    })
  }
}
