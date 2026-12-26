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
