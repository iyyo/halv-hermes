/** Session-scoped status of the chat drawing operation. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { DesktopSettingsButton } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import {
  IconChevronUpOutlineRegular, IconChevronDownOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx'
import { DrawingActions } from './cad-local-actions.tsx'
import { isLocalCadResult, useCadAttachments, useChatHost, type LocalCadApi, type LocalCadResult } from './cad-attachments.ts'
import { drawingFailure } from './cad-drawing-failure.ts'
import { LocalStages } from './cad-local-stages.tsx'
import { trackLocalJobs, type LocalEvent, type Progress } from './cad-local-jobs.ts'
import { Redraw, useRedraw } from './cad-redraw.tsx'
import { FlangeWorkspace } from './cad-flange-workspace.tsx'
import { StemEdit } from './cad-stem-edit.tsx'
import { StemChanges } from './cad-stem-changes.tsx'
import { StemInspection } from './cad-stem-inspection.tsx'

export type { LocalCadApi, LocalCadResult } from './cad-attachments.ts'

type PdfRetry = { pending: true } | { error: string } | { summary: string }

/** Display live drawing updates alongside the active conversation composer. */
type StatusProps = { sessionId: string; conversation?: HTMLElement | undefined; jobs?: ReturnType<typeof trackLocalJobs> }
function LocalCadStatus({ sessionId, conversation, jobs }: StatusProps) {
  const api = (window as Window & { dshDesktop?: LocalCadApi }).dshDesktop
  const host = useChatHost(conversation)
  const history = useCadAttachments(api, sessionId, host)
  const { refresh } = history
  const { progress, accept, failure, redraw } = useRedraw(api, sessionId)
  const status = progress?.action
  const [complete, setComplete] = useState<LocalCadResult>()
  const [retries, setRetries] = useState(() => new Map<string, PdfRetry>())
  const pendingPdf = useRef(new Set<string>())
  const [inspecting, setInspecting] = useState<LocalCadResult>()
  const [error, setError] = useState<string>()
  const eventObserved = useRef(false)
  useEffect(() => {
    let active = true
    const local = !jobs && api ? trackLocalJobs(api) : undefined
    const receive = (event: LocalEvent, stage: Progress | undefined) => {
      if (!active) return
      accept(event, stage)
      eventObserved.current = true
      if (event.type === 'local-completed') {
        refresh(event.jobId)
        setComplete({ jobId: event.jobId, summary: event.text ?? '图纸已生成', hasPdf: event.hasPdf === true,
          ...(event.canRetryPdf === true && { canRetryPdf: true }),
          ...(event.hasAudit === true && { hasAudit: true }),
          ...(event.draftOwner && { draftOwner: event.draftOwner }),
          ...(event.focusGroupId && { focusGroupId: event.focusGroupId }),
          ...(event.flange && { flange: event.flange }), ...(event.stem && { stem: event.stem }) })
      }
      setError(undefined)
    }
    const tracker = jobs ?? local
    const unsubscribe = tracker?.subscribe(sessionId, receive)
    if (!host && !eventObserved.current) void api?.cadDrawing({ action: 'local-result', sessionId }).then((result) => {
      if (!active || eventObserved.current || result === undefined) return
      if (!isLocalCadResult(result)) throw new Error('本机图纸结果记录无效。')
      tracker?.restoreResult(sessionId, result.jobId)
      setComplete(result)
      setError(undefined)
    }).catch((loadError: unknown) => {
      if (!active || eventObserved.current) return
      setError(drawingFailure(loadError, '读取图纸记录失败，请重新打开会话。'))
    })
    return () => { active = false; unsubscribe?.(); local?.close() }
  }, [api, sessionId, host, refresh, accept, jobs])
  const { current, index, count, step, show } = history
  const previous = useCallback(() => { step(-1) }, [step])
  const next = useCallback(() => { step(1) }, [step])
  const showOriginal = useCallback(() => { show(true) }, [show])
  const showDrawing = useCallback(() => { show(false) }, [show])
  const awaitingHistory = complete && history.awaiting === complete.jobId
  const source = current && !awaitingHistory ? current.drawing : complete
  const retry = source && !source.hasPdf && source.canRetryPdf === true ? retries.get(source.jobId) : undefined
  // A successful export can precede the refreshed history entry.
  const drawing = source && retry && 'summary' in retry
    ? { ...source, hasPdf: true, canRetryPdf: false, summary: retry.summary }
    : source
  const exportPdf = useCallback(async () => {
    if (!api || !drawing || drawing.hasPdf || drawing.canRetryPdf !== true) return
    const { jobId } = drawing
    if (pendingPdf.current.has(jobId)) return
    pendingPdf.current.add(jobId)
    const update = (state: PdfRetry) => { setRetries(previous => new Map(previous).set(jobId, state)) }
    update({ pending: true })
    try {
      const result = await api.cadDrawing({ action: 'local-retry-pdf', sessionId, jobId })
      if (!isLocalCadResult(result) || result.jobId !== jobId || !result.hasPdf) throw new Error('PDF 生成失败，请重试。')
      const { summary } = result
      update({ summary })
      setComplete(previous => previous?.jobId === jobId ? { ...previous, summary, hasPdf: true, canRetryPdf: false } : previous)
      refresh()
    } catch (cause) {
      update({ error: drawingFailure(cause, 'PDF 生成失败，请重试。') })
    } finally {
      pendingPdf.current.delete(jobId)
    }
  }, [api, drawing, sessionId, refresh])
  const retryPdf = useCallback(() => { void exportPdf() }, [exportPdf])
  // Keep nested measurements bound to the version opened, even when progress replaces the result.
  const inspected = inspecting ?? (status ? undefined : drawing)
  const changeInspection = useCallback((open: boolean) => {
    setInspecting(open ? inspected : undefined)
  }, [inspected])
  const inspection = api && inspected?.stem && <span key={'inspection-' + inspected.jobId}
    hidden={Boolean(status) || inspected.jobId !== drawing?.jobId}>
    <StemInspection api={api} sessionId={sessionId} jobId={inspected.jobId} stem={inspected.stem}
      onOpenChange={changeInspection} />
  </span>
  const retrying = !!retry && 'pending' in retry
  const message = retrying ? drawing?.summary.replace(' PDF 导出失败，已保留 DWG。', '') : drawing?.summary
  const name = current?.drawing?.name ?? current?.displayName
  const issue = failure ?? error ?? history.error
  const workspace = api && drawing?.flange && <FlangeWorkspace key={'view-' + drawing.flange.drawingId}
    api={api} sessionId={sessionId} initial={drawing} versions={history.versions} status={status} />
  const stem = api && drawing?.stem && <StemEdit key={'stem-' + drawing.jobId} api={api} sessionId={sessionId}
    jobId={drawing.jobId} recipe={drawing.stem.recipe} busy={Boolean(status)} status={status} />
  if (progress) return <div className="halv-cad-result">
    <LocalStages key={progress.jobId} {...progress} />
    {workspace}
    {inspection}
    {stem}
  </div>
  return message || issue || current || inspecting || history.readingOriginal ? <div className="halv-cad-result">
    {history.readingOriginal && <div role="status" className={fields.head}>
      <StateDot state="ongoing" size={16} />
      <span className={fields.label}>正在读取原附件</span>
    </div>}
    {failure && <Redraw key={failure.id} failure={failure} redraw={redraw} hasDrawing={!!drawing} />}
    {error && <p className={fields.invalid} role="alert">{error}{drawing && ' 下方为此前生成的图纸。'}</p>}
    {current && !awaitingHistory && (count > 1 || current.upload) && <div className="halv-cad-attachments">
      {count > 1 && <>
        <Button size="sm" disabled={index === 0} onClick={previous} aria-label="上一个附件" title="上一个附件">
          <IconChevronUpOutlineRegular size={16} />
        </Button>
        <span className={fields.hint} aria-live="polite">{index + 1} / {count}</span>
        <Button size="sm" disabled={index === count - 1} onClick={next} aria-label="下一个附件" title="下一个附件">
          <IconChevronDownOutlineRegular size={16} />
        </Button>
      </>}
      <strong className={fields.label} title={name}>{current.turn !== undefined && '第 ' + String(current.turn) + ' 轮 · '}{name}</strong>
      {current.upload && <DesktopSettingsButton onClick={showOriginal}>查看原件</DesktopSettingsButton>}
    </div>}
    {message && (!current?.upload && count === 1 || message !== current?.drawing?.name)
      && <div className={fields.label} role="status">{message}</div>}
    {workspace}
    {inspection}
    {drawing?.stem?.parentId && !awaitingHistory && <StemChanges key={'changes-' + drawing.jobId}
      current={drawing.stem} versions={history.versions} />}
    {api && drawing && <DrawingActions key={drawing.jobId} api={api} sessionId={sessionId}
      drawing={drawing} retryPdf={retryPdf} retrying={retrying}
      retryError={retry && 'error' in retry ? retry.error : undefined}
      preview={current?.drawing?.hasPdf && !awaitingHistory ? showDrawing : undefined} />}
    {stem}
    {history.error && <p className={fields.invalid} role="alert">{history.error}</p>}
  </div> : null
}

/** Keep completed files and in-flight open feedback scoped to one conversation. */
export function LocalCadProgress(props: StatusProps) {
  return <LocalCadStatus key={props.sessionId} {...props} />
}
