import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { Context } from '@deepseek-ai/cordis'
import type { NativeFileApplication } from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-workspace-files/remote'
import type { OpenInAppOutcome } from './outcome.ts'

interface CadDownload {
  openCad(request: { name: string; bytes: Uint8Array }): Promise<{ status: 'opened'; path: string; entityCount: number }>
}

/** Read through the owning Session before handing original CAD bytes to Desktop. */
export function cadFileActions(ctx: Context, sessionId: SessionId) {
  const desktop = (window as Window & { dshDesktop?: { fileActions?: CadDownload } }).dshDesktop?.fileActions
  return {
    supports: (path: string) => desktop !== undefined && /\.(dxf|dwg)$/i.test(path),
    applications(path: string): readonly NativeFileApplication[] | undefined {
      return this.supports(path) ? [{ id: 'halv-local-autocad', name: 'AutoCAD', default: true, icon: null }] : undefined
    },
    async open(path: string): Promise<OpenInAppOutcome> {
      if (desktop === undefined) throw new Error('请在 HALV CAD 桌面端打开图纸')
      const result = await ctx.remote.workspaceFiles.readBytes(sessionId, path, {}, AbortSignal.timeout(60_000))
      if (!result.ok) throw new Error('读取图纸失败，请检查会话工作区连接和文件权限')
      const bytes = new Uint8Array(result.value.data)
      if (bytes.byteLength === 0) throw new Error('图纸文件为空，无法打开')
      await desktop.openCad({ name: path.split(/[\\/]/).pop() || 'drawing.dxf', bytes })
      return { kind: 'opened' }
    },
  }
}
