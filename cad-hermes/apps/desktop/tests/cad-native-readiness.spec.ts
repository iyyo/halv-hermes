import { expect, it, vi } from 'vitest'
import { CadDrawingIpc } from '../src/cad-drawing-ipc.ts'
import { CadNativeReadiness, type CadVerifiedPipe } from '../src/cad-native-readiness.ts'

const identity = { product: 'AutoCAD', version: '25.1', pid: 150 }
const valid = { ...identity, protocolVersion: 1, pluginBuild: '1.0.0', connectionId: 'instance-a' }

it('shows discovery through drawing IPC and keeps task creation disabled after a verified hello', async () => {
  const diagnostic = { state: 'detected' as const, candidates: [{ product: 'AutoCAD', version: '25.1', bits: 64 as const,
    signature: 'HashMismatch', publisherVerified: false }] }
  const discover = vi.fn(async () => diagnostic)
  const native = new CadNativeReadiness(discover)
  const listener = vi.fn()
  native.subscribe(listener)
  const ipc = new CadDrawingIpc('unused-test-journal', native, 10, () => true, undefined, undefined, native)
  const status = () => ipc.invoke({ action: 'status', sessionId: 'cad' })
  expect(await status()).toEqual({ cadReady: false, native: diagnostic })
  expect(await status()).toEqual({ cadReady: false, native: diagnostic })
  expect(discover).toHaveBeenCalledTimes(1)
  await ipc.invoke({ action: 'refresh-native', sessionId: 'cad' })
  expect(discover).toHaveBeenCalledTimes(2)
  native.reportFailure('signature_rejected')
  expect(await status()).toMatchObject({ cadReady: false, native: { failure: 'signature_rejected' } })
  listener.mockClear()

  let disconnected: (() => void) | undefined
  const detach = vi.fn()
  expect(await native.inspectPipe({ ...identity, hello: async challenge => ({ ...valid, challenge }), onDisconnect(callback) {
    disconnected = callback
    return detach
  } })).toBe(true)
  expect(await status()).toMatchObject({ cadReady: false, native: { state: 'bridge_connected' } })
  await expect(ipc.invoke({ action: 'start', sessionId: 'cad', recipe: {} })).rejects.toThrow('cad_not_ready')
  disconnected?.()
  expect(listener).toHaveBeenCalledTimes(2)
  expect(detach).toHaveBeenCalledOnce()
  expect(await status()).toMatchObject({ cadReady: false, native: { state: 'bridge_disconnected' } })
})

it('reports handshake and probe failures without granting readiness', async () => {
  const native = new CadNativeReadiness(async () => ({ state: 'detected', candidates: [] }))
  const badHandshake: CadVerifiedPipe = { ...identity, hello: async () => ({ ...valid, challenge: 'wrong' }), onDisconnect: () => () => {} }
  expect(await native.attach({ ...badHandshake, request: vi.fn() } as never)).toBe(false)
  expect(await native.diagnostics()).toMatchObject({ state: 'bridge_disconnected', failure: 'pipe_handshake_failed' })

  const pipe = {
    ...identity,
    hello: async (challenge: string) => ({ ...valid, challenge }),
    onDisconnect: () => () => {},
    request: vi.fn(async () => { throw new Error('probe unavailable') }),
  }
  expect(await native.attach(pipe as never)).toBe(false)
  expect(await native.diagnostics()).toMatchObject({ state: 'bridge_disconnected', failure: 'probe_failed' })
  expect(native.current()).toBeUndefined()
})

it.each([{ pid: 151 }, { protocolVersion: 2 }, { challenge: 'replayed' }, { connectionId: '' }, { pluginBuild: '' }])(
  'rejects a handshake whose identity or protocol is invalid (%j)', async changed => {
    const native = new CadNativeReadiness(async () => ({ state: 'not_installed', candidates: [] }))
    const pipe: CadVerifiedPipe = { ...identity, hello: async challenge => ({ ...valid, challenge, ...changed }), onDisconnect: () => () => {} }
    expect(await native.inspectPipe(pipe)).toBe(false)
    expect(await native.diagnostics()).toMatchObject({ state: 'bridge_disconnected' })
  },
)

it('ignores a delayed hello from a superseded connection', async () => {
  const native = new CadNativeReadiness(async () => ({ state: 'not_installed', candidates: [] }))
  let finish: (() => void) | undefined
  const old = native.inspectPipe({ ...identity, hello: challenge => new Promise(resolve => {
    finish = () => resolve({ ...valid, challenge })
  }), onDisconnect: () => () => {} })
  expect(await native.inspectPipe({ ...identity, hello: async challenge => ({ ...valid, challenge }), onDisconnect: () => () => {} })).toBe(true)
  finish?.()
  expect(await old).toBe(false)
  expect(await native.diagnostics()).toMatchObject({ state: 'bridge_connected' })
})
