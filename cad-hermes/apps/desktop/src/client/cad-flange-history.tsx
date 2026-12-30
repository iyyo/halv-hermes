/** Ticket list, replies and drawing locations for one revision. */
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type Dispatch, type MouseEvent, type SetStateAction } from 'react'
import { Dialog } from '@animate-ui/react/primitives/base-ui/dialog'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { MarqueeText } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Marquee.tsx'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Tag.tsx'
import section from '@deepseek-ai/dsh-client-ui-primitives/src/client/DetailDocument.module.css'
import { TextArea } from '@deepseek-ai/dsh-client-ui-primitives/src/client/InlineEditor.tsx'
import menu from '@deepseek-ai/dsh-client-ui-primitives/src/client/Menu.module.css'
import modal from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.module.css'
import confirmation from '@deepseek-ai/dsh-client-ui-primitives/src/client/RiskConfirmation.module.css'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { balloonLocation, feedbackDetail, feedbackPage, feedbackTicket, ticketStates } from '../cad-feedback-contract.ts'
import { feedbackTime, FlangeHistoryDetail } from './cad-flange-history-detail.tsx'
import type { TicketLocation, useFlangeVersions } from './cad-flange-versions.ts'
import type { BalloonSession } from './cad-balloon-draft.ts'
import { LocateFeedbackBalloon, type BalloonNavigation } from './cad-balloon-feedback-location.tsx'

type Props = BalloonSession & {
  version?: number
  original?: boolean
  balloon?: BalloonNavigation
  holes?: { id: string; label: string }[]
  workspace?: {
    choices: ReturnType<typeof useFlangeVersions>['choices']
    blocked: boolean
    locateTicket: (ticket: TicketLocation, repairId?: string) => void
    replies: [Record<string, string>, Dispatch<SetStateAction<Record<string, string>>>]
  }
}

/**
 * @param props Drawing revision, its holes and the workspace location action.
 * @returns A dialog for reports filed against this revision.
 */
