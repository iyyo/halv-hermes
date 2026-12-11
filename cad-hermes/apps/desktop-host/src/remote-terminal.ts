/** Adapts the managed container's JSON-line PTY protocol to desktop streams. */
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import type { EnvironmentChannel } from '@deepseek-ai/dsh-environment'

type TerminalEvent = { type: 'ready'; pid: number } | { type: 'output'; data: string } | { type: 'exit'; code: number }

function parseEvent(line: string): TerminalEvent {
  const message: unknown = JSON.parse(line)
  if (typeof message === 'object' && message !== null && 'type' in message) {
    if (message.type === 'ready' && 'pid' in message && typeof message.pid === 'number' && Number.isSafeInteger(message.pid) && message.pid > 0) {
      return { type: 'ready', pid: message.pid }
    }
    if (message.type === 'output' && 'data' in message && typeof message.data === 'string') {
      return { type: 'output', data: message.data }
    }
    if (message.type === 'exit' && 'code' in message && typeof message.code === 'number' && Number.isInteger(message.code)) {
      return { type: 'exit', code: message.code }
    }
  }
  throw new Error('Invalid HALV terminal message')
}

/**
 * Wait for the remote PTY to start, then stream output and expose its input and resize controls.
 * @param channel - The authenticated terminal connection, owned by this adapter.
 * @param cols - Initial terminal width.
 * @param rows - Initial terminal height.
 * @param signal - Allocation cancellation signal.
 * @returns The connected PTY and its process completion promise.
 */
export async function connectCadTerminal(channel: EnvironmentChannel, cols: number, rows: number, signal: AbortSignal) {
  const output = new PassThrough({ highWaterMark: 256 * 1024 })
  const ready = Promise.withResolvers<number>()
  const lifetime = new AbortController()
  const startup = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
  const abortStartup = (): void => { ready.reject(startup.reason); lifetime.abort(startup.reason); channel.close() }
  startup.addEventListener('abort', abortStartup, { once: true })
  if (startup.aborted) abortStartup()

  const send = (message: object): Promise<void> => new Promise((resolve, reject) => {
    channel.output.write(`${JSON.stringify(message)}\n`, error => error ? reject(error) : resolve())
  })
  const resize = (width: number, height: number): Promise<void> => send({ type: 'resize', cols: width, rows: height })
  const receive = async () => {
    const lines = createInterface({ input: channel.input, crlfDelay: Infinity })
    try {
      for await (const line of lines) {
        if (line.length > 65536) throw new Error('HALV terminal message exceeds the size limit')
        const event = parseEvent(line)
        if (event.type === 'ready') ready.resolve(event.pid)
        if (event.type === 'exit') {
          ready.reject(new Error('HALV terminal exited during startup'))
          return { exitCode: event.code < 0 ? null : event.code, signal: null }
        }
        if (event.type === 'output' && !output.write(Buffer.from(event.data, 'base64'))) {
          await once(output, 'drain', { signal: lifetime.signal })
        }
      }
      throw new Error('HALV terminal disconnected before reporting its exit status')
    } finally {
      lines.close()
      output.end()
      channel.close()
    }
  }
  const done = receive()
  void done.catch(ready.reject)
  let pid: number
  try {
    pid = await ready.promise
    await resize(cols, rows)
    startup.throwIfAborted()
  } catch (error) {
    lifetime.abort(error)
    channel.close()
    throw error
  } finally {
    startup.removeEventListener('abort', abortStartup)
  }

  let termination: Promise<void> | undefined
  const close = async (): Promise<void> => {
    const deadline = AbortSignal.timeout(5_000)
    const abort = (): void => { lifetime.abort(deadline.reason); channel.close() }
    deadline.addEventListener('abort', abort, { once: true })
    try {
      if (!channel.output.destroyed) await send({ type: 'close' })
      await done
    } finally {
      deadline.removeEventListener('abort', abort)
      lifetime.abort()
      channel.close()
    }
  }
  return { pid, output, done, resize,
    write: async (text: string): Promise<void> => {
      const bytes = Buffer.from(text)
      for (let offset = 0; offset < bytes.length; offset += 32 * 1024) {
        const data = bytes.subarray(offset, offset + 32 * 1024).toString('base64')
        await send({ type: 'input', data })
      }
    },
    terminate: (): Promise<void> => termination ??= close(),
  }
}
