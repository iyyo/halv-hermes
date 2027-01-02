import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { Dialog } from '@animate-ui/react/primitives/base-ui/dialog'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { DesktopSettingsSelect } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import { PathLabel } from '@deepseek-ai/dsh-client-ui-primitives/src/client/PathLabel.tsx'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import modal from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.module.css'
import confirmation from '@deepseek-ai/dsh-client-ui-primitives/src/client/RiskConfirmation.module.css'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { drawingAudit, type DrawingAudit, type AuditIssue } from '../cad-audit-contract.ts'
import type { LocalCadApi } from './cad-attachments.ts'
import { AuditFindings, auditLabels } from './cad-audit-dialog-findings.tsx'
import { drawingFailure } from './cad-drawing-failure.ts'

const pageSize = 8
const description = `${modal.description} ${confirmation.description}`
type Category = AuditIssue['category'] | 'all'

function issueChoices(issues: AuditIssue[], labels: typeof auditLabels.zh) {
  const counts = new Map<AuditIssue['category'], number>()
  for (const { category } of issues) {
    counts.set(category, (counts.get(category) ?? 0) + 1)
  }
  if (counts.size < 2) return []
  return [
    { value: 'all' as const, label: `${labels.all} ${issues.length}` },
    ...Array.from(counts, ([value, count]) => ({ value, label: `${labels[value]} ${count}` })),
  ]
}

type Props = { api: LocalCadApi; sessionId: string; jobId: string }
type Action = 'audit-read' | 'audit-recheck'

/** Scope both the open dialog and its pending requests to one session and revision. */
export function CadAuditDialog(props: Props) {
  return <RevisionAudit key={props.sessionId + '/' + props.jobId} {...props} />
}

