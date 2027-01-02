import { constants } from 'node:fs'
import { copyFile, lstat, mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, isAbsolute, join } from 'node:path'
import { verifyInputs } from './cad-precision-output.ts'
import { maiyulaoEnabled } from './maiyulao-audit.ts'
import { runKernel } from './maiyulao-kernel.ts'
import { desktopCadEngine, maiyulaoVersion } from './maiyulao-runtime.ts'

// viewports() alone can return plausible rows even when the DWG parser degraded.
const query = `const doc = cad.open(inputs[0]);
const info = doc.inspect({fields:"ok,degraded,needs_oda_fallback,depth_truncated_count,truncated"});
if (info.ok !== true || info.degraded !== false || info.needs_oda_fallback ||
    info.depth_truncated_count > 0 || info.truncated) return null;
return doc.viewports({layout:"all"});`

const pending = { ok: false, degraded: true } as const
type Evidence = typeof pending | { ok: true; result: unknown[] }

async function installed() {
  const bundled = desktopCadEngine()
  if (bundled) return (await lstat(bundled).catch(() => undefined))?.isFile()
  // The normal tool can install the CLI on demand. A sheet preview must only use a local installation.
  const local = process.env.LOCALAPPDATA
  if (!local || process.platform !== 'win32' || process.arch !== 'x64') return false
  const folder = join(local, 'HALV-CAD', 'cad-runtimes', 'maiyulao-' + maiyulaoVersion)
  return (await lstat(join(folder, 'maiyulao-cad.exe')).catch(() => undefined))?.isFile()
}

function failureCode(error: unknown) {
  if (typeof error !== 'object' || error === null) return
  if ('code' in error && error.code !== undefined && error.code !== null) return error.code
  const cause = 'cause' in error ? error.cause : undefined
  if (typeof cause === 'object' && cause !== null && 'code' in cause) return cause.code
}

async function inspect(folder: string, name: string): Promise<Evidence | undefined> {
  const signal = AbortSignal.timeout(25_000)
  try {
    const reply = await runKernel(folder, { operation: 'cad_eval', files: 'single', code: query }, [name], signal)
    if (!reply.ok || reply.degraded || reply.truncated || !Array.isArray(reply.result) || reply.result.length > 200) {
      return pending
    }
    // Only the viewport rows reach the same-source geometry checks in cad_external_sheet.py.
    return { ok: true, result: reply.result }
  } catch (error) {
    const code = failureCode(error)
    if (signal.aborted || (typeof code === 'string' && (code.startsWith('MAIYULAO_') ||
      ['ENOENT', 'EACCES', 'EPERM', 'ENETUNREACH', 'ENETDOWN', 'ETIMEDOUT'].includes(code)))) return
    return pending
  }
}

async function readCopy(path: string, digest: string, extension: string) {
  const source = await stat(path).catch(() => undefined)
  if (!source?.isFile() || source.size > 128 * 1024 * 1024) throw new Error('原图不可用，请重新选择。')
  const folder = await mkdtemp(join(tmpdir(), 'halv-viewports-'))
  try {
    const name = 'source' + extension
    const copy = join(folder, name)
    await copyFile(path, copy, constants.COPYFILE_EXCL)
    await verifyInputs({ dwgPath: copy, dwg: digest })
    return await inspect(folder, name)
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 3 })
  }
}

/** One active drawing per store. The job id binds the account, conversation and source hashes. */
export class PrecisionViewports {
  private last: { key: string; value: Promise<Evidence | undefined> | Evidence } | undefined

  constructor(private readonly active?: string) {}

  /** Discard rejected rows without evicting a newer concurrent reading. */
  invalidate(evidence: Evidence) {
    if (this.last?.value === evidence) this.last = undefined
  }

  async read(path: string, digest: string, jobId: string) {
    if (!this.active || !await maiyulaoEnabled(this.active).catch(() => false) || !await installed()) {
      this.last = undefined
      return
    }
    const extension = extname(path).toLowerCase()
    if (!isAbsolute(path) || !['.dwg', '.dxf'].includes(extension)) throw new Error('请重新选择 DWG 或 DXF。')
    const key = [jobId, digest, extension].join(':')
    if (this.last?.key === key) return this.last.value
    const entry = { key, value: readCopy(path, digest, extension) }
    this.last = entry
    let result: Evidence | undefined
    try {
      result = await entry.value
      return result
    } finally {
      if (this.last === entry) this.last = result?.ok ? { key, value: result } : undefined
    }
  }
}
