/** Session-scoped status of the chat drawing operation. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { DesktopButton, DesktopSettingsButton } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import {
  IconChevronUpOutlineRegular, IconChevronDownOutlineRegular, IconDownloadOutlineRegular,
  IconEyeOutlineRegular, IconFolderOpenOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx'
import { useCadAttachments, useChatHost } from './cad-attachments.ts'
type DrawingEvent = { sessionId: string; jobId: string; type: string; text?: string; hasPdf?: boolean }
export type LocalCadApi = {
  cadDrawing(request: unknown): Promise<unknown>
  cadDrawingSubscribe?(listener: (event: DrawingEvent) => void): () => void
}
export type LocalCadResult = { jobId: string; summary: string; hasPdf: boolean }

function isLocalCadResult(value: unknown): value is LocalCadResult {
  return typeof value === 'object' && value !== null && 'jobId' in value && typeof value.jobId === 'string' &&
    'summary' in value && typeof value.summary === 'string' && 'hasPdf' in value && typeof value.hasPdf === 'boolean'
}

function DrawingActions({ api, sessionId, jobId, hasPdf, preview }: {
  api: LocalCadApi
  sessionId: string
  jobId: string
  hasPdf: boolean
  preview?: (() => void) | undefined
}) {
  const [pending, setPending] = useState<string>()
  const [error, setError] = useState<string>()
  const busy = useRef(false)
  const actions = useRef<HTMLDivElement>(null)
  const run = useCallback(async (format: 'folder' | 'dwg' | 'pdf' | 'preview') => {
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
  }, [api, sessionId, jobId])
  const previewPdf = useCallback(() => { void run('preview') }, [run])
  const downloadPdf = useCallback(() => { void run('pdf') }, [run])
  const downloadDwg = useCallback(() => { void run('dwg') }, [run])
  const openFolder = useCallback(() => { void run('folder') }, [run])
  return <>
    <div className="halv-cad-result-actions" ref={actions}>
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
      <DesktopSettingsButton disabled={!!pending} onClick={openFolder}>
        <IconFolderOpenOutlineRegular size={16} />
        {pending === 'folder' ? '正在定位' : '打开所在文件夹'}
      </DesktopSettingsButton>
    </div>
    {error && <p role="alert">{error}</p>}
  </>
}

/** Display live drawing updates alongside the active conversation composer. */
type StatusProps = { sessionId: string; conversation?: HTMLElement | undefined }
function LocalCadStatus({ sessionId, conversation }: StatusProps) {
  const api = (window as Window & { dshDesktop?: LocalCadApi }).dshDesktop
  const host = useChatHost(conversation)
  const history = useCadAttachments(api, sessionId, host)
  const { refresh } = history
  const [status, setStatus] = useState<string>()
  const [complete, setComplete] = useState<LocalCadResult>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    let active = true
    let eventObserved = false
    const unsubscribe = api?.cadDrawingSubscribe?.((event) => {
      if (event.sessionId !== sessionId || (event.type !== 'local-progress' && event.type !== 'local-completed')) return
      eventObserved = true
      if (event.type === 'local-completed') refresh()
      setStatus(event.type === 'local-progress' ? event.text : undefined)
      setComplete(event.type === 'local-completed'
        ? { jobId: event.jobId, summary: event.text ?? '图纸已生成', hasPdf: event.hasPdf === true } : undefined)
      setError(undefined)
    })
    if (!host) void api?.cadDrawing({ action: 'local-result', sessionId }).then((result) => {
      if (!active || eventObserved || result === undefined) return
      if (!isLocalCadResult(result)) throw new Error('本机图纸结果记录无效。')
      setComplete(result)
      setError(undefined)
    }).catch((loadError: unknown) => {
      if (!active || eventObserved) return
      setError(loadError instanceof Error ? loadError.message : String(loadError))
    })
    return () => { active = false; unsubscribe?.() }
  }, [api, sessionId, host, refresh])
  const { current, index, count, step, show } = history
  const previous = useCallback(() => { step(-1) }, [step])
  const next = useCallback(() => { step(1) }, [step])
  const showOriginal = useCallback(() => { show(true) }, [show])
  const showDrawing = useCallback(() => { show(false) }, [show])
  const drawing = current ? current.drawing : complete
  const message = status ?? drawing?.summary
  const name = current?.upload?.name ?? current?.drawing?.name
  const issue = error ?? history.error
  return message || issue || current ? <div className="halv-cad-result">
    {current && (count > 1 || current.upload) && <div className="halv-cad-attachments">
      {count > 1 && <>
        <DesktopButton type="button" disabled={index === 0} onClick={previous} aria-label="上一个附件" title="上一个附件">
          <IconChevronUpOutlineRegular size={16} />
        </DesktopButton>
        <span aria-live="polite">{index + 1} / {count}</span>
        <DesktopButton type="button" disabled={index === count - 1} onClick={next} aria-label="下一个附件" title="下一个附件">
          <IconChevronDownOutlineRegular size={16} />
        </DesktopButton>
      </>}
      <strong title={name}>{current.turn !== undefined && '第 ' + String(current.turn) + ' 轮 · '}{name}</strong>
      {current.upload && <DesktopSettingsButton onClick={showOriginal}>查看原件</DesktopSettingsButton>}
    </div>}
    {message && (status || !current?.upload && count === 1 || message !== current?.drawing?.name)
      && <p role="status">{message}</p>}
    {api && drawing && <DrawingActions key={drawing.jobId} api={api} sessionId={sessionId}
      jobId={drawing.jobId} hasPdf={drawing.hasPdf} preview={current ? showDrawing : undefined} />}
    {issue && <p role="alert">{issue}</p>}
  </div> : null
}

/** Keep completed files and in-flight open feedback scoped to one conversation. */
export function LocalCadProgress(props: StatusProps) {
  return <LocalCadStatus key={props.sessionId} {...props} />
}
