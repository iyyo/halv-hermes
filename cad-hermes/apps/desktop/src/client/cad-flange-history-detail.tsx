/** The ticket and its repair snapshots stay readable even when the local drawing is unavailable. */
import type { MouseEventHandler } from 'react'
import { Dialog } from '@animate-ui/react/primitives/base-ui/dialog'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Tag.tsx'
import section from '@deepseek-ai/dsh-client-ui-primitives/src/client/DetailDocument.module.css'
import quote from '@deepseek-ai/dsh-client-ui-primitives/src/client/QuotePreview.module.css'
import confirmation from '@deepseek-ai/dsh-client-ui-primitives/src/client/RiskConfirmation.module.css'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { balloonLocation, ticketActions, ticketStates, type feedbackDetail } from '../cad-feedback-contract.ts'
import { FlangeScreenshot } from './cad-flange-attachment.tsx'
import type { useFlangeVersions } from './cad-flange-versions.ts'

type Detail = ReturnType<typeof feedbackDetail.parse>
type Repair = NonNullable<Detail['events'][number]['repair']>
type Navigation = {
  choices: ReturnType<typeof useFlangeVersions>['choices'] | undefined
  disabled: boolean
  onLocate: MouseEventHandler<HTMLButtonElement>
}

const zh = {
  repair: '修复版', compare: '对比修复版', regression: '回归结论', unchanged: '未检测到检验项变化',
  missing: '本机找不到这张图纸的修复版，无法对比',
  mismatch: '修复版的父版与工单原图不一致，无法对比',
}
const en: typeof zh = {
  repair: 'Repair', compare: 'Compare repair', regression: 'Regression result', unchanged: 'No inspection changes detected',
  missing: 'This repair is unavailable locally for this drawing.',
  mismatch: 'The repair is based on a different revision from the reported drawing.',
}

/** @param value Ticket or drawing timestamp. @returns Minute precision used throughout the ticket history. */
export function feedbackTime(value: string) {
  return value.replace('T', ' ').slice(0, 16)
}

function currentRepair({ ticket, events }: Detail) {
  const latest = events.at(-1)
  if (latest?.revision !== ticket.revision) return
  if (ticket.state === 'REVIEW' && latest.action === 'SUBMIT') return latest.repair
  if (ticket.state !== 'RESOLVED' || latest.action !== 'ACCEPT') return

  // Acceptance covers only the preceding submission, which may be a note without a repair.
  const submission = events.at(-2)
  if (submission?.action !== 'SUBMIT' || submission.revision !== latest.revision - 1) return
  return submission.repair
}

function RepairRecord({ repair, sourceId, choices, disabled, onLocate }: Navigation & { repair: Repair; sourceId: string }) {
  const lang = document.documentElement.lang
  const copy = !lang || lang.startsWith('zh') ? zh : en
  const local = choices?.find(choice => choice.value === repair.jobId)
  const available = local?.parentId === sourceId
  const changes = repair.changes.map(({ name, before, after }) => `${name} ${before} → ${after}`)
  return <div className={fields.field}>
    <div className={fields.head}>
      <span className={fields.label}>{copy.repair}{local && ' · ' + local.label}</span>
      {available && <Dialog.Close disabled={disabled} value={repair.jobId} onClick={onLocate}
        render={<Button size="sm" variant="outline" />}>{copy.compare}</Dialog.Close>}
    </div>
    {choices && !available && <p className={confirmation.description}>{local ? copy.mismatch : copy.missing}</p>}
    <div className={quote.summaryBody}>{changes.length ? changes.join('\n') : copy.unchanged}</div>
    <div className={quote.summaryBody}><span className={fields.label}>{copy.regression}　</span>{repair.regression}</div>
    <div className={quote.summaryBody}>
      <span className={fields.hint}>{feedbackTime(repair.createdAt)} · {repair.jobId}</span>
    </div>
  </div>
}

/**
 * @param props Ticket, its original hole and optional local revisions for the flange workspace.
 * @returns The original report and the notes, changes and regression result for each submission.
 */
export function FlangeHistoryDetail({ detail, hole, ...navigation }: Navigation & { detail: Detail; hole: string | undefined }) {
  const { ticket, events, attachment } = detail
  const current = currentRepair(detail)
  return <>
    <div className={fields.head}>
      <span className={fields.label}>{ticket.category}</span>
      <Tag tone="info">{ticketStates[ticket.state]}</Tag>
      {hole && navigation.choices && <Dialog.Close disabled={navigation.disabled} render={<Button size="sm" variant="outline" />}
        onClick={navigation.onLocate}>
        定位{hole}{ticket.region && '及选区'}
      </Dialog.Close>}
    </div>
    {ticket.balloon && <div className={quote.summaryBody}><p className={fields.hint}>
      {balloonLocation(ticket.balloon)} · 特性 ID {ticket.balloon.itemId}
    </p></div>}
    <div className={quote.summaryBody}>{ticket.description}</div>
    {ticket.expected && <div className={confirmation.description}>期望值　{ticket.expected}</div>}
    {current && <ul className={quote.summary}>
      <li className={section.section}>
        <RepairRecord repair={current} sourceId={ticket.drawingId} {...navigation} />
      </li>
    </ul>}
    {attachment && <FlangeScreenshot image={attachment} />}
    {events.length > 0 && <ol className={section.section}>{events.map(event => <li key={event.revision}>
      <span className={fields.label}>{ticketActions[event.action]} · {feedbackTime(event.createdAt)}</span>
      <div className={quote.summaryBody}>{event.note}</div>
      {event.repair && event.repair !== current &&
        <RepairRecord repair={event.repair} sourceId={ticket.drawingId} {...navigation} />}
    </li>)}</ol>}
  </>
}
