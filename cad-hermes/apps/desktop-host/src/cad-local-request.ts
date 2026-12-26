import { randomUUID } from 'node:crypto'

/** Removes listeners on reply, IPC loss, cancellation or timeout. Drawing is never retried. */
export function requestLocalCad(input: string, signal: AbortSignal, sessionId: string,
  operation: 'draw' | 'inspect' | 'rebuild' | 'maiyulao-inspect' | 'maiyulao-stats' | 'parametric-modeling' | 'restore-result' | 'restore-draft' = 'draw'): Promise<string> {
  signal.throwIfAborted()
  if (!process.send || !process.connected) return Promise.reject(new Error('本机 CAD 需要通过 HALV CAD 桌面端调用'))
  const requestId = randomUUID()
  return new Promise((resolve, reject) => {
    const finish = (error?: Error, value?: string) => {
      clearTimeout(timer)
      process.off('message', onMessage)
      process.off('disconnect', onDisconnect)
      signal.removeEventListener('abort', onAbort)
      if (error) reject(error)
      else resolve(value!)
    }
    const onDisconnect = () => finish(new Error('桌面连接已断开，请检查 CAD 中的执行结果后再重试'))
    const onAbort = () => finish(new Error('已停止等待 CAD 结果，CAD 可能已创建文档，请检查后再重试'))
    const onMessage = (message: unknown) => {
      if (typeof message !== 'object' || message === null || !('type' in message) || message.type !== 'halv-cad-local'
        || !('requestId' in message) || message.requestId !== requestId) return
      if ('error' in message && typeof message.error === 'string') finish(new Error(message.error))
      else if ('value' in message && typeof message.value === 'string') finish(undefined, message.value)
      else finish(new Error('本机 CAD 返回结果无效'))
    }
    // Modeling can wait 45 seconds for confirmation before starting its 210-second execution.
    // Drawing runs build, conversion and PDF export with a 90-second limit each.
    const timeoutMs: Partial<Record<typeof operation, number>> = { 'parametric-modeling': 275_000, draw: 285_000 }
    const timer = setTimeout(() => finish(new Error('等待 CAD 结果超时，请检查 CAD 后再重试')), timeoutMs[operation] ?? 250_000)
    process.on('message', onMessage)
    process.once('disconnect', onDisconnect)
    signal.addEventListener('abort', onAbort, { once: true })
    process.send!({ type: 'halv-cad-local', requestId, sessionId, input, operation }, error => { if (error) finish(error) })
  })
}
