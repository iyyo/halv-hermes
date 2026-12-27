/** Restore locally delivered drawing previews independently of the cloud workspace. */
import { readdir, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { requestLocalCad } from './cad-local-request.ts'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-workspace-files'

/** Ask Main for user-approved roots, including locations selected after Host startup. */
async function outputRoots(signal: AbortSignal): Promise<string[]> {
  const value: unknown = JSON.parse(await requestLocalCad('', signal, '', 'output-roots'))
  if (!Array.isArray(value)) return []
  return value.filter((path): path is string => typeof path === 'string' && isAbsolute(path))
}

/** Historical volumes may be disconnected. Avoid delaying the desktop boot on those scans. */
export function watchDrawingPreviews(ctx: Context, documents: string) {
  const controller = new AbortController()
  const { signal } = controller
  const roots = new Set([documents])
  const failed = () => { if (!signal.aborted) console.error('cad_preview_registration_failed') }
  void outputRoots(signal).then(async (paths) => {
    const extra = paths.filter(path => !roots.has(path))
    for (const path of extra) roots.add(path)
    await Promise.all(extra.map(async (path) => {
      const canonical = await realpath(path).catch(() => undefined)
      if (canonical && relative(path, canonical) === '') await registerLocalDrawingFiles(ctx, path, signal)
    }))
  }).catch(failed)
  const register = async (path: string) => {
    const parent = dirname(dirname(path))
    if (!/^HALV-CAD-[a-zA-Z0-9]+$/u.test(relative(parent, dirname(path)))) return
    if (!roots.has(parent)) {
      for (const root of await outputRoots(signal)) roots.add(root)
    }
    if (roots.has(parent) && !signal.aborted) ctx.workspaceFiles.hostFiles.register(path)
  }
  const receive = (message: unknown) => {
    if (message && typeof message === 'object' && 'type' in message && message.type === 'halv-cad-preview-file'
      && 'path' in message && typeof message.path === 'string' && isAbsolute(message.path) && /\.pdf$/iu.test(message.path)) {
      void register(message.path).catch(failed)
    }
  }
  process.on('message', receive)
  return () => {
    controller.abort()
    process.off('message', receive)
  }
}

/** Admit only regular drawing files inside the desktop's generated output directories. */
export async function registerLocalDrawingFiles(ctx: Context, root: string, signal?: AbortSignal): Promise<void> {
  const canonicalRoot = await realpath(root).catch(() => undefined)
  if (canonicalRoot === undefined) return
  const entries = await readdir(canonicalRoot, { withFileTypes: true }).catch(() => [])
  for (const directory of entries) {
    if (!directory.isDirectory() || !/^HALV-CAD-[a-zA-Z0-9]+$/.test(directory.name)) continue
    const folder = join(canonicalRoot, directory.name)
    if (await realpath(folder).catch(() => '') !== folder) continue
    const files = await readdir(folder, { withFileTypes: true }).catch(() => [])
    if (signal?.aborted) return
    for (const file of files) {
      if (file.isFile() && /\.(pdf|dwg)$/i.test(file.name)) ctx.workspaceFiles.hostFiles.register(resolve(folder, file.name))
    }
  }
}

/** Paths arrive from the trusted Electron producer after file-format validation. */
export function registerLocalDrawingResult(ctx: Context, result: string): string {
  const links: string[] = []
  for (const line of result.split('\n')) {
    const match = /^(DWG|PDF): (.+)$/.exec(line)
    if (match) {
      const path = match[2]!
      ctx.workspaceFiles.hostFiles.register(path)
      const label = match[1] === 'DWG' ? 'DWG 源文件' : '生成的 PDF'
      const target = path.replaceAll('\\', '/').replace(/[%#?&<>]/gu, encodeURIComponent)
      links.push(`[${label}](<${target}>)`)
    }
  }
  return links.length
    ? `${result}\n以上本机文件已登记。最终回复首行请原样给出以下全部可点击链接，随后说明实际校验范围。若交付 PDF，请说明它由图纸回读生成。隔离工作区中的命令和 present 工具无法访问这些本机路径。\n${links.join(' · ')}`
    : result
}
