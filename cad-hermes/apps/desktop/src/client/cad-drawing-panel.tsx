/** Mount the desktop drawing controls beside the production session composer. */
import { useEffect, useState, type FormEvent } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx'
import './cad-drawing-panel.css'
import { CadDrawingCard, type CadDrawingCardCopy } from './CadDrawingCard.tsx'
import { drawingIsTerminal, type DrawingSnapshot } from '../cad-drawing-events.ts'
import type { CadNativeStatus } from '../cad-native-status.ts'
import { DraftRetry, nativeDiagnosis, nativeStatus, stages } from './cad-drawing-native.tsx'
import { LocalCadProgress } from './cad-local-progress.tsx'

const drawingCopy = (zh: boolean): CadDrawingCardCopy => zh ? {
  title: '法兰图纸', outline: '轮廓', holes: '孔位', dimensions: '尺寸', outerDiameter: '外径', boreDiameter: '内径',
  holeCount: '孔数', holeDiameter: '孔径', pitchDiameter: '孔中心圆直径', startAngle: '起始角', direction: '方向',
  clockwise: '顺时针', counterclockwise: '逆时针', confirm: '确认尺寸', confirmationFailed: '确认失败，请刷新配方后重试。',
  cadUnavailable: 'AutoCAD 未就绪', waitingForDraw: '等待已保存批次', awaitingSave: '草稿已绘制，待保存', preview: '法兰预览',
  saving: '正在保存 DWG', saveFailed: 'DWG 保存失败。草稿已保留，可重新选择保存位置', completed: 'DWG 已保存',
} : {
  title: 'Flange drawing', outline: 'Outline', holes: 'Holes', dimensions: 'Dimensions', outerDiameter: 'Outer diameter', boreDiameter: 'Bore diameter',
  holeCount: 'Hole count', holeDiameter: 'Hole diameter', pitchDiameter: 'Pitch diameter', startAngle: 'Starting angle', direction: 'Direction',
  clockwise: 'Clockwise', counterclockwise: 'Counterclockwise', confirm: 'Confirm dimensions', confirmationFailed: 'Refresh the recipe and retry confirmation.',
  cadUnavailable: 'AutoCAD is not ready', waitingForDraw: 'Waiting for a saved batch', awaitingSave: 'Draft ready to save', preview: 'Flange preview',
  saving: 'Saving DWG', saveFailed: 'DWG save failed. The draft is retained. Choose a new destination to retry.', completed: 'DWG saved',
}

