/** Session-scoped status of the chat drawing operation. */
import { useEffect, useRef, useState } from 'react'
import { DesktopSettingsButton } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import { IconDownloadOutlineRegular, IconEyeOutlineRegular, IconFolderOpenOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx'
type LocalCadApi = {
  cadDrawing(request: unknown): Promise<unknown>
  cadDrawingSubscribe?(listener: (event: { sessionId: string; jobId: string; type: string; text?: string; hasPdf?: boolean }) => void): () => void
}
type LocalCadResult = { jobId: string; summary: string; hasPdf: boolean }

function isLocalCadResult(value: unknown): value is LocalCadResult {
  return typeof value === 'object' && value !== null && 'jobId' in value && typeof value.jobId === 'string' &&
    'summary' in value && typeof value.summary === 'string' && 'hasPdf' in value && typeof value.hasPdf === 'boolean'
}

function DrawingActions({ api, sessionId, jobId, hasPdf }: {
  api: LocalCadApi; sessionId: string; jobId: string; hasPdf: boolean
}) {
  const [pending, setPending] = useState<string>()
  const [error, setError] = useState<string>()
  const busy = useRef(false)
  const actions = useRef<HTMLDivElement>(null)
  async function run(format: 'folder' | 'dwg' | 'pdf' | 'preview') {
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
      else setError(`${format.toUpperCase()} 下载失败，请检查原文件和下载目录。`)
    } finally {
      busy.current = false
      setPending(undefined)
    }
  }
  return <>
    <div className="halv-cad-result-actions" ref={actions}>
      {hasPdf && <>
        <DesktopSettingsButton disabled={!!pending} onClick={() => void run('preview')}>
          <IconEyeOutlineRegular size={16} />
          {pending === 'preview' ? '正在打开' : '预览 PDF'}
        </DesktopSettingsButton>
        <DesktopSettingsButton disabled={!!pending} onClick={() => void run('pdf')}>
          <IconDownloadOutlineRegular size={16} />
          {pending === 'pdf' ? '正在下载 PDF' : '下载 PDF'}
        </DesktopSettingsButton>
      </>}
      <DesktopSettingsButton disabled={!!pending} onClick={() => void run('dwg')}>
        <IconDownloadOutlineRegular size={16} />
        {pending === 'dwg' ? '正在下载 DWG' : '下载 DWG 源文件'}
      </DesktopSettingsButton>
      <DesktopSettingsButton disabled={!!pending} onClick={() => void run('folder')}>
        <IconFolderOpenOutlineRegular size={16} />
        {pending === 'folder' ? '正在定位' : '打开所在文件夹'}
      </DesktopSettingsButton>
    </div>
    {error && <p role="alert">{error}</p>}
  </>
}

/** Display live drawing updates alongside the active conversation composer. */
function LocalCadStatus({ sessionId }: { sessionId: string }) {
  const api = (window as Window & { dshDesktop?: LocalCadApi }).dshDesktop
  const [status, setStatus] = useState<string>()
  const [complete, setComplete] = useState<LocalCadResult>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    let active = true
    let eventObserved = false
    const unsubscribe = api?.cadDrawingSubscribe?.(event => {
      if (event.sessionId !== sessionId || (event.type !== 'local-progress' && event.type !== 'local-completed')) return
      eventObserved = true
      setStatus(event.type === 'local-progress' ? event.text : undefined)
      setComplete(event.type === 'local-completed'
        ? { jobId: event.jobId, summary: event.text ?? '图纸已生成', hasPdf: event.hasPdf === true } : undefined)
      setError(undefined)
    })
    void api?.cadDrawing({ action: 'local-result', sessionId }).then(result => {
      if (!active || eventObserved || result === undefined) return
      if (!isLocalCadResult(result)) throw new Error('本机图纸结果记录无效。')
      setComplete(result)
      setError(undefined)
    }).catch(loadError => {
      if (!active || eventObserved) return
      setError(loadError instanceof Error ? loadError.message : String(loadError))
    })
    return () => { active = false; unsubscribe?.() }
  }, [api, sessionId])
  const message = complete?.summary ?? status
  return message || error ? <div className="halv-cad-result">
    {message && <p role="status">{message}</p>}
    {api && complete && <DrawingActions key={complete.jobId} api={api} sessionId={sessionId}
      jobId={complete.jobId} hasPdf={complete.hasPdf} />}
    {error && <p role="alert">{error}</p>}
  </div> : null
}

/** Keep completed files and in-flight open feedback scoped to one conversation. */
export function LocalCadProgress({ sessionId }: { sessionId: string }) {
  return <LocalCadStatus key={sessionId} sessionId={sessionId} />
}
