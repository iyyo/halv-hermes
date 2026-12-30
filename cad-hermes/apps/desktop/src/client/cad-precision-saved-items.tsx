import { useCallback, useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { precisionReview, type InspectionPosition, type PrecisionItem, type PrecisionReview } from '../cad-precision-contract.ts'
import type { InspectionOperation } from './cad-precision-inspection.tsx'
import { PrecisionSheetPreview } from './cad-precision-sheet-preview.tsx'
import { restoreReviewApi } from './cad-restore-review-types.ts'

type Props = {
  sessionId: string
  review: PrecisionReview
  zh: boolean
  disabled: boolean
  selected: string
  onSelect: (id: string) => void
  onEdit: () => void
  onIssues: (revision: number, ids: string[]) => void
  onLoading: (loading: boolean) => void
}

function signed(value: number) {
  return value > 0 ? '+' + String(value) : String(value)
}

function SavedItem({ item, number, selected, onSelect, disabled, zh, units, diameter }: {
  item: PrecisionItem
  number: number
  selected: boolean
  onSelect: Props['onSelect']
  disabled: boolean
  zh: boolean
  units: string
  diameter: number | undefined
}) {
  const select = useCallback(() => { onSelect(item.id) }, [onSelect, item.id])
  return <div className="halv-restore-toolbar">
    <Button size="sm" aria-pressed={selected} variant={selected ? 'outline' : 'ghost'}
      disabled={disabled || !diameter} onClick={select}>{number} · {item.name} · {item.id}</Button>
    <span className={fields.hint}>Ø{diameter ?? '—'} {units}</span>
    <span className={fields.hint}>{zh ? '下偏差' : 'Lower'} {signed(item.lower)} · {zh ? '上偏差' : 'Upper'} {signed(item.upper)} {units}</span>
    <span className={fields.hint}>{item.basis}</span>
  </div>
}

/** The preview and list refer to saved rows, even while another circle has pending edits. */
export function PrecisionSavedItems({ choices, run, ...props }: Props & {
  run: (operation: InspectionOperation) => Promise<boolean>
  choices: { id: string; diameter: number; blocked: string | undefined }[]
}) {
  const { review, selected, onSelect, zh, disabled } = props
  const items = review.inspectionItems ?? []
  const [open, setOpen] = useState(false)
  const [failed, setFailed] = useState(false)
  const { sessionId } = props
  const { jobId, revision } = review
  const onPosition = useCallback(async (id: string, position: InspectionPosition | null) => {
    if (disabled) return false
    setFailed(false)
    const accepted = await run(async () => {
      const next = precisionReview.parse(await restoreReviewApi()?.cadDrawing({
        action: 'precision-position-save', sessionId, jobId, revision, id, position,
      }))
      const actual = next.inspectionPositions?.[id]
      if (!next.inspectionItems?.some(item => item.id === id) ||
          actual?.x !== position?.x || actual?.y !== position?.y) throw new Error('invalid_position_save')
      return next
    })
    setFailed(!accepted)
    return accepted
  }, [disabled, run, sessionId, jobId, revision])
  const preview = useRef<HTMLDivElement>(null)
  const selectRow = useCallback((id: string) => {
    onSelect(id)
    preview.current?.scrollIntoView({ block: 'nearest' })
  }, [onSelect])
  const toggle = useCallback(() => {
    if (!open && items[0] && !items.some(item => item.id === selected)) onSelect(items[0].id)
    setOpen(!open)
  }, [open, items, selected, onSelect])
  const available = items.length > 0 && items.every(item => choices.some(entry => entry.id === item.id && !entry.blocked))
  return <>
    <div className="halv-restore-toolbar">
      <span className={fields.label}>{zh ? '已保存检验特性' : 'Saved features'} · {items.length}</span>
      {available && <Button size="sm" variant="outline" disabled={disabled} aria-expanded={open} onClick={toggle}>
        {open ? (zh ? '收起气泡图' : 'Hide balloons') : (zh ? '预览气泡图' : 'Preview balloons')}
      </Button>}
    </div>
    {failed && <p role="alert" className={fields.invalid}>{zh
      ? '气泡位置保存失败，请刷新核对后重试。' : 'Could not save the balloon position. Refresh and retry.'}</p>}
    {available && open && <div ref={preview}><PrecisionSheetPreview {...props} run={run} onPosition={onPosition} /></div>}
    {items.map((item, index) => <SavedItem key={item.id} item={item} number={review.inspectionNumbers?.[item.id] ?? index + 1}
      selected={item.id === selected} onSelect={selectRow} disabled={disabled} zh={zh} units={review.units}
      diameter={choices.find(entry => entry.id === item.id)?.diameter} />)}
  </>
}