function RevisionAudit({ api, sessionId, jobId }: Props) {
  const [open, setOpen] = useState(false)
  const [report, setReport] = useState<{ audit: DrawingAudit; action: Action }>()
  const [busy, setBusy] = useState<Action>()
  const [error, setError] = useState('')
  const [page, setPage] = useState(0)
  const [category, setCategory] = useState<Category>('all')
  const [selected, setSelected] = useState<AuditIssue>()
  const toggle = useCallback((issue: AuditIssue) => {
    setSelected(current => current === issue ? undefined : issue)
  }, [])
  const lang = document.documentElement.lang
  const labels = !lang || lang.startsWith('zh') ? auditLabels.zh : auditLabels.en
  const audit = report?.audit
  const readable = audit?.completed || audit?.localOnly ? audit : undefined
  const issues = readable?.issues ?? []
  const choices = issueChoices(issues, labels)
  const filtered = category === 'all' ? issues : issues.filter(issue => issue.category === category)
  const pages = Math.ceil(filtered.length / pageSize)
  const rows = filtered.slice(page * pageSize, (page + 1) * pageSize)
  const kernel = audit && !audit.localOnly && <span className={fields.hint}>内核 {audit.version}</span>
  const checked = report?.action === 'audit-read' ? '出图时检查' : '本次复查'
  const source = audit?.localOnly ? labels.local : checked
  const canRetry = !(audit?.localOnly && audit.missingReadback)
  const retryButton = useRef<HTMLButtonElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  const viewport = useRef<HTMLDivElement>(null)
  const filter = useCallback((value: Category) => {
    setSelected(undefined)
    setCategory(value)
    setPage(0)
  }, [])
  const changePage = useCallback((page: number) => {
    viewport.current?.focus({ preventScroll: true })
    setSelected(undefined)
    setPage(page)
  }, [])
  const previous = useCallback(() => { changePage(page - 1) }, [changePage, page])
  const next = useCallback(() => { changePage(page + 1) }, [changePage, page])
  const sequence = useRef(0)
  useLayoutEffect(() => () => { sequence.current++ }, [])
  useLayoutEffect(() => {
    if (viewport.current) viewport.current.scrollTop = 0
  }, [report, page, category])
  useLayoutEffect(() => {
    if (busy || !restoreFocus.current) return
    restoreFocus.current = false
    if (document.activeElement === closeButton.current) retryButton.current?.focus()
  }, [busy])
  const load = useCallback(async (action: Action) => {
    const attempt = ++sequence.current
    setSelected(undefined)
    setBusy(action)
    setError('')
    try {
      const raw = await api.cadDrawing({ action, sessionId, jobId })
      if (attempt !== sequence.current) return
      const parsed = drawingAudit.safeParse(raw)
      if (!parsed.success || parsed.data.jobId !== jobId) throw new Error('审图记录与当前图版不符，请重新读取。')
      if (action === 'audit-recheck' && !parsed.data.completed) throw new Error('复查未完成，请检查本机内核和网络后重试。')
      filter('all')
      setReport({ audit: parsed.data, action })
    } catch (cause) {
      if (attempt === sequence.current) setError(drawingFailure(cause, '审图记录读取失败，请核对图纸和特性清单。'))
    } finally {
      if (attempt === sequence.current) setBusy(undefined)
    }
  }, [api, jobId, sessionId, filter])
  const change = useCallback((value: boolean) => {
    setOpen(value)
    if (value) {
      setPage(0)
      setReport(undefined)
      void load('audit-read')
    } else {
      setSelected(undefined)
      restoreFocus.current = false
      sequence.current++
    }
  }, [load])
  const retry = useCallback(() => {
    restoreFocus.current = document.activeElement === retryButton.current
    if (restoreFocus.current) closeButton.current?.focus()
    void load(report ? 'audit-recheck' : 'audit-read')
  }, [load, report])
  return <Dialog.Root open={open} onOpenChange={change}>
    <Dialog.Trigger render={<Button size="sm" variant="outline" />}>审图详情</Dialog.Trigger>
    <Dialog.Portal container={document.body} className={modal.root}>
      <Dialog.Backdrop forceRender className={modal.mask} />
      <Dialog.Popup className={`${modal.dialog} ${confirmation.confirmation}`} data-select-portal="">
        <div className={modal.content}>
          <div className={modal.header}>
            <Dialog.Title className={modal.title}>审图详情</Dialog.Title>
            {pages > 1 && kernel}
            <Dialog.Close ref={closeButton} render={<Button size="sm" />}>关闭</Dialog.Close>
          </div>
          <div className={`${description} ${fields.head}`}>
            <Dialog.Description className={`${confirmation.description} ${fields.label}`}>
              {audit ? <PathLabel path={audit.name + ' · ' + source} /> : '当前图版'}
            </Dialog.Description>
            {choices.length > 0 && <DesktopSettingsSelect<Category> label={labels.filter}
              choices={choices} value={category} disabled={!!busy} onChange={filter} />}
          </div>
          <div className={description}>
            {busy && <div className={fields.head} role="status">
              <StateDot state="ongoing" size={16} />
              {busy === 'audit-read' ? '正在读取审图记录' : '正在复查当前图版'}
            </div>}
            {error && <p className={fields.invalid} role="alert">{error}</p>}
          </div>
        </div>
        <div className={confirmation.confirmationContent} ref={viewport} aria-busy={!!busy}
          role="region" aria-label="审图问题" tabIndex={readable ? 0 : -1}>
          {audit && <div className={description}>
            <AuditFindings audit={audit} rows={rows} firstPage={page === 0} filtered={category !== 'all'} labels={labels}
              api={api} sessionId={sessionId} selected={selected} toggle={toggle} disabled={!!busy} />
          </div>}
        </div>
        {(pages > 1 || canRetry) && <div className={modal.footer}>
          {pages > 1 ? <div className={fields.labelGroup}>
            <Button size="sm" disabled={!page || !!busy} onClick={previous}>上一页</Button>
            <span aria-live="polite" className={fields.hint}>{page + 1} / {pages}</span>
            <Button size="sm" disabled={page + 1 === pages || !!busy} onClick={next}>下一页</Button>
          </div> : kernel}
          {canRetry && <Button size="sm" variant="outline" ref={retryButton} disabled={!!busy} onClick={retry}>
            {report ? '重新审图' : '重新读取'}
          </Button>}
        </div>}
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}
