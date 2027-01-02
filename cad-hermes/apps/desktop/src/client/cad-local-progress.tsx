/** Session-scoped status of the chat drawing operation. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { DesktopSettingsButton } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { AttachmentNavigation, DrawingActions, SourceActions } from './cad-local-actions.tsx'
import { BalloonWorkspace } from './cad-balloon-workspace.tsx'
import {
  balloonUpload, isLocalCadResult, sourcePhotoName, useCadAttachments, useChatHost, type LocalCadApi, type LocalCadResult,
} from './cad-attachments.ts'
import { drawingFailure } from './cad-drawing-failure.ts'
import { LocalStages } from './cad-local-stages.tsx'
import { trackLocalJobs, type LocalEvent, type Progress } from './cad-local-jobs.ts'
import { Redraw, useRedraw } from './cad-redraw.tsx'
import { FlangeWorkspace } from './cad-flange-workspace.tsx'
import { StemEdit } from './cad-stem-edit.tsx'
import { StemChanges } from './cad-stem-changes.tsx'
import { StemInspection } from './cad-stem-inspection.tsx'
import { CadDisclosure } from './cad-restore-review-controls.tsx'
import { useCadWorkbench } from './cad-workbench.tsx'

export type { LocalCadApi, LocalCadResult } from './cad-attachments.ts'

type PdfRetry = { pending: true } | { error: string } | { summary: string }

/** Display live drawing updates alongside the active conversation composer. */
type StatusProps = {
  sessionId: string
  conversation?: HTMLElement | undefined
  jobs?: ReturnType<typeof trackLocalJobs>
  workbench?: boolean
}
function LocalCadStatus({ sessionId, conversation, jobs, workbench = false }: StatusProps) {
  const layout = useCadWorkbench()
  const activate = layout?.activate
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
      activate?.()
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
      activate?.()
      tracker?.restoreResult(sessionId, result.jobId)
      setComplete(result)
      setError(undefined)
    }).catch((loadError: unknown) => {
      if (!active || eventObserved.current) return
      setError(drawingFailure(loadError, '读取图纸记录失败，请重新打开会话。'))
    })
    return () => { active = false; unsubscribe?.(); local?.close() }
  }, [api, sessionId, host, refresh, accept, jobs, activate])
  const { current, index, count, step, show } = history
  const showOriginal = useCallback(() => { show(true) }, [show])
  const showDrawing = useCallback(() => { show(false) }, [show])
  const autoPreviewed = useRef<string | undefined>(undefined)
  const autoPreviewId = workbench && layout?.active !== false && !progress && current?.drawing?.hasPdf ? current.drawing.jobId : undefined
  useEffect(() => {
    if (!autoPreviewId || autoPreviewed.current === autoPreviewId) return
    autoPreviewed.current = autoPreviewId
    show(false, true)
  }, [autoPreviewId, show])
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
  const workspace = api && drawing?.flange && <FlangeWorkspace key={'view-' + drawing.flange.drawingId}
    api={api} sessionId={sessionId} initial={drawing} versions={history.versions} status={status} />
  const stem = api && drawing?.stem && <StemEdit key={'stem-' + drawing.jobId} api={api} sessionId={sessionId}
    jobId={drawing.jobId} recipe={drawing.stem.recipe} busy={Boolean(status)} status={status} />
  const visibleResult = (drawing || current || inspecting) && !progress
  const attachment = current && !awaitingHistory && (workbench || count > 1 || current.upload) ? current : undefined
  const upload = attachment?.upload
  const preview = upload?.imageSource === 'preview'
  const photoPreview = preview && sourcePhotoName.test(upload.name)
  const single = layout?.active === false
  const original = single && history.originals.length > 1 ? undefined : balloonUpload(upload)
  const choices = original || (!single && photoPreview) || drawing?.stem || drawing?.flange || awaitingHistory
    ? [] : history.originals
  const title = attachment && <strong className={fields.label} title={name}>
    {!workbench && attachment.turn !== undefined && '第 ' + String(attachment.turn) + ' 轮 · '}{name}
  </strong>
  const navigation = attachment && (attachment.upload || count > 1) && <>
    {attachment.upload && !preview && <DesktopSettingsButton onClick={showOriginal}>查看原件</DesktopSettingsButton>}
    {count > 1 && <AttachmentNavigation index={index} count={count} step={step} />}
  </>
  const summary = !progress && message && (!current?.upload && count === 1 || message !== current?.drawing?.name)
    && <div className={workbench ? fields.hint : fields.label} role="status">{message}</div>
  const changes = !progress && drawing?.stem?.parentId && !awaitingHistory && <StemChanges key={'changes-' + drawing.jobId}
    current={drawing.stem} versions={history.versions} compact={workbench} />
  const result = <>
    {workbench ? <>
      {(title || summary) && <div className="halv-cad-result-meta">{title}{summary}</div>}
      {navigation && <div className="halv-cad-attachments">{navigation}</div>}
    </> : <>
      {attachment && <div className="halv-cad-attachments">{title}{navigation}</div>}
      {summary}
    </>}
    {workspace}
    {inspection}
    {api && <SourceActions api={api} sessionId={sessionId} upload={original} choices={choices}
      host={host} photoPreview={photoPreview} label={attachment?.displayName}
      hasModel={Boolean(drawing?.stem || drawing?.flange)} />}
    {api && (inspected?.stem || inspected?.flange) &&
      <BalloonWorkspace key={'balloons-' + inspected.jobId} api={api} sessionId={sessionId}
        jobId={inspected.jobId} onOpenChange={changeInspection} />}
    {!workbench && changes}
    {!progress && api && drawing && <DrawingActions key={drawing.jobId} api={api} sessionId={sessionId}
      drawing={drawing} retryPdf={retryPdf} retrying={retrying}
      retryError={retry && 'error' in retry ? retry.error : undefined}
      compact={workbench} hasSourceAction={Boolean(original || photoPreview || choices.length)}
      preview={current?.drawing?.hasPdf && !awaitingHistory ? showDrawing : undefined} />}
    {stem}
    {workbench && changes}
  </>
  return <>
    {(progress || failure || error || history.error || history.readingOriginal) && <div className="halv-cad-result"
      data-halv-drawing-busy={Boolean(progress) || undefined}>
      {progress ? <LocalStages key={progress.jobId} {...progress} /> : <>
        {history.readingOriginal && <div role="status" className={fields.head}>
          <StateDot state="ongoing" size={16} />
          <span className={fields.label}>正在读取原附件</span>
        </div>}
        {failure && <Redraw key={failure.id} failure={failure} redraw={redraw} hasDrawing={!!drawing} />}
        {error && <p className={fields.invalid} role="alert">{error}</p>}
        {history.error && <p className={fields.invalid} role="alert">{history.error}</p>}
      </>}
    </div>}
    {(drawing || current || inspecting) && <div hidden={Boolean(progress)} data-halv-drawing-result={Boolean(visibleResult) || undefined}>
      {workbench ? <div className="halv-cad-result halv-cad-workbench-result">{result}</div>
        : <CadDisclosure title="图纸与附件" bodyClassName="halv-cad-result">{result}</CadDisclosure>}
    </div>}
  </>
}

/** Keep completed files and in-flight open feedback scoped to one conversation. */
export function LocalCadProgress(props: StatusProps) {
  return <LocalCadStatus key={props.sessionId} {...props} />
}
