/** Restore locally delivered drawing previews independently of the cloud workspace. */
import { readdir, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-workspace-files'

/** Admit only regular drawing files inside the desktop's generated output directories. */
export async function registerLocalDrawingFiles(ctx: Context, root: string): Promise<void> {
  const canonicalRoot = await realpath(root).catch(() => undefined)
  if (canonicalRoot === undefined) return
  const entries = await readdir(canonicalRoot, { withFileTypes: true }).catch(() => [])
  for (const directory of entries) {
    if (!directory.isDirectory() || !/^HALV-CAD-[a-zA-Z0-9]+$/.test(directory.name)) continue
    const folder = join(canonicalRoot, directory.name)
    if (await realpath(folder).catch(() => '') !== folder) continue
    const files = await readdir(folder, { withFileTypes: true }).catch(() => [])
    for (const file of files) {
      if (file.isFile() && /\.(pdf|dwg)$/i.test(file.name)) ctx.workspaceFiles.hostFiles.register(resolve(folder, file.name))
    }
  }
}

/** Paths arrive from the trusted Electron producer after file-format validation. */
export function registerLocalDrawingResult(ctx: Context, result: string): string {
  for (const line of result.split('\n')) {
    const match = /^(?:DWG|PDF): (.+)$/.exec(line)
    if (match) ctx.workspaceFiles.hostFiles.register(match[1]!)
  }
  return result
}
