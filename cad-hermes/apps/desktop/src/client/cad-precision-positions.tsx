import { useState, type RefObject } from 'react'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import type { PrecisionReview } from '../cad-precision-contract.ts'
import { sourceFormat } from './cad-precision-source.ts'
import { RestoreSelect } from './cad-restore-review-controls.tsx'
import { restoreReviewApi, type RestoreReviewApi } from './cad-restore-review-types.ts'
import { SourceBalloonWorkspace } from './cad-source-balloon-workspace.tsx'
import type { PositionGroup } from './cad-source-location-state.ts'

type Props = {
  sessionId: string
  review: PrecisionReview | undefined
  zh: boolean
  disabled: boolean
  fallbackFocus: RefObject<HTMLElement | null>
}

function groupLabel(group: PositionGroup, zh: boolean) {
  return `${group.group} · ${group.holes.length} ${zh ? '孔' : 'holes'} · ${group.text}`
}

/** Keep the open draft mounted when a background review changes the next drawing to open. */
export function PrecisionPositions({ sessionId, review, zh, disabled, fallbackFocus }: Props) {
  const [selection, setSelection] = useState<string>()
  const api: Pick<RestoreReviewApi, 'cadDrawing'> | undefined = restoreReviewApi()
  if (!api) return null
  const source = review?.balloonSource
  const choices = review && source ? source.groups.map(group => ({
    value: JSON.stringify([review.jobId, source.id, group.group, group.x, group.y, group.text]),
    label: groupLabel(group, zh),
    group,
  })) : []
  const selected = choices.find(item => item.value === selection) ?? choices[0]
  const upload = review && source && !disabled ? { id: source.id, name: source.name, precisionJobId: review.jobId } : undefined
  return <div hidden={!source} className={source && 'halv-restore-toolbar'} role="group"
    aria-label={zh ? '精度审阅原图气泡' : 'Precision review drawing balloons'}>
    {source && !selected && <span className={fields.label}>{sourceFormat(source.name)} {zh ? '原图' : 'original'}</span>}
    {selected && (choices.length > 1
      ? <RestoreSelect label={zh ? '位置度孔组' : 'Position tolerance group'} value={selected.value}
        choices={choices} disabled={disabled} onChange={setSelection} />
      : <span className={fields.label}>{selected.label}</span>)}
    <SourceBalloonWorkspace api={api} sessionId={sessionId} upload={upload} choices={[]} focusGroup={selected?.group}
      fallbackFocus={fallbackFocus} />
  </div>
}
