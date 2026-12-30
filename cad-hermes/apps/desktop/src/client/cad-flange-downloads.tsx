import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import form from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/SettingsForm.module.css'
import { IconDownloadOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx'
import { useCallback, useState } from 'react'
import type { LocalCadApi } from './cad-local-progress.tsx'

/** Keep download progress and errors tied to the requested revision. */
export function useFlangeDownloads(api: LocalCadApi, sessionId: string, jobId: string) {
  const [downloadFormat, setDownloadFormat] = useState<'dwg' | 'pdf' | 'features'>()
  const downloading = Boolean(downloadFormat)
  const [failedDownload, setFailedDownload] = useState<string>()
  const download = useCallback(async (format: 'dwg' | 'pdf' | 'features') => {
    setFailedDownload(undefined)
    setDownloadFormat(format)
    try {
      await api.cadDrawing({ action: 'local-download', sessionId, jobId, format })
    } catch {
      setFailedDownload(jobId)
    } finally {
      setDownloadFormat(undefined)
    }
  }, [api, jobId, sessionId])
  const downloadDwg = useCallback(() => { void download('dwg') }, [download])
  const downloadPdf = useCallback(() => { void download('pdf') }, [download])
  const downloadFeatures = useCallback(() => { void download('features') }, [download])
  return { downloading, downloadFormat, failedDownload, downloadDwg, downloadPdf, downloadFeatures }
}

/** Additional formats and failure feedback for the active revision. */
export function FlangeDownloads({ downloads, current }: {
  downloads: ReturnType<typeof useFlangeDownloads>
  current: { jobId: string; hasPdf?: boolean | undefined }
}) {
  const { downloading, downloadFormat, failedDownload, downloadPdf, downloadFeatures } = downloads
  return <>
    <div className={form.footer}>
      {current.hasPdf && <Button size="sm" icon={<IconDownloadOutlineRegular size={14} />}
        disabled={downloading} onClick={downloadPdf}>
        {downloadFormat === 'pdf' ? '正在下载' : '下载 PDF'}
      </Button>}
      <Button size="sm" icon={<IconDownloadOutlineRegular size={14} />} disabled={downloading} onClick={downloadFeatures}>
        {downloadFormat === 'features' ? '正在下载' : '下载特性清单'}
      </Button>
    </div>
    {failedDownload === current.jobId && <p role="alert" className={form.failed}>下载失败，请检查原文件和下载目录。</p>}
  </>
}
