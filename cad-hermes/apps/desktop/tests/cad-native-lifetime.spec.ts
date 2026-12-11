import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { ownCadProcesses } from '../src/cad-native-process.ts'
import { CadNativeHost } from '../src/cad-native-host.ts'
import type { CadDrawingIpc } from '../src/cad-drawing-ipc.ts'
import type { CadNativeReadiness } from '../src/cad-native-readiness.ts'
import type { CadNativeExecutor } from '../src/cad-native-executor.ts'
import type { CadNativeSaveRunner } from '../src/cad-native-save-runner.ts'
import { launchDedicatedAutoCad } from '../src/cad-native-launch.ts'

vi.mock('../src/cad-native-launch.ts', () => ({ launchDedicatedAutoCad: vi.fn() }))

async function child() {
  const process = spawn(globalThis.process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  await once(process, 'spawn')
  return process
}

it('waits for its editor and helper exit while preserving an unrelated process', async () => {
  const helper = await child()
  const editor = await child()
  const unrelated = await child()
  const owned = ownCadProcesses(helper)
  owned.editor(editor)
  try {
    await owned.close()
    await owned.close()
    expect(editor.exitCode !== null || editor.signalCode !== null).toBe(true)
    expect(helper.exitCode !== null || helper.signalCode !== null).toBe(true)
    expect(unrelated.exitCode).toBe(null)
    expect(unrelated.signalCode).toBe(null)
  } finally { unrelated.kill(); await once(unrelated, 'exit') }
})

it('stops its editor when the helper exits unexpectedly', async () => {
  const helper = await child()
  const editor = await child()
  const owned = ownCadProcesses(helper)
  owned.editor(editor)
  const exited = once(editor, 'exit', { signal: AbortSignal.timeout(5000) })
  helper.kill()
  await exited
  await owned.close()
  expect(editor.exitCode !== null || editor.signalCode !== null).toBe(true)
})

it.each(['false', 'throw'])('attach %s waits for cleanup before same-root reconnect', async mode => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), 'cad-native-installation-'))
  const resourcesPath = join(temporaryRoot, 'resources')
  const userData = join(temporaryRoot, 'user-data')
  const pluginPath = join(resourcesPath, 'halv', 'cad-bridge', 'CadBridge.dll')
  await mkdir(join(resourcesPath, 'halv', 'cad-bridge'), { recursive: true })
  await mkdir(userData)
  await writeFile(pluginPath, 'signed fixture')
  let release!: () => void
  const stopped = new Promise<void>(resolve => { release = resolve })
  const close = vi.fn(() => stopped)
  vi.mocked(launchDedicatedAutoCad).mockResolvedValue({ pipe: {} as never, close })
  const native = { current: () => undefined, attach: vi.fn(async () => {
    if (mode === 'throw') throw new Error('attach_failure')
    return false
  }), disconnect: vi.fn(), clearFailure: vi.fn(), currentFailure: vi.fn(() => undefined), reportFailure: vi.fn() }
  const host = new CadNativeHost({} as CadDrawingIpc, native as CadNativeReadiness,
    {} as CadNativeSaveRunner, {} as CadNativeExecutor, 1000, {
      platform: 'win32', packaged: true, resourcesPath, userData, executable: join(temporaryRoot, 'Desktop.exe'),
    })
  try {
    const first = host.connect()
    const rejected = expect(first).rejects.toThrow()
    await vi.waitFor(() => expect(close).toHaveBeenCalled())
    expect(host.connect()).toBe(first)
    release()
    await rejected
    expect(native.disconnect).toHaveBeenCalledOnce()
    await expect(host.connect()).rejects.toThrow()
    expect(launchDedicatedAutoCad).toHaveBeenCalledTimes(2)
  } finally { release(); await rm(temporaryRoot, { recursive: true, force: true }); vi.clearAllMocks() }
})

it.each([
  ['cad_native_startup_timeout', 'startup_timeout'],
  ['cad_pipe_peer_rejected', 'pipe_peer_rejected'],
] as const)('preserves the %s launch diagnosis', async (error, failure) => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), 'cad-native-installation-'))
  const resourcesPath = join(temporaryRoot, 'resources')
  const userData = join(temporaryRoot, 'user-data')
  const bridgeDirectory = join(resourcesPath, 'halv', 'cad-bridge')
  await mkdir(bridgeDirectory, { recursive: true })
  await mkdir(userData)
  await writeFile(join(bridgeDirectory, 'CadBridge.dll'), 'signed fixture')
  vi.mocked(launchDedicatedAutoCad).mockRejectedValue(new Error(error))
  const native = {
    current: () => undefined,
    clearFailure: vi.fn(),
    currentFailure: vi.fn(() => undefined),
    reportFailure: vi.fn(),
  }
  const host = new CadNativeHost({} as CadDrawingIpc, native as unknown as CadNativeReadiness,
    {} as CadNativeSaveRunner, {} as CadNativeExecutor, 1000, {
      platform: 'win32', packaged: true, resourcesPath, userData, executable: join(temporaryRoot, 'Desktop.exe'),
    })
  try {
    await expect(host.connect()).rejects.toThrow(error)
    expect(native.reportFailure).toHaveBeenCalledWith(failure)
  } finally { await rm(temporaryRoot, { recursive: true, force: true }); vi.clearAllMocks() }
})
