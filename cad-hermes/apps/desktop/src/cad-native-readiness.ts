/** Track read-only handshake diagnostics without granting CAD write readiness. */
import { randomUUID } from 'node:crypto'
import { discoverWindowsCad, type CadNativeStatus } from './cad-windows-discovery.ts'
import { nativeFields, nativeWait, type CadExecutionPipe } from './cad-native-protocol.ts'

/** Supplied by a native adapter after validating the current-user pipe ACL and peer process/signature. */
export interface CadVerifiedPipe {
  readonly product: string
  readonly version: string
  readonly pid: number
  hello(challenge: string, signal: AbortSignal): Promise<unknown>
  onDisconnect(listener: () => void): () => void
}

export class CadNativeReadiness {
  #scan?: Promise<CadNativeStatus>
  #bridge: 'bridge_connected' | 'bridge_disconnected' | undefined
  #failure: CadNativeStatus['failure']
  #detach: (() => void) | undefined
  #attempt: AbortController | undefined
  #connection: string | undefined
  #pipe: CadExecutionPipe | undefined
  readonly #listeners = new Set<() => void>()

  constructor(private readonly discover = discoverWindowsCad) {}

  /** A read-only handshake cannot authorize drawing, licensing or probe writes. */
  current(): string | undefined { return this.#connection }

  /** Return the last launch or readiness failure without exposing internal exceptions. */
  currentFailure(): CadNativeStatus['failure'] { return this.#failure }

  /** Clear an earlier failure when a fresh launch attempt starts. */
  clearFailure(): void {
    if (!this.#failure) return
    this.#failure = undefined
    this.#emit()
  }

  /** Run a disposable save/reopen probe on an authenticated native transport before granting readiness. */
  async attach(pipe: CadExecutionPipe): Promise<boolean> {
    if (!await this.inspectPipe(pipe)) {
      this.reportFailure('pipe_handshake_failed')
      return false
    }
    const attempt = this.#attempt!
    const signal = AbortSignal.any([attempt.signal, AbortSignal.timeout(30_000)])
    const challenge = this.#helloChallenge!
    try {
      const response = await nativeWait(pipe.request('probe', { challenge }, signal), signal)
      signal.throwIfAborted()
      if (!response || typeof response !== 'object') throw new Error('invalid_cad_probe')
      const fields = response as Record<string, unknown>
      const connectionId = this.#helloConnection!
      nativeFields(fields, connectionId, pipe.pid)
      if (fields.challenge !== challenge || fields.saved !== true || fields.reopened !== true ||
          fields.verified !== true || fields.disposable !== true) throw new Error('invalid_cad_probe')
      this.#pipe = pipe
      this.#connection = connectionId
      this.#failure = undefined
      this.#emit()
      return true
    } catch {
      this.reportFailure('probe_failed')
      if (this.#attempt === attempt) this.disconnect()
      return false
    }
  }

  #helloConnection: string | undefined
  #helloChallenge: string | undefined

  /** Send a structured operation on the still-current probed connection. */
  async request(connection: string, operation: string, payload: object, signal: AbortSignal): Promise<Record<string, unknown>> {
    const pipe = this.#pipe
    const attempt = this.#attempt
    if (!pipe || !attempt || connection !== this.current()) throw new Error('cad_not_ready')
    const combined = AbortSignal.any([signal, attempt.signal])
    const response = await nativeWait(pipe.request(operation, payload, combined), combined)
    combined.throwIfAborted()
    if (connection !== this.current()) throw new Error('cad_not_ready')
    return nativeFields(response, connection, pipe.pid)
  }

  async diagnostics(refresh = false): Promise<CadNativeStatus> {
    if (!this.#scan || refresh) this.#scan = this.discover()
    const detected = await this.#scan
    return { ...detected, ...(this.#bridge ? { state: this.#bridge } : {}), ...(this.#failure ? { failure: this.#failure } : {}) }
  }

  /** Record an installation or launch failure without treating the pipe as ready. */
  reportFailure(failure: NonNullable<CadNativeStatus['failure']>): void {
    this.#failure = failure
    this.#emit()
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  async inspectPipe(pipe: CadVerifiedPipe): Promise<boolean> {
    this.disconnect()
    const attempt = new AbortController()
    this.#attempt = attempt
    const signal = AbortSignal.any([attempt.signal, AbortSignal.timeout(3000)])
    const detach = pipe.onDisconnect(() => { if (this.#attempt === attempt) this.disconnect() })
    if (this.#attempt !== attempt) { detach(); return false }
    this.#detach = detach
    const challenge = randomUUID()
    try {
      const reply = await nativeWait(pipe.hello(challenge, signal), signal)
      signal.throwIfAborted()
      if (!reply || typeof reply !== 'object') return false
      const fields = reply as Record<string, unknown>
      if (fields.challenge !== challenge || fields.protocolVersion !== 1 || fields.product !== pipe.product ||
          fields.version !== pipe.version || fields.pid !== pipe.pid || !Number.isSafeInteger(pipe.pid) || pipe.pid <= 0 ||
          typeof fields.pluginBuild !== 'string' || !/^[\w.-]{1,64}$/.test(fields.pluginBuild) ||
          typeof fields.connectionId !== 'string' || !/^[\w-]{1,64}$/.test(fields.connectionId)) return false
      this.#bridge = 'bridge_connected'
      this.#helloConnection = fields.connectionId
      this.#helloChallenge = challenge
      this.#emit()
      return true
    } catch {
      return false
    } finally {
      if (this.#attempt === attempt && this.#bridge !== 'bridge_connected') this.disconnect()
    }
  }

  disconnect(): void {
    if (!this.#attempt) return
    this.#attempt.abort()
    this.#connection = undefined
    this.#pipe = undefined
    this.#helloConnection = undefined
    this.#helloChallenge = undefined
    this.#attempt = undefined
    this.#detach?.()
    this.#detach = undefined
    this.#bridge = 'bridge_disconnected'
    if (!this.#failure) this.#failure = 'connection_lost'
    this.#emit()
  }

  #emit(): void { for (const listener of this.#listeners) listener() }
}
