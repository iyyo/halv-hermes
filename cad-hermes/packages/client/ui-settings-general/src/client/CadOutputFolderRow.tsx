import { useCallback, useEffect, useState } from 'react'
import { DesktopSettingsButton } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import css from './CadOutputFolderRow.module.css'

interface FolderStatus {
  path: string
  isDefault: boolean
  error?: string
}

export interface CadOutputFolderInjected {
  requestFolder: (request: { action: 'output-folder-get' | 'output-folder-pick' | 'output-folder-reset' }) => Promise<FolderStatus>
}

/** Main owns the current path and the native picker, including cancellation. */
export function CadOutputFolderRow({ requestFolder }: PropsRuntime<'settings.general.item'> & InjectFace<CadOutputFolderInjected>) {
  const [folder, setFolder] = useState<FolderStatus>()
  const [busy, setBusy] = useState(true)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    void requestFolder({ action: 'output-folder-get' }).then((result) => {
      if (active) setFolder(result)
    }).catch(() => {
      if (active) setFailed(true)
    }).finally(() => {
      if (active) setBusy(false)
    })
    return () => { active = false }
  }, [requestFolder])

  const change = useCallback(async (action: 'output-folder-pick' | 'output-folder-reset') => {
    setBusy(true)
    setFailed(false)
    try {
      setFolder(await requestFolder({ action }))
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }, [requestFolder])
  const reset = useCallback(() => { void change('output-folder-reset') }, [change])
  const pick = useCallback(() => { void change('output-folder-pick') }, [change])

  const error = failed ? '无法读取或保存图纸位置，请重试。' : folder?.error
  return <div className={css.row} aria-busy={busy}>
    <div className={css.details}>
      <div>图纸保存位置</div>
      <div className={css.path} title={folder?.path} aria-live="polite">{folder?.path ?? (busy ? '正在读取…' : '')}</div>
      {error && <div className={css.error} role="alert">{error}</div>}
    </div>
    <div className={css.actions}>
      {folder && !folder.isDefault && <DesktopSettingsButton disabled={busy} onClick={reset}>恢复默认</DesktopSettingsButton>}
      <DesktopSettingsButton disabled={busy} onClick={pick}>选择文件夹</DesktopSettingsButton>
    </div>
  </div>
}
