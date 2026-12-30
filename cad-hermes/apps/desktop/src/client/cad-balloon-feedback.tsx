/** 在工序已保存的修订上提交纠错，工单历史按原图版查询。 */
import { useCallback, useRef, useState, type ChangeEvent } from 'react'
import { Dialog } from '@animate-ui/react/primitives/base-ui/dialog'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { DesktopSettingsSelect } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import modal from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.module.css'
import confirmation from '@deepseek-ai/dsh-client-ui-primitives/src/client/RiskConfirmation.module.css'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type { BalloonCandidate, BalloonPlan } from '../cad-balloon-contract.ts'
import { feedbackBalloon, feedbackTicket } from '../cad-feedback-contract.ts'
import type { BalloonSession } from './cad-balloon-draft.ts'
import { savedBalloon } from './cad-balloon-feedback-location.tsx'
import { FlangeHistory } from './cad-flange-history.tsx'

type Props = BalloonSession & {
  plan: BalloonPlan
  candidate: BalloonCandidate
  disabled: boolean
  /** 提供时允许从匹配的工单返回图面，缺省时只查看和回复。 */
  onLocate?: (key: string) => void
}
const choices = feedbackBalloon.shape.problem.options.map(value => ({ value, label: '气泡' + value }))

function FeedbackDialog({ api, sessionId, jobId, plan, candidate, disabled, onLocate }: Props) {
  const [open, setOpen] = useState(false)
  const [problem, setProblem] = useState('重复')
  const [description, setDescription] = useState('')
  const [ticket, setTicket] = useState('')
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const busy = useRef(false)
  const locating = useRef(false)
  const attempt = useRef<{ body: string; id: string } | undefined>(undefined)
  const { operation, mode, revision } = plan
  const { key, number, signature, item } = candidate
  const saved = plan.jobId === jobId && Boolean(savedBalloon(plan, candidate))
  const blocked = disabled || !saved || sending
  // 两层弹窗在同一次定位中关闭，焦点由工作区交给目标气泡。
  const finalFocus = useCallback(() => !locating.current, [])
  const locate = useCallback((target: string) => {
    if (!onLocate || busy.current || locating.current) return
    locating.current = true
    setOpen(false)
    onLocate(target)
  }, [onLocate])
  const changeOpen = useCallback((next: boolean, event: Dialog.Root.ChangeEventDetails) => {
    if (busy.current) {
      event.cancel()
      return
    }
    if (next) locating.current = false
    if (next && ticket) {
      setTicket('')
      setDescription('')
      setProblem('重复')
    }
    setOpen(next)
  }, [ticket])
  const changeProblem = useCallback((value: string) => {
    setProblem(value)
    setError('')
  }, [])
  const changeDescription = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    setDescription(event.target.value)
    setError('')
  }, [])
  const submit = useCallback(async () => {
    const note = description.trim()
    if (blocked || busy.current || ticket || !note) return
    busy.current = true
    setSending(true)
    setError('')
    try {
      const balloon = { operation, mode, revision, key, number, signature, itemId: item.id, problem }
      const body = JSON.stringify([balloon, note])
      if (attempt.current?.body !== body) attempt.current = { body, id: randomUUID() }
      const result = await api.cadDrawing({
        action: 'drawing-feedback', sessionId, jobId, category: '气泡', balloon,
        requestId: attempt.current.id, description: note,
      })
      if (result && typeof result === 'object' && 'error' in result && typeof result.error === 'string') {
        setError(result.error)
        return
      }
      const id = feedbackTicket.shape.id.safeParse(result && typeof result === 'object' && 'ticket' in result && result.ticket)
      if (!id.success) {
        setError('未收到有效工单号，请核对反馈记录或重试。')
        return
      }
      attempt.current = undefined
      setTicket(id.data)
    } catch {
      setError('未确认提交结果，请核对反馈记录或重试。')
    } finally {
      busy.current = false
      setSending(false)
    }
  }, [api, blocked, ticket, description, sessionId, jobId, operation, mode, revision, key, number, signature, item.id, problem])
  const send = useCallback(() => { void submit() }, [submit])
  return <Dialog.Root open={open} onOpenChange={changeOpen}>
    <Dialog.Trigger disabled={blocked} render={<Button size="sm" variant="outline" />}
      title={saved ? '反馈当前气泡' : '请先保存气泡草稿'}>反馈</Dialog.Trigger>
    <Dialog.Portal container={document.body} className={modal.root}>
      <Dialog.Backdrop forceRender className={modal.mask} />
      <Dialog.Popup className={`${modal.dialog} ${confirmation.confirmation}`} aria-modal="true" data-select-portal=""
        finalFocus={finalFocus}>
        <div className={confirmation.confirmationContent}>
          <div className={modal.header}>
            <Dialog.Title className={modal.title}>气泡 {String(number).padStart(2, '0')} · {item.name}</Dialog.Title>
          </div>
          <Dialog.Description className={modal.description}>
            {operation} · {mode === 'group' ? '按组' : '逐孔'} · 修订 {revision}
          </Dialog.Description>
          <div className={modal.body}>
            {ticket ? <p className={confirmation.description} role="status">
              <StateDot state="done" /> 已提交 · 工单号 {ticket}
            </p> : <>
              <DesktopSettingsSelect label="问题类别" choices={choices} value={problem}
                onChange={changeProblem} disabled={sending} />
              <label className={fields.field}>
                <span className={fields.label}>问题说明</span>
                <Input value={description} onChange={changeDescription} disabled={sending} maxLength={2000} />
              </label>
              {error && <p className={fields.invalid} role="alert">待发送 · {error}</p>}
            </>}
          </div>
        </div>
        <div className={modal.footer}>
          <FlangeHistory api={api} sessionId={sessionId} jobId={jobId} balloon={{
            plan, sending, finalFocus, unsent: !ticket && Boolean(description.trim()),
            onLocate: onLocate && !blocked ? locate : undefined,
          }} />
          <Dialog.Close disabled={sending} render={<Button size="sm" />}>关闭</Dialog.Close>
          {!ticket && <Button size="sm" variant="primary" disabled={blocked || !description.trim()} onClick={send}>
            {sending ? '正在提交' : error ? '重试' : '提交反馈'}
          </Button>}
        </div>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}

/** @param props 已载入工序、当前气泡和所在会话。切换定位后隔离在途回执。 */
export function BalloonFeedback(props: Props) {
  const { sessionId, jobId, plan, candidate } = props
  const identity = JSON.stringify([sessionId, jobId, plan.jobId, plan.operation, plan.mode, plan.revision,
    candidate.key, candidate.number, candidate.signature, candidate.item.id])
  return <FeedbackDialog key={identity} {...props} />
}
