/** Correlate native CAD requests on an already verified stream. */
import { randomUUID } from 'node:crypto'
import type { Readable, Writable } from 'node:stream'
import type { CadExecutionPipe } from './cad-native-protocol.ts'

const maxFrame = 1024 * 1024
type Waiter = { resolve: (value: unknown) => void, reject: (error: Error) => void }
type Identity = Pick<CadExecutionPipe, 'product' | 'version' | 'pid'> & { pluginBuild: string }

/**
 * Own one verified connection. Aborting a request discards its reply without assuming rollback.
 * @param input - Bytes from the verified pipe handle.
 * @param output - Writes to that same handle.
 * @param identity - Process and plugin metadata verified outside the protocol.
 * @param token - One-use launch token.
 * @param dispose - Closes the owned transport.
 * @returns The pipe to attach and its disposer.
 */
export function cadNativeTransport(input: Readable, output: Writable, identity: Identity, token: string, dispose: () => void) {
  const pending = new Map<string, Waiter>()
  const listeners = new Set<() => void>()
  let buffer = ''
  let closed = false
  let connectionId: string | undefined
  function close() {
    if (closed) return
    closed = true
    dispose()
    for (const waiter of pending.values()) waiter.reject(new Error('cad_pipe_disconnected'))
    pending.clear()
    for (const listener of listeners) listener()
    listeners.clear()
  }
  function receive(line: string) {
    if (Buffer.byteLength(line) > maxFrame) throw new Error('cad_pipe_frame_too_large')
    const value: unknown = JSON.parse(line)
    if (!value || typeof value !== 'object' || !('id' in value) || typeof value.id !== 'string') throw new Error('cad_pipe_response_invalid')
    const waiter = pending.get(value.id)
    if (!waiter) return
    if ('result' in value && !('error' in value)) waiter.resolve(value.result)
    else if ('error' in value && !('result' in value)) waiter.reject(new Error('cad_pipe_operation_failed'))
    else throw new Error('cad_pipe_response_invalid')
  }
  input.setEncoding('utf8')
  input.on('data', (chunk: string) => {
    try {
      buffer += chunk
      for (let newline = buffer.indexOf('\n'); newline >= 0; newline = buffer.indexOf('\n')) {
        receive(buffer.slice(0, newline))
        buffer = buffer.slice(newline + 1)
      }
      if (Buffer.byteLength(buffer) > maxFrame) close()
    } catch { close() }
  })
  input.once('end', close)
  input.once('close', close)
  input.on('error', close)
  output.on('error', close)
  async function send(operation: string, payload: object, signal: AbortSignal): Promise<unknown> {
    signal.throwIfAborted()
    if (closed) throw new Error('cad_pipe_disconnected')
    const id = randomUUID()
    const frame = JSON.stringify({ id, operation, payload })
    if (Buffer.byteLength(frame) > maxFrame) throw new Error('cad_pipe_frame_too_large')
    return new Promise((resolve, reject) => {
      const finish = () => { pending.delete(id); signal.removeEventListener('abort', abort) }
      const abort = () => { finish(); reject(signal.reason) }
      signal.addEventListener('abort', abort, { once: true })
      pending.set(id, { resolve: value => { finish(); resolve(value) }, reject: error => { finish(); reject(error) } })
      output.write(`${frame}\n`, error => { if (error) close() })
    })
  }
  const pipe: CadExecutionPipe = {
    ...identity,
    async hello(challenge, signal) {
      if (!token) throw new Error('cad_token_already_used')
      const payload = { token, challenge }
      token = ''
      try {
        const result = await send('hello', payload, signal) as Record<string, unknown> | null
        if (!result || result.challenge !== challenge || result.protocolVersion !== 1 ||
            result.pid !== identity.pid || result.product !== identity.product || result.version !== identity.version ||
            result.pluginBuild !== identity.pluginBuild || typeof result.connectionId !== 'string' || !/^[\w-]{1,64}$/u.test(result.connectionId)) {
          throw new Error('cad_pipe_identity_invalid')
        }
        connectionId = result.connectionId
        return result
      } catch (error) { close(); throw error }
    },
    async request(operation, payload, signal) {
      if (!connectionId || operation === 'hello') throw new Error('cad_pipe_not_authenticated')
      const result = await send(operation, payload, signal) as Record<string, unknown> | null
      if (result?.pid !== identity.pid || result.connectionId !== connectionId) {
        close()
        throw new Error('cad_pipe_identity_invalid')
      }
      return result
    },
    onDisconnect(listener) {
      if (closed) listener()
      else listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
  return { pipe, close }
}
