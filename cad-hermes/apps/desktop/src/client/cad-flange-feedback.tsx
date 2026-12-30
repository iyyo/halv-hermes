/** Revision-scoped feedback dialog within the drawing workspace. */
import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent } from 'react'
import { Dialog } from '@animate-ui/react/primitives/base-ui/dialog'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { DesktopSettingsSelect } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Tag.tsx'
import { Toast } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Toast.tsx'
import { TextArea } from '@deepseek-ai/dsh-client-ui-primitives/src/client/InlineEditor.tsx'
import modal from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.module.css'
import confirmation from '@deepseek-ai/dsh-client-ui-primitives/src/client/RiskConfirmation.module.css'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { FlangeAttachment, useFlangeAttachment } from './cad-flange-attachment.tsx'
import { flangeRegionCopy } from './cad-flange-region-copy.ts'
import type { FlangeRegionState } from './cad-flange-region-state.ts'
import type { LocalCadApi } from './cad-local-progress.tsx'

const categories = ['孔位', '尺寸', '公差', '结构', '标注', '其他'].map(value => ({ value, label: value }))

type Props = {
  api: LocalCadApi
  sessionId: string
  region: FlangeRegionState
  ratingBusy: boolean
  onIssueSubmitted: () => void
}

// The details sidebar can be hidden when the dialog was opened from the rating bar.
function StorageNotice({ message }: { message: string }) {
  const [visible, setVisible] = useState(true)
  const dismiss = useCallback(() => { setVisible(false) }, [])
  return visible ? <Toast text={message} onDone={dismiss} /> : null
}

/**
 * @param props Workspace actions and the draft for the selected hole.
 * @returns The report dialog with optional location, expected value and example image.
 */
