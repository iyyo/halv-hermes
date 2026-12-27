/** Mount the desktop drawing controls beside the production session composer. */
import { useEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { DrawingForm } from './cad-drawing-form.tsx'
import { CadDisclosure } from './cad-restore-review-controls.tsx'
import './cad-drawing-panel.css'
import { CadDrawingCard, drawingCopy } from './CadDrawingCard.tsx'
import { drawingIsTerminal, type DrawingSnapshot } from '../cad-drawing-events.ts'
import type { CadNativeStatus } from '../cad-native-status.ts'
import { DraftRetry, NativeConnection, stages } from './cad-drawing-native.tsx'
import { LocalCadProgress } from './cad-local-progress.tsx'
import { CadRestoreReview } from './cad-restore-review.tsx'

type View = { snapshot: DrawingSnapshot; cadReady: boolean; phase: DrawingSnapshot['phase']; legacyDraft?: boolean; saveAvailable?: boolean }
const desktop = (window as Window & { dshDesktop?: { cadDrawing(request: unknown): Promise<unknown> } }).dshDesktop
function FlangeHistory({ sessionId }: { sessionId: string }) {
  const [zh, setZh] = useState(() => document.documentElement.lang.startsWith('zh'))
  const copy = drawingCopy(zh)
  useEffect(() => {
    const update = () => setZh(document.documentElement.lang.startsWith('zh'))
    const observer = new MutationObserver(update)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
    update()
    return () => observer.disconnect()
  }, [])
  const [views, setViews] = useState<View[]>()
  const [ready, setReady] = useState(false)
  const [native, setNative] = useState<CadNativeStatus>()
  const [checkingNative, setCheckingNative] = useState(false)
  const [starting, setStarting] = useState(false)
  const [failure, setFailure] = useState<string>()
  const [historyFailure, setHistoryFailure] = useState<string>()
  const [editing, setEditing] = useState<DrawingSnapshot>()
  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let running = false
    let queued = false
    const refresh = async () => {
      if (running) { queued = true; return }
      clearTimeout(timer)
      running = true
      try {
        const list = await desktop?.cadDrawing({ action: 'list', sessionId }) as View[] | undefined
        if (stopped) return
        if (!list?.length) {
          setViews([])
          setHistoryFailure(undefined)
          return
        }
        const status = await desktop?.cadDrawing({ action: 'status', sessionId }) as { cadReady: boolean; native?: CadNativeStatus } | undefined
        if (stopped) return
        setReady(status?.cadReady === true)
        setNative(status?.native)
        setViews(list)
        setHistoryFailure(undefined)
        if (list.some(view => !drawingIsTerminal(view.phase))) timer = setTimeout(() => { void refresh() }, 2000)
      } catch (error) {
        if (!stopped) {
          setViews(undefined)
          const message = error instanceof Error ? error.message : String(error)
          setHistoryFailure(message.includes('cad_management_unavailable') ? undefined : message)
        }
      } finally {
        running = false
        if (!stopped && queued) { queued = false; void refresh() }
      }
    }
    void refresh()
    const unsubscribe = (window as Window & { dshDesktop?: { cadDrawingSubscribe?: (listener: (event: { sessionId: string; type: string }) => void) => () => void } })
      .dshDesktop?.cadDrawingSubscribe?.(event => {
        if (event.type.startsWith('local-') || event.type === 'restore-updated') return
        if (event.sessionId === sessionId || event.type === 'native-status') void refresh()
      })
    return () => { stopped = true; clearTimeout(timer); unsubscribe?.() }
  }, [sessionId])
  const revise = async (recipe: Record<string, number | string>) => {
    if (!editing || !ready || starting) return
    setStarting(true)
    setFailure(undefined)
    try {
      await desktop?.cadDrawing({ sessionId, action: editing.confirmed ? 'fork' : 'revise',
        jobId: editing.jobId, revision: editing.revision, recipe })
      setEditing(undefined)
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    } finally {
      setStarting(false)
    }
  }
  const command = async (action: 'cancel' | 'retry' | 'retry-draft' | 'save' | 'open' | 'reveal', jobId: string) => {
    setFailure(undefined)
    try {
      await desktop?.cadDrawing({ sessionId, action, jobId })
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    }
  }
  if (!views) return historyFailure ? <p role="alert">{zh ? '无法读取绘图历史，请检查会话日志' : 'Could not read drawing history. Check the session journal.'} ({historyFailure})</p> : null
  if (!views.length) return null
  return <CadDisclosure title={zh ? '历史法兰任务' : 'Flange task history'}>
    <div className="halv-drawing-body">
    <NativeConnection zh={zh} native={native} ready={ready} checking={checkingNative} unavailable={copy.cadUnavailable}
      connect={() => {
        setCheckingNative(true)
        void desktop?.cadDrawing({ action: 'refresh-native', sessionId }).then(result => setNative(result as CadNativeStatus))
          .catch(() => setNative({ state: 'scan_failed', candidates: [] })).finally(() => setCheckingNative(false))
      }} />
    {failure && <p role="alert">{failure}</p>}
    {editing && <DrawingForm key={`${editing.jobId}:${editing.revision}`} zh={zh} copy={copy}
      editing={editing} ready={ready} starting={starting} reset={() => setEditing(undefined)} submit={revise} />}
    {views.map(({ snapshot, cadReady, phase, legacyDraft, saveAvailable }) => <div key={snapshot.jobId}>
      {phase === 'reconciling' && snapshot.pendingDraft && <DraftRetry zh={zh} ready={ready} cancelled={snapshot.cancellationRequested === true}
        retry={() => { void command('retry-draft', snapshot.jobId) }} />}
      {snapshot.sourceJobId && <p>{zh ? '改版来源' : 'Revised from'} {snapshot.sourceJobId}</p>}
      {phase === 'waiting_confirmation' && snapshot.planning && <p role={snapshot.planning.error ? 'alert' : 'status'}>
        {stages(zh)[snapshot.planning.stage]} {snapshot.planning.error}
      </p>}
      {snapshot.message && <p>{snapshot.message}</p>}
      {phase === 'waiting_confirmation' && (!snapshot.planning || snapshot.planning.stage === 'failed' ||
        snapshot.planning.stage === 'binding' || snapshot.planning.stage === 'planning') &&
        <Button size="sm" variant="outline" onClick={() => { void command('retry', snapshot.jobId) }}>{zh ? '重试规划' : 'Retry planning'}</Button>}
      {phase === 'reconciling' && !snapshot.pendingSave && <p role="status">{legacyDraft
        ? (zh ? '旧任务缺少草稿标识。请检查原图纸，或重新提交尺寸。' : 'This older task has no draft ID. Inspect the drawing or submit a new task.')
        : (zh ? '草稿待核对' : 'Draft needs reconciliation')}</p>}
      {phase === 'cancelled' && <p role="status">{zh ? '任务已取消' : 'Task cancelled'}</p>}
      {snapshot.cancellationRequested && phase !== 'cancelled' && <p role="status">{zh ? '核对当前操作结果后取消' : 'Waiting for the current operation before cancelling'}</p>}
      {phase === 'reconciling' && snapshot.pendingSave && <p role="status">{snapshot.reconciliationReason === 'save_timeout'
        ? (zh ? '保存超时，草稿已保留，请核对保存结果' : 'Save timed out. The draft is retained. Verify the save outcome.')
        : (zh ? '保存结果待核对，已保留草稿' : 'Save outcome needs reconciliation. The draft is retained.')}</p>}
      {phase !== 'cancelled' && <>
        <Button size="sm" variant="outline" disabled={!ready || starting} onClick={() => setEditing(snapshot)}>
          {snapshot.confirmed ? (zh ? '创建改版' : 'Create revision') : (zh ? '补充或修改尺寸' : 'Edit dimensions')}
        </Button>
        {!drawingIsTerminal(phase) && <Button size="sm" variant="outline" disabled={snapshot.cancellationRequested} onClick={() => { void command('cancel', snapshot.jobId) }}>
          {zh ? '取消任务' : 'Cancel task'}
        </Button>}
      </>}
      <CadDrawingCard snapshot={snapshot} phase={phase} cadReady={cadReady} confirmationBlocked={snapshot.planning?.stage !== 'ready'} copy={copy}
        actions={{ confirm: async (jobId, revision) => { await desktop?.cadDrawing({ sessionId, action: 'confirm', jobId, revision }) } }} />
      {saveAvailable && (phase === 'saving' || phase === 'failed') && !snapshot.pendingSave &&
        <Button size="sm" variant="outline" disabled={!cadReady} onClick={() => { void command('save', snapshot.jobId) }}>{zh ? '保存 DWG' : 'Save DWG'}</Button>}
      {saveAvailable && snapshot.artifactPath && <>
        <p>{snapshot.artifactPath.split(/[/\\]/).at(-1)}</p>
        <Button size="sm" variant="outline" onClick={() => { void command('reveal', snapshot.jobId) }}>{zh ? '打开所在文件夹' : 'Show in folder'}</Button>
      </>}
    </div>)}
    </div>
  </CadDisclosure>
}

if (desktop?.cadDrawing) {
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
      node.className = 'halv-cad-dock'
      seat.prepend(node)
      const root = createRoot(node)
      mounted.set(host, { root, id, node })
      root.render(<>
        <LocalCadProgress sessionId={id} conversation={host} />
        <CadRestoreReview sessionId={id} />
        <FlangeHistory sessionId={id} />
      </>)
    }
  }
  const observer = new MutationObserver(refresh)
  observer.observe(document.body, { childList: true, subtree: true, attributes: true,
    attributeFilter: ['data-conversation-session', 'data-content-phase'] })
  refresh()
  window.addEventListener('pagehide', () => { observer.disconnect(); stylesheet.remove() }, { once: true })
}
