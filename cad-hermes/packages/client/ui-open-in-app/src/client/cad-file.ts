import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { Context } from '@deepseek-ai/cordis'
import type { DesktopFileActions } from '@deepseek-ai/dsh-client-ui-file-actions/types'
import type {} from '@deepseek-ai/dsh-api-workspace-files/remote'
import type { OpenInAppOutcome } from './outcome.ts'
import { parseFileAddress, sessionFileAddress } from '@deepseek-ai/dsh-util-workspace-path'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'

/** The desktop drawing controls live in a separate React root beside the composer. */
export function registerCadPdfPreview(ctx: Context): void {
  if (!('__HALV_CAD_DESKTOP__' in globalThis)) return
  const preview = (event: Event) => {
    if (!(event instanceof CustomEvent) || event.defaultPrevented) return
    const { sessionId, path } = event.detail ?? {}
    if (typeof sessionId !== 'string' || typeof path !== 'string' || !path) return
    if (event.type === 'halv-cad-preview-pdf' && !/\.pdf$/iu.test(path)) return
    const session = Object.values(ctx.sessions.list.getSnapshot().byId).find(row => row.id === sessionId)
    if (!session || !session.retainedBy.mainView) return
    ctx.sidebarRight.openResourceIn(session.id, sessionFileAddress(session.id, path), { destination: 'sidebar' })
    event.preventDefault()
  }
  ctx.effect(() => {
    const tabs = ctx.sidebarRight.openTabs
    const sessionsWithFiles = () => new Set(tabs.getSnapshot()
      .filter(tab => parseFileAddress(tab.contentId)?.scope === 'session').map(tab => tab.sessionId))
    let previous = sessionsWithFiles()
    const unsubscribe = tabs.subscribe(() => {
      const current = sessionsWithFiles()
      const changed = [...new Set([...previous, ...current])].filter(id => previous.has(id) !== current.has(id))
      previous = current
      for (const sessionId of changed) {
        window.dispatchEvent(new CustomEvent('halv-cad-preview-visibility', { detail: { sessionId, open: current.has(sessionId) } }))
      }
    })
    window.addEventListener('halv-cad-preview-pdf', preview)
    window.addEventListener('halv-cad-preview-upload', preview)
    return () => {
      unsubscribe()
      window.removeEventListener('halv-cad-preview-pdf', preview)
      window.removeEventListener('halv-cad-preview-upload', preview)
    }
  }, 'open-in-app: desktop drawing preview')
}

/** Read through the owning Session before handing original CAD bytes to Desktop. */
export function cadFileActions(ctx: Context, sessionId: SessionId) {
  const desktop = (window as Window & { dshDesktop?: { fileActions?: Pick<DesktopFileActions, 'openCad'> } }).dshDesktop?.fileActions
  return {
    supports: (path: string) => desktop !== undefined && /\.(dxf|dwg)$/i.test(path),
    async reveal(path: string): Promise<OpenInAppOutcome> {
      if (desktop === undefined) throw new Error('请在 HALV CAD 桌面端保存图纸')
      const result = await ctx.remote.workspaceFiles.readBytes(sessionId, path, {}, AbortSignal.timeout(60_000))
      if (!result.ok) throw new Error('读取图纸失败，请检查会话工作区连接和文件权限')
      const bytes = new Uint8Array(result.value.data)
      if (bytes.byteLength === 0) throw new Error('图纸文件为空，无法保存')
      await desktop.openCad({ name: path.split(/[\\/]/).pop() || 'drawing.dxf', bytes })
      return { kind: 'revealed' }
    },
  }
}
