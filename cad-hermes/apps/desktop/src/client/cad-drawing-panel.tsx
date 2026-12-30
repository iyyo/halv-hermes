/** Mount the desktop drawing controls beside the production session composer. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import card from '@deepseek-ai/dsh-client-ui-primitives/src/client/HoverCard.module.css'
import confirmation from '@deepseek-ai/dsh-client-ui-primitives/src/client/RiskConfirmation.module.css'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { DrawingForm } from './cad-drawing-form.tsx'
import { CadSaveButton, CadSaveCheck } from './cad-save-check.tsx'
import { CadDisclosure } from './cad-restore-review-controls.tsx'
import './cad-drawing-panel.css'
import { CadDrawingCard, drawingCopy } from './CadDrawingCard.tsx'
import { drawingIsTerminal, type DrawingSnapshot } from '../cad-drawing-events.ts'
import type { LocalCadApi } from './cad-attachments.ts'
import { useDrawingHistory, type DrawingView } from './use-drawing-history.ts'
import { DraftRetry, NativeConnection, stages } from './cad-drawing-native.tsx'
import { LocalCadProgress } from './cad-local-progress.tsx'
import { trackLocalJobs } from './cad-local-jobs.ts'
import { CadRestoreReview } from './cad-restore-review.tsx'
import { CadPrecisionReview } from './cad-precision-review.tsx'

type HistoryProps = { api: LocalCadApi; sessionId: string }
type Command = (action: 'cancel' | 'retry' | 'retry-draft' | 'save' | 'reveal', jobId: string) => Promise<void>
const desktop = (window as Window & { dshDesktop?: LocalCadApi }).dshDesktop

function FlangeHistory({ api, sessionId }: HistoryProps) {
  const [zh, setZh] = useState(() => document.documentElement.lang.startsWith('zh'))
  const copy = useMemo(() => drawingCopy(zh), [zh])
  useEffect(() => {
    const update = () => { setZh(document.documentElement.lang.startsWith('zh')) }
    const observer = new MutationObserver(update)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
    update()
    return () => { observer.disconnect() }
  }, [])
  const { views, ready, native, checkingNative, historyFailure, connect } = useDrawingHistory(api, sessionId)
  const [starting, setStarting] = useState(false)
  const [failure, setFailure] = useState<string>()
  const [editing, setEditing] = useState<DrawingSnapshot>()
  const submitting = useRef<DrawingSnapshot | undefined>(undefined)
  const latestAction = useRef(0)
  useEffect(() => () => {
    latestAction.current++
    submitting.current = undefined
  }, [sessionId])

  const reset = useCallback(() => { setEditing(undefined) }, [])
  const revise = useCallback(async (recipe: Record<string, number | string>) => {
    if (!editing || !ready || submitting.current) return
    submitting.current = editing
    const isCurrent = () => submitting.current === editing
    const actionId = ++latestAction.current
    setStarting(true)
    setFailure(undefined)
    try {
      await api.cadDrawing({ sessionId, action: editing.confirmed ? 'fork' : 'revise',
        jobId: editing.jobId, revision: editing.revision, recipe })
      if (isCurrent()) setEditing(current => current === editing ? undefined : current)
    } catch (error) {
      if (latestAction.current === actionId) setFailure(error instanceof Error ? error.message : String(error))
    } finally {
      if (isCurrent()) {
        submitting.current = undefined
        setStarting(false)
      }
    }
  }, [api, sessionId, editing, ready])
  const command = useCallback<Command>(async (action, jobId) => {
    const actionId = ++latestAction.current
    setFailure(undefined)
    try {
      await api.cadDrawing({ sessionId, action, jobId })
    } catch (error) {
      if (latestAction.current === actionId) setFailure(error instanceof Error ? error.message : String(error))
    }
  }, [api, sessionId])
  if (!views) return historyFailure ? <p className={fields.invalid} role="alert">
    {zh ? '无法读取绘图历史，请检查会话日志' : 'Could not read drawing history. Check the session journal.'} ({historyFailure})
  </p> : null
  if (!views.length) return null
  return <CadDisclosure title={zh ? '历史法兰任务' : 'Flange task history'} bodyClassName="halv-drawing-body">
    <NativeConnection zh={zh} native={native} ready={ready} checking={checkingNative} unavailable={copy.cadUnavailable}
      connect={connect} />
    {failure && <p className={fields.invalid} role="alert">{failure}</p>}
    {editing && <DrawingForm key={`${editing.jobId}:${editing.revision}`} zh={zh} copy={copy}
      editing={editing} ready={ready} starting={starting} reset={reset} submit={revise} />}
    {views.map(view => <HistoryRow key={view.snapshot.jobId} api={api} sessionId={sessionId} view={view}
      ready={ready} starting={starting} zh={zh} copy={copy} command={command} setEditing={setEditing} />)}
  </CadDisclosure>
}

type RowProps = HistoryProps & {
  view: DrawingView
  zh: boolean
  ready: boolean
  starting: boolean
  copy: ReturnType<typeof drawingCopy>
  command: Command
  setEditing: (snapshot: DrawingSnapshot) => void
}

function HistoryRow({ api, sessionId, view, zh, ready, starting, copy, command, setEditing }: RowProps) {
  const { snapshot, cadReady, phase, legacyDraft, saveAvailable } = view
  const { jobId } = snapshot
  const retryDraft = useCallback(() => { void command('retry-draft', jobId) }, [command, jobId])
  const retry = useCallback(() => { void command('retry', jobId) }, [command, jobId])
  const cancel = useCallback(() => { void command('cancel', jobId) }, [command, jobId])
  const reveal = useCallback(() => { void command('reveal', jobId) }, [command, jobId])
  const edit = useCallback(() => { setEditing(snapshot) }, [setEditing, snapshot])
  const actions = useMemo(() => ({
    async confirm(id: string, revision: number) {
      await api.cadDrawing({ sessionId, action: 'confirm', jobId: id, revision })
    },
  }), [api, sessionId])
  return <div>
    {phase === 'reconciling' && snapshot.pendingDraft && <DraftRetry
      zh={zh} ready={ready} cancelled={snapshot.cancellationRequested === true}
      retry={retryDraft} />}
    {snapshot.sourceJobId && <p className={fields.hint}>{zh ? '改版来源' : 'Revised from'} {snapshot.sourceJobId}</p>}
    {phase === 'waiting_confirmation' && snapshot.planning && <p role={snapshot.planning.error ? 'alert' : 'status'}
      className={snapshot.planning.error ? fields.invalid : confirmation.description}>
      {stages(zh)[snapshot.planning.stage]} {snapshot.planning.error}
    </p>}
    {snapshot.message && <p className={confirmation.description}>{snapshot.message}</p>}
    {phase === 'waiting_confirmation' && (!snapshot.planning || snapshot.planning.stage === 'failed' ||
      snapshot.planning.stage === 'binding' || snapshot.planning.stage === 'planning') &&
      <Button size="sm" variant="outline" onClick={retry}>{zh ? '重试规划' : 'Retry planning'}</Button>}
    {phase === 'reconciling' && !snapshot.pendingSave && <p className={confirmation.description} role="status">{legacyDraft
      ? (zh ? '旧任务缺少草稿标识。请检查原图纸，或重新提交尺寸。' : 'This older task has no draft ID. Inspect the drawing or submit a new task.')
      : (zh ? '草稿待核对' : 'Draft needs reconciliation')}</p>}
    {phase === 'cancelled' && <p className={confirmation.description} role="status">{zh ? '任务已取消' : 'Task cancelled'}</p>}
    {snapshot.cancellationRequested && phase !== 'cancelled' && <p className={confirmation.description} role="status">
      {zh ? '核对当前操作结果后取消' : 'Waiting for the current operation before cancelling'}
    </p>}
    {phase !== 'cancelled' && <div className={fields.head}>
      {saveAvailable && (phase === 'saving' || phase === 'failed') && !snapshot.pendingSave &&
        <CadSaveButton jobId={snapshot.jobId} command={command} ready={cadReady} zh={zh} />}
      <Button size="sm" variant="outline" disabled={!ready || starting} onClick={edit}>
        {snapshot.confirmed ? (zh ? '创建改版' : 'Create revision') : (zh ? '补充或修改尺寸' : 'Edit dimensions')}
      </Button>
      {!drawingIsTerminal(phase) && <Button size="sm" variant="outline" disabled={snapshot.cancellationRequested} onClick={cancel}>
        {zh ? '取消任务' : 'Cancel task'}
      </Button>}
    </div>}
    {phase === 'reconciling' && snapshot.pendingSave && <CadSaveCheck key={snapshot.pendingSave.attemptId}
      api={api} sessionId={sessionId} attempt={snapshot.pendingSave} ready={ready}
      timeout={snapshot.reconciliationReason === 'save_timeout'} zh={zh} />}
    {saveAvailable && snapshot.artifactPath && <>
      <p className={confirmation.description}>{snapshot.artifactPath.split(/[/\\]/).at(-1)}</p>
      <Button size="sm" variant="outline" onClick={reveal}>{zh ? '打开所在文件夹' : 'Show in folder'}</Button>
    </>}
    <CadDrawingCard snapshot={snapshot} phase={phase} cadReady={cadReady} confirmationBlocked={snapshot.planning?.stage !== 'ready'}
      copy={copy} actions={actions} />
  </div>
}

if (desktop?.cadDrawing) {
  const api = desktop
  const jobs = trackLocalJobs(api)
  const stylesheet = document.createElement('link')
  stylesheet.rel = 'stylesheet'
  stylesheet.href = '/cad-drawing-panel.css'
  document.head.append(stylesheet)
  const mounted = new Map<HTMLElement, { root: Root; id: string; node: HTMLElement }>()
  // A blank conversation already owns a session ID while the welcome screen is visible.
  const activeConversation = '[data-conversation-content][data-conversation-session][data-content-phase="active"]'
  const refresh = () => {
    for (const [host, { root, id, node }] of mounted) {
      if (host.isConnected && host.matches(activeConversation) && host.dataset.conversationSession === id && node.isConnected) continue
      mounted.delete(host)
      root.unmount()
      node.remove()
    }
    for (const host of document.querySelectorAll<HTMLElement>(activeConversation)) {
      const id = host.dataset.conversationSession
      const seat = host.querySelector('[data-composer-seat]')
      if (!id || !seat || mounted.has(host)) continue
      const node = document.createElement('div')
      node.className = ['halv-cad-dock', card.preview].join(' ')
      seat.prepend(node)
      const root = createRoot(node)
      mounted.set(host, { root, id, node })
      root.render(<>
        <LocalCadProgress sessionId={id} conversation={host} jobs={jobs} />
        <CadRestoreReview sessionId={id} />
        <CadPrecisionReview key={id} sessionId={id} />
        <FlangeHistory api={api} sessionId={id} />
      </>)
    }
  }
  const observer = new MutationObserver(refresh)
  observer.observe(document.body, { childList: true, subtree: true, attributes: true,
    attributeFilter: ['data-conversation-session', 'data-content-phase'] })
  refresh()
  window.addEventListener('pagehide', () => { observer.disconnect(); jobs.close(); stylesheet.remove() }, { once: true })
}
