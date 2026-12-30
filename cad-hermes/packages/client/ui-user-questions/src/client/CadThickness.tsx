import { useCallback, useId, useState, type ChangeEvent, type KeyboardEvent } from 'react'
import { Button, DisclosureRow, IconChevronDownOutlineRegular, Input, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PendingQuestion } from './contract/slots.ts'
import type { QuestionDraftAnswer } from './draft-store.ts'
import css from './QuestionComposer.module.css'

const endView = '只出端视草稿'

/** The host offers this choice only after the end view is fully specified. */
export function isThicknessQuestion(questions: PendingQuestion['questions']) {
  const [item] = questions
  return questions.length === 1 && !!item && !item.multiSelect && item.options?.length === 1
    && item.options[0]?.label === endView && item.question.includes('厚度')
    && (item.id === 'flange_thickness' || item.question.includes('法兰'))
}

type Props = {
  value: string
  locked: boolean
  canSubmit: boolean
  busy: boolean
  onChange: (value: string) => void
  onAnswer: (answer: QuestionDraftAnswer) => void
  onSkip?: () => void
  skipLabel?: string
  feedback?: string
  detail?: string | undefined
}

/** Accept the same decimal format and units as the flange section parser. */
function thickness(value: string) {
  const match = /^(?:(?:法兰)?厚度?(?:为|是|取|[:：=])?)?\s*(\d+(?:\.\d+)?)\s*(?:mm|毫米)?$/iu.exec(value.trim())
  const size = Number(match?.[1])
  if (size > 0 && size <= 1e6) return match?.[1]
}

/** Submit a measured thickness or the independent end view through the existing question channel. */
export function CadThickness({ value, locked, canSubmit, busy, onChange, onAnswer, onSkip, skipLabel, feedback, detail }: Props) {
  const hint = useId()
  const [open, setOpen] = useState(false)
  const size = thickness(value)
  const invalid = !!value.trim() && !size
  const disabled = locked || busy || !canSubmit
  const change = useCallback((event: ChangeEvent<HTMLInputElement>) => { onChange(event.currentTarget.value) }, [onChange])
  const toggle = useCallback(() => { setOpen(previous => !previous) }, [])
  const draft = useCallback(() => { onAnswer({ selected: [endView], custom: '', skipped: false }) }, [onAnswer])
  const confirm = useCallback(() => {
    if (!disabled && size) onAnswer({ selected: [], custom: size, skipped: false })
  }, [disabled, size, onAnswer])
  const keyDown = useCallback((event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || Reflect.get(event.nativeEvent, 'keyCode') === 229) return
    event.preventDefault()
    event.stopPropagation()
    confirm()
  }, [confirm])
  return <>
    <div className={css.detail}>
      <div className={css.waitStatus}>厚度用于确定剖视图两端面的距离。</div>
      <label className={css.pager}>
        <Input aria-label="法兰厚度（mm）" inputMode="decimal" value={value} placeholder="输入厚度"
          aria-invalid={invalid} aria-describedby={hint} disabled={locked || busy}
          onChange={change} onKeyDown={keyDown} />
        {!/(?:mm|毫米)\s*$/iu.test(value) && <span className={css.progress}>mm</span>}
      </label>
      <span id={hint} className={css.feedback} aria-live="polite">
        {invalid && '请输入大于 0 且不超过 1000000 mm 的厚度。'}
      </span>
      {detail && <DisclosureRow title="已识别参数" icon={<IconChevronDownOutlineRegular size={16} />}
        expandable expandOnRowClick open={open} onToggle={toggle} />}
      {open && detail?.split('\n').map(line => <div className={css.progress} key={line}>{line}</div>)}
    </div>
    {feedback && <div role="alert" className={css.detail}>{feedback}</div>}
    <footer className={css.footer}>
      {onSkip && <Button variant="outline" disabled={disabled} onClick={onSkip}>{skipLabel}</Button>}
      <div className={css.footerActions}>
        <Button variant="outline" disabled={disabled} onClick={draft}>{endView}</Button>
        <Button variant="primary" disabled={disabled || !size} onClick={confirm}>确认生成</Button>
      </div>
    </footer>
    {busy && <div className={css.detail} role="status"><StateDot state="ongoing" size={16} /> 正在提交</div>}
  </>
}
