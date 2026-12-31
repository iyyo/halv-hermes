import { useCallback } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import { CadDisclosure } from './cad-restore-review-controls.tsx'

export type PartReviewStatus = 'pending' | 'accepted'

export type PartReviewPart = {
  id: string
  name: string
  category: string
  view: string
  sectionStatus: string
  materialOrCavityStatus: string
  sourceCount: number
  confidence: number
  status: PartReviewStatus
}

export type PartReviewChange = {
  id: string
  status: PartReviewStatus
}

export type PartReviewProps = {
  parts: readonly PartReviewPart[]
  zh: boolean
  disabled: boolean
  onChange: (change: PartReviewChange) => void
}

type Copy = {
  title: string
  processing: string
  empty: string
  part: string
  category: string
  view: string
  section: string
  materialOrCavity: string
  sources: string
  confidence: string
  pending: string
  accepted: string
  accept: string
  markPending: string
}

function copy(zh: boolean, count: number): Copy {
  return zh ? {
    title: `部件审阅 · ${count}`,
    processing: '正在处理部件识别，操作暂不可用。',
    empty: '暂无可审阅部件。',
    part: '部件', category: '类别', view: '视图', section: '剖切',
    materialOrCavity: '材料/空腔', sources: '来源', confidence: '置信度',
    pending: '待确认', accepted: '已接受', accept: '接受', markPending: '标记待确认',
  } : {
    title: `Part review · ${count}`,
    processing: 'Part recognition is in progress. Actions are temporarily unavailable.',
    empty: 'No parts are available for review.',
    part: 'Part', category: 'Category', view: 'View', section: 'Section',
    materialOrCavity: 'Material / cavity', sources: 'Sources', confidence: 'Confidence',
    pending: 'Pending confirmation', accepted: 'Accepted', accept: 'Accept', markPending: 'Mark pending',
  }
}

function confidenceLabel(confidence: number) {
  if (!Number.isFinite(confidence)) return '—'
  const percentage = confidence > 1 ? confidence : confidence * 100
  return `${Math.round(percentage)}%`
}

function PartRow({ part, labels, disabled, onChange }: {
  part: PartReviewPart
  labels: Copy
  disabled: boolean
  onChange: PartReviewProps['onChange']
}) {
  const accepted = part.status === 'accepted'
  const nextStatus: PartReviewStatus = accepted ? 'pending' : 'accepted'
  const change = useCallback(() => { onChange({ id: part.id, status: nextStatus }) }, [nextStatus, onChange, part.id])
  const statusLabel = accepted ? labels.accepted : labels.pending

  return <div className={fields.field} role="group" aria-label={`${labels.part} ${part.name}`} aria-disabled={disabled}>
    <div className={fields.head}>
      <StateDot state={disabled ? 'ongoing' : accepted ? 'done' : 'warning'} />
      <span className={fields.label}>{part.name}</span>
      <span className={accepted ? fields.hint : fields.invalid}>{statusLabel}</span>
    </div>
    <div className="halv-restore-toolbar">
      <span className={fields.hint}>{labels.category} {part.category}</span>
      <span className={fields.hint}>{labels.view} {part.view}</span>
      <span className={fields.hint}>{labels.section} {part.sectionStatus}</span>
    </div>
    <div className="halv-restore-toolbar">
      <span className={fields.hint}>{labels.materialOrCavity} {part.materialOrCavityStatus}</span>
      <span className={fields.hint}>{labels.sources} {part.sourceCount}</span>
      <span className={fields.hint}>{labels.confidence} {confidenceLabel(part.confidence)}</span>
    </div>
    <div className="halv-restore-toolbar">
      <Button size="sm" variant={accepted ? 'outline' : 'primary'} disabled={disabled} onClick={change}
        aria-label={`${accepted ? labels.markPending : labels.accept} ${part.name}`}>
        {accepted ? labels.markPending : labels.accept}
      </Button>
    </div>
  </div>
}

/** Display recognized parts and return only explicit review status changes. */
export function PartReview({ parts, zh, disabled, onChange }: PartReviewProps) {
  const labels = copy(zh, parts.length)
  return <CadDisclosure title={labels.title} defaultOpen>
    <div aria-busy={disabled} aria-disabled={disabled}>
      {disabled && <div className="halv-restore-toolbar" role="status">
        <StateDot state="ongoing" size={14} />
        <span className={fields.hint}>{labels.processing}</span>
      </div>}
      {parts.length === 0
        ? <p className={fields.hint} role="status">{labels.empty}</p>
        : parts.map(part => <PartRow key={part.id} part={part} labels={labels} disabled={disabled} onChange={onChange} />)}
    </div>
  </CadDisclosure>
}
