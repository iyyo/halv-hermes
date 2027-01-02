import { randomUUID } from 'node:crypto'

export function requestCadSkillRouteSync(shutdown: AbortSignal): Promise<boolean> {
  if (!process.send || !process.connected || shutdown.aborted) return Promise.resolve(false)
  const requestId = randomUUID()
  const signal = AbortSignal.any([shutdown, AbortSignal.timeout(12_000)])
  return new Promise(resolve => {
    const finish = (ok: boolean) => {
      process.off('message', receive)
      signal.removeEventListener('abort', cancel)
      resolve(ok)
    }
    const cancel = () => finish(false)
    const receive = (message: unknown) => {
      if (message && typeof message === 'object' && 'type' in message && message.type === 'halv-cad-sync-routes-result'
        && 'requestId' in message && message.requestId === requestId) finish('ok' in message && message.ok === true)
    }
    process.on('message', receive)
    signal.addEventListener('abort', cancel, { once: true })
    process.send?.({ type: 'halv-cad-sync-routes', requestId }, (error: Error | null) => { if (error) cancel() })
  })
}