type View = { snapshot: DrawingSnapshot; cadReady: boolean; phase: DrawingSnapshot['phase']; legacyDraft?: boolean; saveAvailable?: boolean }
const desktop = (window as Window & { dshDesktop?: { cadDrawing(request: unknown): Promise<unknown> } }).dshDesktop
const dimensions = ['outerDiameter', 'boreDiameter', 'holeCount', 'holeDiameter', 'pitchDiameter', 'startAngleDegrees'] as const
function Panel({ sessionId }: { sessionId: string }) {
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
    let timer: ReturnType<typeof setTimeout>
    let running = false
    let queued = false
    const refresh = async () => {
      if (running) { queued = true; return }
      clearTimeout(timer)
      running = true
      try {
        const status = await desktop?.cadDrawing({ action: 'status', sessionId }) as { cadReady: boolean; native?: CadNativeStatus } | undefined
        const list = await desktop?.cadDrawing({ action: 'list', sessionId }) as View[] | undefined
        if (stopped) return
        setReady(status?.cadReady === true)
        setNative(status?.native)
        setViews(list ?? [])
        setHistoryFailure(undefined)
      } catch (error) {
        if (!stopped) {
          setViews(undefined)
          const message = error instanceof Error ? error.message : String(error)
          setHistoryFailure(message.includes('cad_management_unavailable') ? undefined : message)
        }
      } finally {
        running = false
        if (!stopped) {
          const delay = queued ? 0 : 2000
          queued = false
          timer = setTimeout(() => { void refresh() }, delay)
        }
      }
    }
    void refresh()
    const unsubscribe = (window as Window & { dshDesktop?: { cadDrawingSubscribe?: (listener: (event: { sessionId: string; type: string }) => void) => () => void } })
      .dshDesktop?.cadDrawingSubscribe?.(event => {
        if (!event.type.startsWith('local-') && (event.sessionId === sessionId || event.sessionId === '')) void refresh()
      })
    return () => { stopped = true; clearTimeout(timer); unsubscribe?.() }
  }, [sessionId])
  const start = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!ready || starting) return
    const form = new FormData(event.currentTarget)
    const recipe = Object.fromEntries(dimensions.flatMap(key => {
      const value = form.get(key)
      return value === null || value === '' ? [] : [[key, Number(value)]]
    }))
    const direction = form.get('direction')
    setStarting(true)
    setFailure(undefined)
    try {
      await desktop?.cadDrawing({ sessionId, action: editing ? (editing.confirmed ? 'fork' : 'revise') : 'start',
        jobId: editing?.jobId, revision: editing?.revision,
        recipe: { units: 'mm', ...recipe, ...(direction ? { direction } : {}) } })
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
  const diagnosis = native && nativeDiagnosis(native, zh)
  return <details className="halv-drawing">
    <summary>
      {zh ? 'CAD 绘图' : 'CAD drawing'}
      <span data-ready={ready}>{ready ? (zh ? '已就绪' : 'Ready') : copy.cadUnavailable}</span>
    </summary>
    <div className="halv-drawing-body">
    {native && <div className="halv-drawing-status">
      <p role="status">{checkingNative ? (zh ? '正在检查 AutoCAD' : 'Checking AutoCAD') : nativeStatus(native.state, zh)}</p>
      {diagnosis && <p role="alert">{diagnosis}</p>}
      {native.candidates.some(candidate => candidate.signature !== 'Valid' && candidate.signature !== 'MissingExecutable') &&
        <p role="status">{zh
          ? 'AutoCAD 主程序签名状态为警告，不单独阻止连接；绘图桥接签名与管道安全校验仍必须通过。'
          : 'AutoCAD executable signature status is a warning and does not block connection by itself. Bridge signature and pipe security checks remain required.'}</p>}
      {native.candidates.length > 0 && <ul>{native.candidates.map((candidate, index) => <li key={index}>
        {candidate.product} · {candidate.version} · {candidate.bits === null ? (zh ? '位数未知' : 'Unknown architecture') : `${candidate.bits}-bit`} · {candidate.publisherVerified
          ? (zh ? 'Autodesk Authenticode 有效' : 'Autodesk Authenticode valid')
          : `${zh ? '主程序签名警告' : 'Executable signature warning'} (${candidate.signature})`}
      </li>)}</ul>}
      <Button size="sm" variant="outline" disabled={checkingNative} onClick={() => {
        setCheckingNative(true)
        void desktop?.cadDrawing({ action: 'refresh-native', sessionId }).then(result => setNative(result as CadNativeStatus))
          .catch(() => setNative({ state: 'scan_failed', candidates: [] })).finally(() => setCheckingNative(false))
      }}>{native.failure ? (zh ? '重试 CAD 连接' : 'Retry CAD connection') : (zh ? '重新检测' : 'Check again')}</Button>
    </div>}
    {failure && <p role="alert">{failure}</p>}
    <form key={editing ? `${editing.jobId}:${editing.revision}` : 'new'} onSubmit={event => { void start(event) }}>
      <fieldset disabled={!ready || starting}>
        <legend>{editing ? (editing.confirmed ? (zh ? '改版尺寸（毫米）' : 'Revised dimensions (mm)')
          : (zh ? '补充或修改尺寸（毫米）' : 'Edit dimensions (mm)')) : (zh ? '法兰尺寸（毫米）' : 'Flange dimensions (mm)')}</legend>
        {dimensions.map(key =>
          <label key={key}>{copy[key === 'startAngleDegrees' ? 'startAngle' : key]} <Input name={key} type="number"
            defaultValue={editing?.recipe[key]} step={key === 'holeCount' ? 1 : 'any'} /></label>)}
        <label>{copy.direction} <select name="direction" defaultValue={editing?.recipe.direction ?? 'counterclockwise'}>
          <option value="counterclockwise">{copy.counterclockwise}</option><option value="clockwise">{copy.clockwise}</option>
        </select></label>
        <Button size="sm" variant="primary" type="submit">{zh ? '提交尺寸' : 'Submit dimensions'}</Button>
        {editing && <button type="button" onClick={() => setEditing(undefined)}>{zh ? '返回新建' : 'Back to new task'}</button>}
      </fieldset>
    </form>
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
        <button type="button" onClick={() => { void command('retry', snapshot.jobId) }}>{zh ? '重试规划' : 'Retry planning'}</button>}
      {phase === 'reconciling' && !snapshot.pendingSave && <p role="status">{legacyDraft
        ? (zh ? '旧任务缺少草稿标识。请检查原图纸，或重新提交尺寸。' : 'This older task has no draft ID. Inspect the drawing or submit a new task.')
        : (zh ? '草稿待核对' : 'Draft needs reconciliation')}</p>}
      {phase === 'cancelled' && <p role="status">{zh ? '任务已取消' : 'Task cancelled'}</p>}
      {snapshot.cancellationRequested && phase !== 'cancelled' && <p role="status">{zh ? '核对当前操作结果后取消' : 'Waiting for the current operation before cancelling'}</p>}
      {phase === 'reconciling' && snapshot.pendingSave && <p role="status">{snapshot.reconciliationReason === 'save_timeout'
        ? (zh ? '保存超时，草稿已保留，请核对保存结果' : 'Save timed out. The draft is retained. Verify the save outcome.')
        : (zh ? '保存结果待核对，已保留草稿' : 'Save outcome needs reconciliation. The draft is retained.')}</p>}
      {phase !== 'cancelled' && <>
        <button type="button" disabled={!ready || starting} onClick={() => setEditing(snapshot)}>
          {snapshot.confirmed ? (zh ? '创建改版' : 'Create revision') : (zh ? '补充或修改尺寸' : 'Edit dimensions')}
        </button>
        {!drawingIsTerminal(phase) && <button type="button" disabled={snapshot.cancellationRequested} onClick={() => { void command('cancel', snapshot.jobId) }}>
          {zh ? '取消任务' : 'Cancel task'}
        </button>}
      </>}
      <CadDrawingCard snapshot={snapshot} phase={phase} cadReady={cadReady} confirmationBlocked={snapshot.planning?.stage !== 'ready'} copy={copy}
        actions={{ confirm: async (jobId, revision) => { await desktop?.cadDrawing({ sessionId, action: 'confirm', jobId, revision }) } }} />
      {saveAvailable && (phase === 'saving' || phase === 'failed') && !snapshot.pendingSave &&
        <button type="button" disabled={!cadReady} onClick={() => { void command('save', snapshot.jobId) }}>{zh ? '保存 DWG' : 'Save DWG'}</button>}
      {saveAvailable && snapshot.artifactPath && <>
        <p>{snapshot.artifactPath.split(/[/\\]/).at(-1)}</p>
        <button type="button" onClick={() => { void command('open', snapshot.jobId) }}>{zh ? '打开图纸' : 'Open drawing'}</button>
        <button type="button" onClick={() => { void command('reveal', snapshot.jobId) }}>{zh ? '打开所在文件夹' : 'Show in folder'}</button>
      </>}
    </div>)}
    </div>
  </details>
}

