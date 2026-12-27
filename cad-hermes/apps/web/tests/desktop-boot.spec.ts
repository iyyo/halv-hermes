// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'

const boot = vi.hoisted(() => ({
  run: vi.fn(),
  applyIndexInjections: vi.fn(async () => {}),
}))
vi.mock('@deepseek-ai/dsh-client-web', () => ({
  AppWebEntry: class { run = boot.run },
  applyIndexInjections: boot.applyIndexInjections,
}))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  vi.resetModules()
  document.body.replaceChildren()
})

it('retries a desktop script once and reports a render failure only if the workspace stays empty', async () => {
  vi.useFakeTimers()
  document.body.innerHTML = '<div id="root"><main></main></div>'
  const gate = Promise.withResolvers<undefined>()
  const failed = vi.fn(async () => {})
  vi.stubGlobal('__DSH_BOOT_READY__', gate)
  vi.stubGlobal('dshDesktopBoot', { ready: async () => ({ injections: [], streamBaseUrl: 'http://127.0.0.1:3080' }), failed })
  vi.stubGlobal('__DSH_TRANSPORT__', undefined)
  await import('../src/main.ts')
  await gate.promise
  const load = (boot.applyIndexInjections.mock.calls[0] as unknown as [unknown, (url: string) => Promise<void>])[1]
  const attempt = load('plugins/test.js')
  const script = () => document.head.querySelector<HTMLScriptElement>('script[src="plugins/test.js"]')!
  const original = script()
  original.dispatchEvent(new Event('error'))
  await vi.advanceTimersByTimeAsync(600)
  expect(script()).not.toBe(original)
  script().dispatchEvent(new Event('load'))
  await attempt
  expect(script()).toBeNull()
  window.dispatchEvent(new ErrorEvent('error', { message: 'recoverable' }))
  await vi.advanceTimersByTimeAsync(1000)
  expect(failed).not.toHaveBeenCalled()
  window.dispatchEvent(new ErrorEvent('error', { message: 'session scope unavailable' }))
  document.getElementById('root')!.replaceChildren()
  await vi.advanceTimersByTimeAsync(1000)
  expect(failed).toHaveBeenCalledWith('session scope unavailable')
})

it('recovers a failed React chunk at its original revision and bounds retries to transport failures', async () => {
  vi.useFakeTimers()
  document.body.innerHTML = '<div id="root"></div>'
  const gate = Promise.withResolvers<undefined>()
  const failed = vi.fn(async () => {})
  vi.stubGlobal('__DSH_BOOT_READY__', gate)
  vi.stubGlobal('dshDesktopBoot', { ready: async () => ({ injections: [], streamBaseUrl: 'http://127.0.0.1:3080' }), failed })
  vi.stubGlobal('__DSH_TRANSPORT__', undefined)
  await import('../src/main.ts')
  await gate.promise
  const { loadBundle } = (globalThis as typeof globalThis & {
    __DSH_TRANSPORT__: { loadBundle(url: string): Promise<void> }
  }).__DSH_TRANSPORT__
  const chunk = 'plugins/@deepseek-ai/dsh-client-ui-react/client.react-jsx-runtime.js?rev=abc'
  const script = (src: string) => Array.from(document.scripts).find(element => element.getAttribute('src') === src)
  const arrival = loadBundle(chunk)
  script(chunk)!.dispatchEvent(new Event('error'))
  expect(script(chunk)).toBeUndefined()
  await vi.advanceTimersByTimeAsync(600)
  script(chunk)!.dispatchEvent(new Event('load'))
  await arrival
  expect(script(chunk)).toBeUndefined()
  expect(failed).not.toHaveBeenCalled()

  const missing = expect(loadBundle(chunk)).rejects.toThrow(chunk)
  for (const delay of [600, 1200, 0]) {
    script(chunk)!.dispatchEvent(new Event('error'))
    await vi.advanceTimersByTimeAsync(delay)
  }
  await missing
  expect(script(chunk)).toBeUndefined()
  const batch = 'plugins/??example/client.js&rev=abc'
  const rejected = expect(loadBundle(batch)).rejects.toThrow(batch)
  script(batch)!.dispatchEvent(new Event('error'))
  await rejected
  expect(vi.getTimerCount()).toBe(0)
})

it('forwards client initialization failures to native recovery', async () => {
  document.body.innerHTML = '<div id="root"></div>'
  const gate = Promise.withResolvers<undefined>()
  const failed = vi.fn(async () => {})
  vi.stubGlobal('__DSH_BOOT_READY__', gate)
  vi.stubGlobal('dshDesktopBoot', { ready: async () => ({ injections: [], streamBaseUrl: 'http://127.0.0.1:3080' }), failed })
  vi.stubGlobal('__DSH_TRANSPORT__', undefined)
  await import('../src/main.ts')
  await gate.promise
  expect(boot.applyIndexInjections).toHaveBeenCalledWith([], expect.any(Function))
  const report = boot.run.mock.calls[0]![0] as (reason: unknown) => void
  report(new Error('client plugin activation failed'))
  expect(failed).toHaveBeenCalledWith('client plugin activation failed')
})

it('rejects the shared boot wait when the Desktop Host cannot start', async () => {
  document.body.innerHTML = '<div id="root"></div>'
  const gate = Promise.withResolvers<undefined>()
  const failure = new Error('Host failed')
  const rejected = expect(gate.promise).rejects.toBe(failure)
  vi.stubGlobal('__DSH_BOOT_READY__', gate)
  vi.stubGlobal('dshDesktopBoot', { ready: async () => { throw failure }, failed: vi.fn() })
  await import('../src/main.ts')
  await rejected
  expect(boot.applyIndexInjections).not.toHaveBeenCalled()
  expect(boot.run).toHaveBeenCalledWith(expect.any(Function))
})

it('leaves browser failure presentation with the Web boot kernel', async () => {
  document.body.innerHTML = '<div id="root"></div>'
  vi.stubGlobal('dshDesktopBoot', undefined)
  await import('../src/main.ts')
  expect(boot.run).toHaveBeenCalledWith(undefined)
})

it.each(['root', 'readiness'])('reports missing %s before client plugin startup', async (missing) => {
  if (missing !== 'root') document.body.innerHTML = '<div id="root"></div>'
  const failed = vi.fn(async () => {})
  vi.stubGlobal('dshDesktopBoot', { ready: vi.fn(), failed })
  vi.stubGlobal('__DSH_BOOT_READY__', undefined)
  await import('../src/main.ts')
  expect(failed).toHaveBeenCalledWith(missing === 'root'
    ? 'web app: missing #root' : 'desktop web: boot readiness is missing')
  expect(boot.run).not.toHaveBeenCalled()
})
