import type { MessageBoxReturnValue } from 'electron'
import { gt, parse, valid } from 'semver'
import { z } from 'zod'
import { formatDesktopMessage, type DesktopMessages } from './locale.ts'
import type { UpdateDialogOptions } from './update-dialog.ts'

const releaseList = z.object({ code: z.literal(200), data: z.array(z.object({
  version: z.string(), installerUrl: z.string(), sizeBytes: z.number().int().positive(),
})) })

export function selectCadManualUpdate(payload: unknown, origin: URL, installedVersion: string) {
  if (origin.protocol !== 'https:' || !valid(installedVersion)) throw new Error('Invalid CAD update source')
  let latest: { version: string; url: string } | undefined
  for (const release of releaseList.parse(payload).data) {
    const candidate = parse(release.version)
    if (!candidate || candidate.prerelease.length || !gt(candidate, latest?.version ?? installedVersion)) continue
    const url = URL.parse(release.installerUrl)
    if (!url || url.origin !== origin.origin || url.href !== url.origin + url.pathname
      || !/^\/profile\/desktop-installers\/halv-cad-[a-z0-9.-]+\.exe$/i.test(url.pathname)) continue
    latest = { version: candidate.version, url: url.href }
  }
  return latest
}

interface CadManualUpdateOptions {
  origin: URL
  version: string
  messages(): DesktopMessages
  canShow(): boolean
  show(options: UpdateDialogOptions): Promise<MessageBoxReturnValue>
  openDownload(url: string): Promise<void>
}

/** Check the published Windows installers and leave execution to the user. */
export function createCadManualUpdatePrompt(options: CadManualUpdateOptions) {
  let pending: Promise<void> | undefined
  let requested = false

  async function run(): Promise<void> {
    const base = { title: options.messages().updateCheckTitle }
    let release: ReturnType<typeof selectCadManualUpdate>
    try {
      const response = await fetch(new URL('/prod-api/cad/downloads', options.origin), {
        cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) throw new Error(`CAD release list returned HTTP ${response.status}`)
      release = selectCadManualUpdate(await response.json(), options.origin, options.version)
    } catch {
      if (requested && options.canShow()) await options.show({ ...base, type: 'error', message: options.messages().updateCheckFailed })
      return
    }
    if (!options.canShow()) return
    const messages = options.messages()
    if (!release) {
      if (requested) await options.show({ ...base, type: 'info', message: messages.updateCurrent,
        detail: formatDesktopMessage(messages.updateCurrentDetail, { version: options.version }) })
      return
    }
    const choice = await options.show({ ...base, type: 'info',
      message: formatDesktopMessage(messages.updateAvailable, { version: release.version }),
      detail: messages.cadManualUpdateDetail, buttons: [messages.updateDownload, messages.updateLater],
      defaultId: 0, cancelId: 1 })
    if (choice.response !== 0 || !options.canShow()) return
    try { await options.openDownload(release.url) } catch {
      if (options.canShow()) await options.show({ ...base, type: 'error', message: messages.updateDownloadFailed })
    }
  }

  return (manual: boolean): Promise<void> => {
    requested ||= manual
    pending ??= run().finally(() => { pending = undefined; requested = false })
    return pending
  }
}
