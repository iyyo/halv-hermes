/** File operations on one drawing revision. */
import { useCallback, useRef, useState } from 'react'
import { DesktopSettingsButton } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import {
  IconDownloadOutlineRegular, IconEyeOutlineRegular, IconFolderOpenOutlineRegular, IconRefreshOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx'
import type { LocalCadApi, LocalCadResult } from './cad-attachments.ts'
import { CadAuditDialog } from './cad-audit-dialog.tsx'

/**
 * @param props Current revision and its session-owned PDF retry state.
 * @returns Download and preview controls that remain independent of PDF generation.
 */
export function DrawingActions({ api, sessionId, drawing, preview, retryPdf, retrying, retryError }: {
  api: LocalCadApi
  sessionId: string
  drawing: LocalCadResult
  retryPdf: () => void
  retrying: boolean
  retryError: string | undefined
  preview?: (() => void) | undefined
}) {
  const { jobId, hasPdf } = drawing
  const hasFeatures = Boolean(drawing.stem || drawing.flange)
  const canRetry = !hasPdf && drawing.canRetryPdf === true
  const [pending, setPending] = useState<string>()
  const [error, setError] = useState<string>()
  const busy = useRef(false)
  const actions = useRef<HTMLDivElement>(null)
  const run = useCallback(async (format: 'folder' | 'dwg' | 'pdf' | 'preview' | 'features') => {
    if (busy.current) return
    busy.current = true
    setPending(format)
    setError(undefined)
    try {
      if (format === 'preview') {
        const path = await api.cadDrawing({ action: 'local-open', sessionId, jobId, format: 'pdf' })
        if (!actions.current) return
        if (typeof path !== 'string' || !/\.pdf$/iu.test(path)) throw new Error('PDF 文件不可用')
        const event = new CustomEvent('halv-cad-preview-pdf', {
          bubbles: true, cancelable: true, detail: { sessionId, path },
        })
        if (actions.current.dispatchEvent(event)) setError('预览面板暂不可用，请稍后重试。')
        return
      }
      const action = format === 'folder' ? 'local-open' : 'local-download'
      await api.cadDrawing({ action, sessionId, jobId, format })
    } catch {
      if (format === 'preview') setError('无法预览 PDF，请检查文件是否已移动或损坏。')
      else if (format === 'folder') setError('无法定位图纸，请检查文件是否已移动。')
      else if (format === 'features') setError('特性清单下载失败，请核对图纸版本和清单文件。')
      else setError(`${format.toUpperCase()} 下载失败，请检查原文件和下载目录。`)
    } finally {
      busy.current = false
      setPending(undefined)
    }
  }, [api, sessionId, jobId])
  const previewPdf = useCallback(() => { void run('preview') }, [run])
  const downloadPdf = useCallback(() => { void run('pdf') }, [run])
  const downloadDwg = useCallback(() => { void run('dwg') }, [run])
  const downloadFeatures = useCallback(() => { void run('features') }, [run])
  const openFolder = useCallback(() => { void run('folder') }, [run])
  return <>
    <div className="halv-cad-result-actions" ref={actions}>
      {canRetry && <DesktopSettingsButton disabled={retrying} onClick={retryPdf}>
        {retrying ? <StateDot state="ongoing" size={16} /> : <IconRefreshOutlineRegular size={16} />}
        <span aria-live="polite" aria-atomic="true">{retrying ? '正在生成 PDF' : '重试 PDF'}</span>
      </DesktopSettingsButton>}
      {hasPdf && <>
        <DesktopSettingsButton disabled={!!pending} onClick={preview ?? previewPdf}>
          <IconEyeOutlineRegular size={16} />
          {pending === 'preview' ? '正在打开' : '预览 PDF'}
        </DesktopSettingsButton>
        <DesktopSettingsButton disabled={!!pending} onClick={downloadPdf}>
          <IconDownloadOutlineRegular size={16} />
          {pending === 'pdf' ? '正在下载 PDF' : '下载 PDF'}
        </DesktopSettingsButton>
      </>}
      <DesktopSettingsButton disabled={!!pending} onClick={downloadDwg}>
        <IconDownloadOutlineRegular size={16} />
        {pending === 'dwg' ? '正在下载 DWG' : '下载 DWG 源文件'}
      </DesktopSettingsButton>
      {hasFeatures && drawing.hasAudit === true &&
        <CadAuditDialog key={sessionId + '/' + jobId} api={api} sessionId={sessionId} jobId={jobId} />}
      {hasFeatures && <DesktopSettingsButton disabled={!!pending} onClick={downloadFeatures}>
        <IconDownloadOutlineRegular size={16} />
        {pending === 'features' ? '正在下载清单' : '下载特性清单'}
      </DesktopSettingsButton>}
      <DesktopSettingsButton disabled={!!pending} onClick={openFolder}>
        <IconFolderOpenOutlineRegular size={16} />
        {pending === 'folder' ? '正在定位' : '打开所在文件夹'}
      </DesktopSettingsButton>
    </div>
    {canRetry && retryError && <p className={fields.invalid} role="alert">{retryError}</p>}
    {error && <p className={fields.invalid} role="alert">{error}</p>}
  </>
}
