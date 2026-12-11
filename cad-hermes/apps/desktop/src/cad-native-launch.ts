/** Launch a dedicated Windows AutoCAD process and open its verified CAD bridge. */
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { realpath, stat, writeFile, unlink } from 'node:fs/promises'
import { win32 } from 'node:path'
import { createInterface } from 'node:readline'
import { cadNativeTransport } from './cad-native-transport.ts'
import { cadWindowsPipeScript } from './cad-native-windows.ts'

/** Installed plugin, publisher executable and private workspace for one launch. */
export interface CadNativeLaunchOptions {
  pluginPath: string
  bridgeRoot: string
  publisherExecutable: string
  initializeRoot: boolean
  signal?: AbortSignal
}

/**
 * Each invocation uses a fresh process, pipe and token. Reuse the private root to recover persisted documents.
 * @param options - Trusted deployment settings and optional cancellation.
 * @returns Verified transport and its disposer. The caller still runs readiness attach and its probe.
 */
export async function launchDedicatedAutoCad(options: CadNativeLaunchOptions) {
  if (process.platform !== 'win32') throw new Error('cad_windows_required')
  const signal = AbortSignal.any([AbortSignal.timeout(45_000), ...(options.signal ? [options.signal] : [])])
  signal.throwIfAborted()
  const root = await realpath(options.bridgeRoot)
  const plugin = await realpath(options.pluginPath)
  const exe = await realpath('D:/AutoCAD/AutoCAD 2026/acad.exe')
  if (!/^[a-z]:\\[^\\]/iu.test(root) || !(await stat(root)).isDirectory() || !/^[a-z]:\\[^"\r\n]+\.dll$/iu.test(plugin)) {
    throw new Error('cad_launch_paths_invalid')
  }
  const systemRoot = process.env.SystemRoot
  if (!systemRoot || !win32.isAbsolute(systemRoot)) throw new Error('cad_windows_system_root_missing')
  const pipe = `halv-cad-${randomBytes(24).toString('hex')}`
  const token = randomBytes(32).toString('hex')
  const helper = spawn(win32.join(systemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(cadWindowsPipeScript, 'utf16le').toString('base64')],
    { windowsHide: true, stdio: 'pipe' })
  const status = createInterface({ input: helper.stderr })
  const exited = new Promise<void>(resolve => {
    helper.once('exit', () => resolve())
    helper.once('error', () => { if (!helper.pid) resolve() })
  })
  const closeHelper = () => { helper.stdin.end(); return exited }
  const scriptPath = win32.join(root, `${pipe}.scr`)
  let ownsScript = false
  const helperFailed = new AbortController()
  helper.once('error', () => helperFailed.abort(new Error('cad_windows_helper_failed')))
  helper.once('exit', () => helperFailed.abort(new Error('cad_windows_helper_exited')))
  helper.stdin.on('error', () => helperFailed.abort(new Error('cad_windows_helper_write_failed')))
  const handshake = AbortSignal.any([signal, helperFailed.signal])
  async function exchange(config: object) {
    handshake.throwIfAborted()
    const response = once(status, 'line', { signal: handshake })
    helper.stdin.write(`${JSON.stringify(config)}\n`)
    const [line] = await response
    const value = JSON.parse(line) as Record<string, unknown>
    if (typeof value.error === 'string') throw new Error(value.error)
    return value
  }
  try {
    await once(helper, 'spawn', { signal: handshake })
    const publisherExecutable = await realpath(options.publisherExecutable)
    const metadata = await exchange({ root, plugin, exe, pipe, publisherExecutable, initializeRoot: options.initializeRoot, hostPid: process.pid })
    const { product, version, pluginBuild } = metadata
    if (typeof product !== 'string' || typeof version !== 'string' || typeof pluginBuild !== 'string') throw new Error('cad_windows_metadata_invalid')
    await writeFile(scriptPath, `_NETLOAD\n"${plugin}"\n`, { flag: 'wx' })
    ownsScript = true
    handshake.throwIfAborted()
    const launched = await exchange({ scriptPath, token })
    const pid = launched.pid
    if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) throw new Error('cad_editor_launch_failed')
    const peer = await exchange({ connect: true })
    if (peer.pid !== pid) throw new Error('cad_pipe_peer_rejected')
    const transport = cadNativeTransport(helper.stdout, helper.stdin, { pid, product, version, pluginBuild }, token, () => {
      status.close()
      void closeHelper()
    })
    const close = () => { transport.close(); return closeHelper() }
    options.signal?.addEventListener('abort', () => { void close() }, { once: true })
    if (options.signal?.aborted) await close()
    return { pipe: transport.pipe, close }
  } catch (error) {
    status.close()
    await closeHelper()
    if (signal.aborted && !options.signal?.aborted) throw new Error('cad_native_startup_timeout', { cause: error })
    throw error
  } finally {
    if (ownsScript) await unlink(scriptPath).catch((_cleanupError: unknown) => { /* AutoCAD may still hold the startup script. */ })
  }
}
