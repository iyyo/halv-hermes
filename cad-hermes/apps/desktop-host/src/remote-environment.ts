/** Registers an authorized remote execution environment for every Desktop session. */

import { createHash } from 'node:crypto'
import { Writable } from 'node:stream'
import { createWebSocketStream, WebSocket } from 'ws'
import type { Context } from '@deepseek-ai/cordis'
import type { EnvironmentChannel, EnvironmentTransport } from '@deepseek-ai/dsh-environment'
import type { Session } from '@deepseek-ai/dsh-session'
import type { DesktopManagementAccess } from './authentication.ts'
import { connectCadTerminal } from './remote-terminal.ts'
import type {} from '@deepseek-ai/dsh-tool-environment'
import type {} from '@deepseek-ai/dsh-api-terminal-controller'

/** Register a private WebSocket transport and bind each new Agent to its own server workspace. */
export function registerCadRemoteEnvironments(ctx: Context, access: DesktopManagementAccess): void {
  const releases = new Map<string, () => void>()
  const terminalReleases = new Map<string, () => void>()
  const warmups = new Map<string, AbortController>()
  const identities = new Map<string, { id: string; label: string }>()
  ctx.on('session/created', (session: Session) => {
    const identity = identityOf(session)
    if (releases.has(session.id)) return
    const transport: EnvironmentTransport = { open: context => openChannel(access, identity.workspace, context.signal) }
    const handle = ctx.environments.handle(identity.id)
    const release = ctx.environments.register({
      handle, displayName: identity.label,
    }, transport)
    releases.set(session.id, release)
    identities.set(session.id, identity)
    const terminal = ctx.get('terminalController')
    if (terminal !== undefined) {
      terminalReleases.set(session.id, terminal.registerManagedTerminal(session.id, {
        cwd: '/workspace', shell: { path: '/bin/bash', name: 'Bash', args: ['--noprofile', '--norc', '-i'] },
        async open(cols, rows, signal) {
          await ctx.environments.capabilities(handle, { signal })
          const terminalHandle = await openCadTerminal(access, session, cols, rows, signal)
          let revision = 0
          return { ...terminalHandle,
            async write(data) { revision += 1; await terminalHandle.write(data) },
            async inspectForeground() { return undefined },
            async inspectActivity() { return { state: 'unknown', revision } },
            async signalForeground() { throw new Error('Use terminal input to interrupt a managed shell') },
          }
        },
      }))
    }
  })
  ctx.on('agent/created', ({ agent }) => {
    const identity = identities.get(agent.session.id)
    if (!identity) throw new Error('HALV CAD 隔离工作区未注册。')
    const selected = ctx.toolEnvironments.selectionOf(agent.session)
    if (selected?.host !== identity.id) {
      ctx.toolEnvironments.bindProvisionedDirectory(agent.session, { host: identity.id, cwd: '/workspace' })
    }
    if (warmups.has(agent.session.id)) return
    const controller = new AbortController()
    warmups.set(agent.session.id, controller)
    const handle = ctx.environments.handle(identity.id)
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)])
    void ctx.environments.capabilities(handle, { signal }).catch(error => {
      if (!controller.signal.aborted) console.warn('HALV CAD 隔离环境预启动失败', error)
    }).finally(() => {
      if (warmups.get(agent.session.id) === controller) warmups.delete(agent.session.id)
    })
  })
  ctx.on('session/disposed', session => {
    warmups.get(session.id)?.abort()
    warmups.delete(session.id)
    terminalReleases.get(session.id)?.()
    terminalReleases.delete(session.id)
    releases.get(session.id)?.()
    releases.delete(session.id)
    identities.delete(session.id)
  })
}

function identityOf(session: Session): { id: string; label: string; workspace: string } {
  const workspace = createHash('sha256').update(session.id).digest('hex')
  return { id: `halv-${workspace.slice(0, 32)}`, label: 'HALV CAD 云端工作区', workspace }
}

/**
 * Open the fixed PTY endpoint for an authorized desktop session.
 * @param access - Device-bound authorization and backend origin.
 * @param session - The owner of the container workspace.
 * @param cols - Initial terminal width.
 * @param rows - Initial terminal height.
 * @param signal - Allocation cancellation.
 * @returns The connected PTY controls and streams.
 */
export async function openCadTerminal(access: DesktopManagementAccess, session: Session, cols: number, rows: number, signal: AbortSignal) {
  const channel = await openChannel(access, identityOf(session).workspace, signal, true)
  return connectCadTerminal(channel, cols, rows, signal)
}

async function openChannel(access: DesktopManagementAccess, workspace: string, signal: AbortSignal, terminal = false): Promise<EnvironmentChannel> {
  const endpoint = new URL('/cad/desktop/environment', access.origin)
  endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:'
  endpoint.searchParams.set('workspace', workspace)
  if (terminal) endpoint.searchParams.set('terminal', '1')
  signal.throwIfAborted()
  const socket = new WebSocket(endpoint, { handshakeTimeout: 10_000, maxPayload: 64 * 1024, headers: {
    'X-Cad-Desktop-Key': access.key,
    'X-Cad-Desktop-Device': access.device,
  } })
  await new Promise<void>((resolve, reject) => {
    const opened = (): void => { cleanup(); resolve() }
    const failed = (error: Error): void => { cleanup(); reject(error) }
    const aborted = (): void => {
      cleanup()
      socket.once('error', () => {})
      socket.terminate()
      reject(signal.reason ?? new Error('Remote environment connection cancelled'))
    }
    const cleanup = (): void => {
      socket.off('open', opened)
      socket.off('error', failed)
      signal.removeEventListener('abort', aborted)
    }
    socket.once('open', opened)
    socket.once('error', failed)
    signal.addEventListener('abort', aborted, { once: true })
    if (signal.aborted) aborted()
  })
  const stream = createWebSocketStream(socket)
  const output = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      // Fit within the server's binary message limit even for large protocol frames.
      const send = (offset: number): void => {
        if (offset >= chunk.length) { callback(); return }
        const end = Math.min(offset + 64 * 1024, chunk.length)
        socket.send(chunk.subarray(offset, end), error => {
          if (error) callback(error)
          else send(end)
        })
      }
      send(0)
    },
  })
  let settleEnded!: (error: Error) => void
  const ended = new Promise<Error>(resolve => { settleEnded = resolve })
  stream.once('error', error => settleEnded(error))
  output.once('error', error => stream.destroy(error))
  socket.once('close', code => settleEnded(new Error(`HALV CAD 隔离执行连接已关闭（WebSocket ${code}）。`)))
  stream.once('close', () => output.destroy())
  return {
    input: stream,
    output,
    security: { kind: 'authenticated-transport' },
    ended,
    close: () => { output.destroy(); stream.destroy() },
  }
}
