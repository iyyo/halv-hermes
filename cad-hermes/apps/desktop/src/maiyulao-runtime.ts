/** Desktop CAD engine and verified CLI cache for installations without bundled resources. */
import { hash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { HarnessError } from '@deepseek-ai/dsh-error'
import extract from 'extract-zip'
import { CAD_PRODUCT } from './cad-brand.ts'

/** Upstream release shared by the Windows CLI and the isolated Python adapter. */
export const maiyulaoVersion = '13.4.0'
const sourceVersion = '14.0.0'
const asset = `maiyulao-cad-v${maiyulaoVersion}-windows-x86_64.zip`
const url = `https://github.com/daugf2527/maiyulao-cad/releases/download/v${maiyulaoVersion}/${asset}`
const sha256 = '0bd060951936fa8ce079e86a6947e1fcd0e350d5b800d849c12c09cc938f8c68'
const executableHash = 'ac654cd2b856bda2101a18d03e5d6d46ad41b0eb80f43624fc819c2c93e1a2f6'
const executable = 'maiyulao-cad.exe'

/** @returns The desktop's own build path, or undefined for standalone callers. */
export function desktopCadEngine() {
  if (process.platform !== 'win32' || process.arch !== 'x64') return
  if (process.defaultApp) {
    return join(import.meta.dirname, '..', '..', '..', 'native', 'maiyulao-cad', 'rust', 'cadpeek_rs', 'target', 'ci', executable)
  }
  if (process.resourcesPath) return join(process.resourcesPath, 'halv', 'maiyulao', executable)
}

/** @returns Version of the engine selected for this desktop process. */
export function desktopCadVersion() {
  return desktopCadEngine() ? sourceVersion : maiyulaoVersion
}

// The interactive tool allows 220 seconds. A shorter audit deadline cancels its own wait.
const installWaitMs = 220_000

type FailureCode = 'MAIYULAO_PLATFORM' | 'MAIYULAO_DOWNLOAD' | 'MAIYULAO_ARCHIVE' | 'MAIYULAO_EXECUTABLE' | 'MAIYULAO_INSTALL'

class MaiyulaoRuntimeError extends HarnessError {
  constructor(code: FailureCode, message: string, options?: ErrorOptions) {
    super(message, code, options)
  }
}

/** Only recovery after a failed swap runs without the caller's cancellation signal. */
async function inspectRuntime(dir: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const directory = await lstat(dir).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  })
  if (!directory) return 'missing'
  if (directory.isSymbolicLink()) return 'link'
  if (!directory.isDirectory()) return 'damaged'
  const exe = join(dir, executable)
  try {
    if (!(await lstat(exe)).isFile()) return 'damaged'
    const digest = hash('sha256', await readFile(exe, { signal }), 'hex')
    return digest === executableHash ? 'valid' : 'damaged'
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'damaged'
    throw error
  }
}

async function download(signal: AbortSignal) {
  try {
    const response = await fetch(url, { signal })
    if (!response.ok) {
      await response.body?.cancel()
      throw new MaiyulaoRuntimeError('MAIYULAO_DOWNLOAD', '下载 Maiyulao CAD 失败，HTTP ' + String(response.status))
    }
    return new Uint8Array(await response.arrayBuffer())
  } catch (cause) {
    signal.throwIfAborted()
    if (cause instanceof HarnessError) throw cause
    throw new MaiyulaoRuntimeError('MAIYULAO_DOWNLOAD', '下载 Maiyulao CAD 失败，请检查网络后重试。', { cause })
  }
}

async function publish(stage: string, target: string, signal: AbortSignal) {
  // Older desktop builds can publish without taking the version lock.
  const previous = await inspectRuntime(target, signal)
  if (previous === 'valid') return
  const backup = join(stage, 'damaged')
  signal.throwIfAborted()
  if (previous === 'link') await unlink(target)
  if (previous === 'damaged') await rename(target, backup)
  try {
    signal.throwIfAborted()
    await rename(join(stage, 'runtime'), target)
  } catch (error) {
    const current = await inspectRuntime(target)
    if (current === 'valid') return
    if (previous === 'damaged' && current === 'missing') await rename(backup, target)
    throw error
  }
}

async function install(root: string, target: string, signal: AbortSignal) {
  if (await inspectRuntime(target, signal) === 'valid') return
  signal.throwIfAborted()
  const data = await download(signal)
  signal.throwIfAborted()
  if (hash('sha256', data, 'hex') !== sha256) {
    throw new MaiyulaoRuntimeError('MAIYULAO_ARCHIVE', 'Maiyulao CAD 安装包校验失败。')
  }
  const stage = await mkdtemp(join(root, 'maiyulao-' + maiyulaoVersion + '-'))
  try {
    const zip = join(stage, asset)
    const dir = join(stage, 'runtime')
    await writeFile(zip, data, { signal })
    signal.throwIfAborted()
    await extract(zip, { dir })
    if (await inspectRuntime(dir, signal) !== 'valid') {
      throw new MaiyulaoRuntimeError('MAIYULAO_EXECUTABLE', 'Maiyulao CAD 程序校验失败。')
    }
    await publish(stage, target, signal)
  } finally {
    await rm(stage, { recursive: true, force: true, maxRetries: 3 })
  }
}

/**
 * Use the application build in Electron. Standalone clients use the pinned release cache.
 * @param signal Cancels this caller's wait or download before publication.
 * @returns The verified executable path. A failed attempt releases the lock for a later retry.
 */
export async function maiyulaoCli(signal: AbortSignal) {
  signal.throwIfAborted()
  const bundled = desktopCadEngine()
  if (bundled) {
    if (!(await lstat(bundled).catch(() => undefined))?.isFile()) {
      throw new MaiyulaoRuntimeError('MAIYULAO_EXECUTABLE', `桌面 CAD 内核缺失，请重新构建或安装 ${CAD_PRODUCT}。`)
    }
    return bundled
  }
  const local = process.env.LOCALAPPDATA
  if (process.platform !== 'win32' || process.arch !== 'x64' || !local) {
    throw new MaiyulaoRuntimeError('MAIYULAO_PLATFORM', 'Maiyulao CAD 命令行导出需要 Windows x64。')
  }
  const root = join(local, 'HALV-CAD', 'cad-runtimes')
  const target = join(root, 'maiyulao-' + maiyulaoVersion)
  try {
    if (await inspectRuntime(target, signal) !== 'valid') {
      await mkdir(root, { recursive: true })
      await withFileLock(target, () => install(root, target, signal), { signal, waitMs: installWaitMs })
    }
    signal.throwIfAborted()
    return join(target, executable)
  } catch (cause) {
    signal.throwIfAborted()
    if (cause instanceof HarnessError) throw cause
    throw new MaiyulaoRuntimeError('MAIYULAO_INSTALL', '安装 Maiyulao CAD 失败，请检查本机缓存目录后重试。', { cause })
  }
}
