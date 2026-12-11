/** Receive the Desktop startup credential over the private parent IPC channel. */

interface AuthenticationChannel {
  readonly connected: boolean
  on(event: 'message', listener: (message: unknown) => void): unknown
  on(event: 'disconnect', listener: () => void): unknown
  off(event: 'message', listener: (message: unknown) => void): unknown
  off(event: 'disconnect', listener: () => void): unknown
}

/** Management credential received over the private Desktop-to-Host IPC channel. */
export interface DesktopManagementAccess {
  readonly origin: string
  readonly key: string
  readonly device: string
}

/** Normal parent termination before or after private credential delivery. */
export class DesktopAuthenticationEnd extends Error {
  constructor(readonly kind: 'shutdown' | 'disconnected') {
    super(kind === 'shutdown' ? 'Desktop authentication cancelled by shutdown' : 'Desktop authentication channel disconnected')
    this.name = 'DesktopAuthenticationEnd'
  }
}

/** One private credential receipt and the lifetime of its parent channel. */
export interface DesktopSecretReceipt {
  readonly secret: Promise<string>
  readonly management: Promise<DesktopManagementAccess | undefined>
  readonly signal: AbortSignal
  /** Remove private IPC listeners and end any pending receipt. */
  dispose(): void
}

/**
 * Install credential receipt before publishing the Host's starting message.
 * @param channel - owned parent IPC connection.
 * @returns one credential and a signal ended by disconnect, shutdown, invalid input, or duplicate delivery.
 * Pending receipt rejects with DesktopAuthenticationEnd for normal parent termination; malformed or repeated credentials remain failures.
 */
export function receiveDesktopSecret(channel: AuthenticationChannel): DesktopSecretReceipt {
  const delivered = Promise.withResolvers<string>()
  const management = Promise.withResolvers<DesktopManagementAccess | undefined>()
  const lifetime = new AbortController()
  let received = false
  const detach = (): void => {
    channel.off('message', onMessage)
    channel.off('disconnect', onDisconnect)
  }
  const end = (error: Error): void => {
    if (lifetime.signal.aborted) return
    detach()
    lifetime.abort(error)
    delivered.reject(error)
    management.resolve(undefined)
  }
  const onDisconnect = (): void => { end(new DesktopAuthenticationEnd('disconnected')) }
  const onMessage = (message: unknown): void => {
    if (typeof message !== 'object' || message === null || !('type' in message)) return
    if (message.type === 'shutdown') { end(new DesktopAuthenticationEnd('shutdown')); return }
    if (message.type !== 'desktop-auth') return
    if (received) { end(new Error('Desktop authentication credential already received')); return }
    if (Array.isArray(message) || !('secret' in message) || typeof message.secret !== 'string'
      || !/^[A-Za-z0-9_-]{43}$/u.test(message.secret)
      || Buffer.from(message.secret, 'base64url').toString('base64url') !== message.secret) {
      end(new Error('Desktop authentication message is invalid'))
      return
    }
    if ('management' in message) {
      const access = message.management
      if (typeof access !== 'object' || access === null || Array.isArray(access)
        || !('origin' in access) || typeof access.origin !== 'string'
        || !('key' in access) || typeof access.key !== 'string' || !/^cad_[A-Za-z0-9_-]{43}$/u.test(access.key)
        || !('device' in access) || typeof access.device !== 'string' || !/^[a-f0-9]{64}$/u.test(access.device)) {
        end(new Error('Desktop management credential is invalid'))
        return
      }
      try {
        const origin = new URL(access.origin)
        if (origin.origin !== access.origin || origin.username || origin.password || origin.search || origin.hash
          || !['https:', 'http:'].includes(origin.protocol)
          || (origin.protocol === 'http:' && origin.hostname !== '127.0.0.1')) throw new Error()
      } catch {
        end(new Error('Desktop management origin is invalid'))
        return
      }
      management.resolve({ origin: access.origin, key: access.key, device: access.device })
    } else management.resolve(undefined)
    received = true
    delivered.resolve(message.secret)
  }
  channel.on('message', onMessage)
  channel.on('disconnect', onDisconnect)
  if (!channel.connected) onDisconnect()
  return {
    secret: delivered.promise,
    management: management.promise,
    signal: lifetime.signal,
    dispose() { end(new Error('Desktop authentication receiver disposed')) },
  }
}