export function FlangeHistory({ api, sessionId, jobId, version, holes, workspace, original, balloon }: Props) {
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState(1)
  const [id, setId] = useState<string>()
  const [list, setList] = useState<ReturnType<typeof feedbackPage.parse>>()
  const [detail, setDetail] = useState<ReturnType<typeof feedbackDetail.parse>>()
  const [reload, setReload] = useState(0)
  const [loading, setLoading] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const localReplies = useState<Record<string, string>>({})
  const [notes, setNotes] = workspace?.replies ?? localReplies
  const busy = useRef(false)
  const close = useRef<HTMLButtonElement>(null)
  const entry = useRef<HTMLButtonElement>(null)
  const locating = useRef<{ root: HTMLElement; label: string } | undefined>(undefined)
  const attempt = useRef<{ key: string; requestId: string } | undefined>(undefined)
  const ticket = detail?.ticket
  const changeNote = useCallback((event: ChangeEvent<HTMLTextAreaElement>) => {
    const value = event.currentTarget.value
    if (ticket) setNotes(previous => ({ ...previous, [ticket.id]: value }))
  }, [ticket, setNotes])
  const selected = holes?.find(hole => hole.id === ticket?.featureId)
  const change = ticket?.state === 'NEED_INFO' ? 'SUPPLY'
    : ticket && ['CLOSED', 'RESOLVED', 'REVIEW'].includes(ticket.state) ? 'REOPEN' : undefined
  const note = id ? notes[id] ?? '' : ''
  useEffect(() => {
    if (!open) return
    let active = true
    setLoading(true)
    setError('')
    setList(undefined)
    setDetail(undefined)
    const query = id ? { action: 'feedback-detail', id } : { action: 'feedback-list', page }
    void api.cadDrawing({ ...query, sessionId, jobId }).then((result) => {
      if (!active) return
      if (id) setDetail(feedbackDetail.parse(result))
      else setList(feedbackPage.parse(result))
    }).catch(() => {
      if (active) setError('读取失败，请核对图纸归档和企业权限后刷新。')
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [api, open, sessionId, jobId, page, id, reload])

  const refresh = useCallback(() => { setReload(value => value + 1) }, [])
  const previousPage = useCallback(() => { setPage(page - 1) }, [page])
  const nextPage = useCallback(() => { setPage(page + 1) }, [page])
  const showTicket = useCallback((event: MouseEvent<HTMLButtonElement>) => { setId(event.currentTarget.value) }, [])
  const backToList = useCallback(() => {
    setId(undefined)
    setMessage('')
  }, [])
  const locate = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    if (!ticket || !workspace || workspace.blocked || busy.current) return
    const repairId = event.currentTarget.value || undefined
    const root = entry.current?.closest<HTMLElement>('[role="dialog"]')
    if (root && selected) locating.current = { root, label: (repairId ? '原版' : '') + selected.label }
    workspace.locateTicket(ticket, repairId)
  }, [workspace, selected, ticket])
  const finalFocus = useCallback(() => {
    const target = locating.current
    locating.current = undefined
    if (!target) return true
    // Switching to the original revision replaces the hole buttons in the same commit.
    queueMicrotask(() => {
      const hole = target.root.querySelector<HTMLButtonElement>(`button[aria-label="${target.label}"]`)
      hole?.focus({ preventScroll: true })
    })
    return false
  }, [])
  const submit = useCallback(async () => {
    if (!ticket || !change || !note.trim() || busy.current) return
    busy.current = true
    setSending(true)
    setMessage('')
    setError('')
    const key = JSON.stringify([ticket.id, ticket.revision, change, note.trim()])
    try {
      if (attempt.current?.key !== key) attempt.current = { key, requestId: randomUUID() }
      const result = await api.cadDrawing({
        action: 'feedback-reply', sessionId, jobId, id: ticket.id, revision: ticket.revision,
        requestId: attempt.current.requestId, note: note.trim(), change,
      })
      if (result && typeof result === 'object' && 'error' in result && typeof result.error === 'string') {
        setError(result.error)
        return
      }
      const updated = feedbackTicket.parse(result)
      if (updated.id !== ticket.id || updated.drawingId !== jobId || updated.revision <= ticket.revision) {
        throw new Error('工单回执不匹配')
      }
      setNotes(previous => ({ ...previous, [ticket.id]: '' }))
      setMessage(change === 'SUPPLY' ? '已补充到原工单' : '已重新打开原工单')
      refresh()
    } catch {
      setError('未收到回执，请刷新核对或重试。')
    } finally {
      busy.current = false
      setSending(false)
    }
  }, [api, change, jobId, note, refresh, sessionId, ticket])
  const submitReply = useCallback(() => { void submit() }, [submit])
  const onOpenChange = useCallback((next: boolean, event: Dialog.Root.ChangeEventDetails) => {
    if (busy.current) { event.cancel(); return }
    setOpen(next)
    if (next) {
      setPage(1)
      backToList()
      setDetail(undefined)
      setList(undefined)
    }
  }, [backToList])

  const replyLabel = change === 'SUPPLY' ? '提交补充' : '重新打开工单'
  return <Dialog.Root open={open} onOpenChange={onOpenChange}>
    {!balloon?.sending && <Dialog.Trigger ref={entry} render={<Button size="sm" variant="outline" />}>{original ? '原版反馈' : '反馈记录'}</Dialog.Trigger>}
    <Dialog.Portal container={document.body} className={modal.root}>
      <Dialog.Backdrop forceRender className={modal.mask} />
      <Dialog.Popup className={`${modal.dialog} ${confirmation.confirmation}`} aria-modal="true"
        initialFocus={close} finalFocus={balloon?.finalFocus ?? finalFocus}>
        <div className={modal.header}>
          <Dialog.Title className={modal.title}>{version ? `第 ${version} 版` : '当前图版'} · {id ? '工单详情' : '我的反馈'}</Dialog.Title>
          <div className={fields.head}>
            <Button size="sm" disabled={loading || sending} onClick={refresh}>刷新</Button>
            <Dialog.Close ref={close} disabled={sending} render={<Button size="sm" />}>关闭</Dialog.Close>
          </div>
        </div>
        <div className={confirmation.confirmationContent}>
          <Dialog.Description className={modal.description}>{ticket ? '工单号 ' + ticket.id : '图版 ' + jobId}</Dialog.Description>
          <div className={modal.body}>
            {message && <p className={confirmation.description} role="status"><StateDot state="done" /> {message}</p>}
            {loading && <p className={fields.head} role="status"><StateDot state="ongoing" size={16} /> 正在读取</p>}
            {list && <>
              {!list.total && <p className={confirmation.description}>这一版还没有反馈记录。</p>}
              {list.rows.map(row => <Button className={menu.item} key={row.id} value={row.id} onClick={showTicket}>
                <Tag tone="info">{ticketStates[row.state]}</Tag>
                <span className={fields.hint}>{row.category} · {feedbackTime(row.createdAt)}</span>
                <MarqueeText className={fields.label} title={row.description}>
                  {row.balloon ? balloonLocation(row.balloon) : row.description}
                </MarqueeText>
              </Button>)}
            </>}
            {detail && ticket && <div className={section.section}>
              {balloon && ticket.id === id && ticket.drawingId === jobId && <LocateFeedbackBalloon
                navigation={balloon} ticket={ticket} replies={notes} disabled={sending || loading} />}
              <FlangeHistoryDetail detail={detail} hole={selected?.label} choices={workspace?.choices}
                disabled={sending || Boolean(workspace?.blocked)} onLocate={locate} />
              {change && <label className={fields.field}>
                <span className={fields.label}>{change === 'SUPPLY' ? '补充说明' : '验证未通过的原因'}</span>
                <TextArea rows={3} maxLength={2000} value={note} disabled={sending}
                  onChange={changeNote} />
              </label>}
            </div>}
          </div>
        </div>
        {error && <div className={modal.footer}><p className={fields.invalid} role="alert">{error}</p></div>}
        {list && list.total > 10 && <div className={modal.footer}>
          <Button size="sm" disabled={page === 1} onClick={previousPage}>上一页</Button>
          <span className={fields.hint}>{page} / {Math.ceil(list.total / 10)}</span>
          <Button size="sm" disabled={page * 10 >= list.total} onClick={nextPage}>下一页</Button>
        </div>}
        {id && <div className={modal.footer}>
          <Button size="sm" variant="outline" disabled={sending} onClick={backToList}>返回记录</Button>
          {change && <Button size="sm" variant="primary" disabled={sending || loading || !note.trim()}
            onClick={submitReply}>
            {sending ? '正在提交' : replyLabel}
          </Button>}
        </div>}
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}