if (desktop?.cadDrawing) {
  const stylesheet = document.createElement('link')
  stylesheet.rel = 'stylesheet'
  stylesheet.href = '/cad-drawing-panel.css'
  document.head.append(stylesheet)
  const mounted = new Map<HTMLElement, { root: Root; id: string; node: HTMLElement }>()
  const refresh = () => {
    for (const [host, { root, id, node }] of mounted) {
      if (host.isConnected && host.dataset.conversationSession === id && node.isConnected) continue
      mounted.delete(host)
      root.unmount()
      node.remove()
    }
    for (const host of document.querySelectorAll<HTMLElement>('[data-conversation-content][data-conversation-session]')) {
      const id = host.dataset.conversationSession
      const seat = host.querySelector('[data-composer-seat]')
      if (!id || !seat || mounted.has(host)) continue
      const node = document.createElement('div')
      seat.prepend(node)
      const root = createRoot(node)
      mounted.set(host, { root, id, node })
      root.render(<>
        <LocalCadProgress sessionId={id} />
        <Panel sessionId={id} />
      </>)
    }
  }
  const observer = new MutationObserver(refresh)
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-conversation-session'] })
  refresh()
  window.addEventListener('pagehide', () => { observer.disconnect(); stylesheet.remove() }, { once: true })
}