export function FlangeFeedback({ api, sessionId, region, ratingBusy, onIssueSubmitted }: Props) {
  const { locked, target, draft, reset, edit, save } = region
  const copy = flangeRegionCopy()
  const { picker, onPaste, reading, storageMessage } = useFlangeAttachment(region)
  const formId = useId()
  const entry = useRef<HTMLButtonElement>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const description = useRef<HTMLTextAreaElement>(null)
  const complete = useRef<HTMLButtonElement>(null)
  const busy = useRef(new Set<string>())
  const sending = Boolean(draft?.sending)
  const preventExit = sending || reading
  const submitBlocked = preventExit || Boolean(draft?.issue && (ratingBusy || region.issuePending))
  const source = locked ?? target
  const holeLabel = source.label ?? '通孔 ' + String(source.hole)
  const hasDraft = Boolean(draft?.description || draft?.expected || draft?.region || draft?.attachment)
  const trigger = hasDraft ? '继续反馈' : '反馈此孔'
  const submitLabel = draft?.error ? '重试' : '提交反馈'
  const focusTarget = draft?.ticket ? complete : description
  const initialFocus = useCallback(() => {
    const active = document.activeElement
    if (active instanceof HTMLButtonElement && entry.current?.closest('[role="dialog"]')?.contains(active)) {
      opener.current = active
    }
    return focusTarget.current
  }, [focusTarget])
  const finalFocus = useCallback(() => {
    // Region selection temporarily replaces the form and focuses its own cancel action.
    if (entry.current?.closest('aside[inert]')) return false
    const previous = opener.current
    opener.current = null
    if (previous?.isConnected) return previous
    return entry.current?.closest('[role="dialog"]')?.querySelector<HTMLButtonElement>(`button[aria-label="${holeLabel}"]`) ?? true
  }, [holeLabel])
  useEffect(() => {
    if (locked) focusTarget.current?.focus()
  }, [focusTarget, locked])
  const submit = async () => {
    if (!locked || locked.jobId !== target.jobId || locked.featureId !== target.featureId) return
    if (!draft?.description.trim() || submitBlocked || draft.ticket || busy.current.has(draft.requestId)) return
    const expected = draft.expected.trim()
    busy.current.add(draft.requestId)
    save({ ...draft, sending: true })
    try {
      const result = await api.cadDrawing({
        action: 'drawing-feedback', sessionId, jobId: locked.jobId, featureId: locked.featureId,
        requestId: draft.requestId, description: draft.description.trim(), category: draft.category,
        ...(draft.region && { region: draft.region }),
        ...(draft.attachment && { attachment: draft.attachment }),
        ...(expected && { expected }),
        ...(draft.issue && { rating: 'ISSUE' }),
      })
      if (result && typeof result === 'object' && 'ticket' in result && typeof result.ticket === 'string' && result.ticket) {
        save({ ...draft, attachment: undefined, ticket: result.ticket, error: undefined })
        if (draft.issue) onIssueSubmitted()
      } else {
        const error = result && typeof result === 'object' && 'error' in result && typeof result.error === 'string'
          ? result.error : '未收到工单号，请重试。'
        save({ ...draft, error })
      }
    } catch {
      save({ ...draft, error: '连接中断，请检查网络后重试。' })
    } finally {
      busy.current.delete(draft.requestId)
    }
  }
  const onOpenChange = useCallback((open: boolean, event: Dialog.Root.ChangeEventDetails) => {
    if (preventExit) {
      event.cancel()
      return
    }
    if (open) region.open(hasDraft || draft?.ticket ? undefined : false)
    else {
      region.persist()
      region.dismiss()
    }
  }, [preventExit, region, hasDraft, draft?.ticket])
  const changeCategory = useCallback((category: string) => { edit({ category }) }, [edit])
  const removeRegion = useCallback(() => { edit({ region: undefined }) }, [edit])
  const changeDescription = useCallback((event: ChangeEvent<HTMLTextAreaElement>) => {
    edit({ description: event.currentTarget.value })
  }, [edit])
  const changeExpected = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    edit({ expected: event.target.value.slice(0, 500) })
  }, [edit])
  return <Dialog.Root open={Boolean(locked)} onOpenChange={onOpenChange}>
    <Dialog.Trigger ref={entry} disabled={preventExit} render={<Button size="sm" variant="outline" />}>
      {draft?.ticket ? '查看工单号' : trigger}
    </Dialog.Trigger>
    <Dialog.Portal container={document.body} className={modal.root}>
      <Dialog.Backdrop forceRender className={modal.mask} />
      <Dialog.Popup className={`${modal.dialog} ${confirmation.confirmation}`} aria-modal="true"
        initialFocus={initialFocus} finalFocus={finalFocus} data-select-portal="" onPaste={onPaste}>
        <div className={confirmation.confirmationContent}>
          <div className={modal.header}>
            <Dialog.Title className={modal.title}>第 {source.version} 版 · {holeLabel}</Dialog.Title>
          </div>
          <Dialog.Description className={modal.description}>仅你和本企业有权限的处理人员可见</Dialog.Description>
          <div className={modal.body}>
            {locked && storageMessage && <p className={fields.invalid} role="alert">{storageMessage}</p>}
            {draft?.ticket ? <p className={confirmation.description} role="status">
              <StateDot state="done" /> 已提交 · 工单号 {draft.ticket}
            </p> : draft && <form id={formId} onSubmit={(event) => { event.preventDefault(); void submit() }}>
              {draft.issue && <p className={confirmation.description} role="status">{copy.issueNotice}</p>}
              <div className={fields.head}>
                <DesktopSettingsSelect label="问题类别" choices={categories} value={draft.category}
                  onChange={changeCategory} disabled={sending} />
                <Button size="sm" variant="outline" disabled={preventExit} onClick={region.select}>
                  {draft.region ? copy.redraw : copy.add}
                </Button>
                {draft.region && <Button size="sm" disabled={sending} onClick={removeRegion}>{copy.remove}</Button>}
              </div>
              {draft.region && <Tag tone="info">{copy.attached}</Tag>}
              <label className={fields.field}>
                <span className={fields.label}>问题说明</span>
                <TextArea ref={description} rows={3} maxLength={2000}
                  disabled={sending} value={draft.description} placeholder={copy.descriptionHint}
                  onChange={changeDescription} />
              </label>
              <label className={fields.field}>
                <span className={fields.label}>{copy.expected}</span>
                <Input maxLength={500} disabled={sending} value={draft.expected} onChange={changeExpected} />
              </label>
              <FlangeAttachment {...picker} />
            </form>}
          </div>
        </div>
        {draft?.error && !sending && <div className={modal.footer}>
          <p className={fields.invalid} role="alert">待发送 · {draft.error}</p>
        </div>}
        {draft && <div className={modal.footer}>
          {draft.ticket ? <>
            <Button size="sm" variant="outline" onClick={reset}>另提问题</Button>
            <Dialog.Close ref={complete} render={<Button size="sm" variant="primary" />}>完成</Dialog.Close>
          </> : <>
            {hasDraft && <Button size="sm" disabled={preventExit} onClick={region.discard}>放弃草稿</Button>}
            <Dialog.Close disabled={preventExit} render={<Button size="sm" variant="outline" />}>
              {hasDraft ? '暂存并返回' : '取消'}
            </Dialog.Close>
            <Button type="submit" form={formId} size="sm" variant="primary" disabled={submitBlocked || !draft.description.trim()}>
              {sending ? '正在提交' : submitLabel}
            </Button>
          </>}
        </div>}
      </Dialog.Popup>
    </Dialog.Portal>
    {!locked && storageMessage &&
      <StorageNotice key={target.jobId + target.featureId + storageMessage} message={storageMessage} />}
  </Dialog.Root>
}
