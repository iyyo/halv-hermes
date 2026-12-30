/** Readback failures and retries for the active conversation. */
import { useCallback, useRef, useState } from 'react'
import { DesktopSettingsButton } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import { DisclosureRow } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DisclosureRow.tsx'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import { IconChevronDownOutlineRegular, IconRefreshOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import type { ReadbackDiff } from '../cad-readback-diff.ts'
import type { LocalCadApi } from './cad-attachments.ts'
import { drawingFailure } from './cad-drawing-failure.ts'
import { waiting, type LocalEvent, type Progress } from './cad-local-jobs.ts'

type Failure = {
  id: number
  event: LocalEvent
  pending: boolean
  error?: string
}

const copy = {
  details: '查看差异', retry: '重新绘制', waiting,
  rejected: '重新绘制失败，请重试。', previous: ' 下方为此前生成的图纸。',
  failed: '本次出图失败。', check: '请检查绘图参数后重试。',
}

/**
 * @param api Desktop drawing bridge.
 * @param sessionId Conversation owning the subscribed events.
 * @returns Progress and retry controls scoped to the latest accepted failure.
 */
export function useRedraw(api: LocalCadApi | undefined, sessionId: string) {
  const [progress, setProgress] = useState<Progress>()
  const [failure, setFailure] = useState<Failure>()
  const sequence = useRef(0)
  const pending = useRef<Failure | undefined>(undefined)
  const accept = useCallback((event: LocalEvent, stage: Progress | undefined) => {
    setProgress(stage)
    pending.current = undefined
    if (event.type === 'local-failed') {
      setFailure({ id: ++sequence.current, event, pending: false })
    } else {
      setFailure(undefined)
    }
  }, [])

  const redraw = useCallback(async () => {
    if (!api || !failure?.event.canRedraw || pending.current) return
    const { id, event } = failure
    pending.current = failure
    setFailure({ id, event, pending: true })
    try {
      // The acknowledgement can precede progress or arrive after the terminal event.
      await api.cadDrawing({ action: 'local-redraw', sessionId, jobId: event.jobId })
    } catch (cause) {
      if (pending.current !== failure) return
      pending.current = undefined
      setFailure({ id, event, pending: false, error: drawingFailure(cause, copy.rejected) })
    }
  }, [api, failure, sessionId])
  return { progress, accept, failure, redraw }
}

function describe({ label, expected, actual, unit }: ReadbackDiff) {
  const suffix = unit === '°' ? unit : ' ' + unit
  return `${label}与要求不符，要求 ${expected}${suffix}，回读 ${actual}${suffix}。`
}

/**
 * @param props One failed attempt and the availability of earlier files.
 * @returns The failure summary, optional measurements and permitted retry action.
 */
export function Redraw({ failure, redraw, hasDrawing }: {
  failure: Failure
  redraw: () => Promise<void>
  hasDrawing: boolean
}) {
  const [open, setOpen] = useState(false)
  const toggle = useCallback(() => { setOpen(value => !value) }, [])
  const submit = useCallback(() => { void redraw() }, [redraw])
  const { event, pending, error } = failure
  const differences = event.readbackDiff ?? []
  const first = differences[0]
  const summary = first ? describe(first) : copy.failed + drawingFailure(event.text, copy.check)
  return <div>
    <p className={fields.invalid} role="alert">
      <span>{open && first ? `DWG 回读发现 ${differences.length} 项差异。` : summary}</span>{hasDrawing && copy.previous}
      {error && <span>{error}</span>}
    </p>
    {(first || event.canRedraw) && <div className={fields.head}>
      {first && <div><DisclosureRow title={copy.details} icon={<IconChevronDownOutlineRegular size={16} />}
        expandable expandOnRowClick open={open} onToggle={toggle} /></div>}
      {event.canRedraw && <DesktopSettingsButton disabled={pending} onClick={submit}>
        {pending ? <StateDot state="ongoing" size={16} /> : <IconRefreshOutlineRegular size={16} />}
        <span aria-live="polite" aria-atomic="true">{pending ? copy.waiting : copy.retry}</span>
      </DesktopSettingsButton>}
    </div>}
    {open && first && <ol className={fields.hint}>
      {differences.map(describe).map(message => <li key={message}>{message}</li>)}
    </ol>}
  </div>
}
