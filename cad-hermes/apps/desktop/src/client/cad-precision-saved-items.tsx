import { useCallback, useRef, useState, type RefObject } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { precisionReview, type InspectionPosition, type PrecisionItem, type PrecisionReview } from '../cad-precision-contract.ts'
import type { InspectionOperation } from './cad-precision-inspection.tsx'
import { PrecisionSheetPreview } from './cad-precision-sheet-preview.tsx'
import { restoreReviewApi } from './cad-restore-review-types.ts'

type SavedProps = {
  review: PrecisionReview
  zh: boolean
  disabled: boolean
  selected: string
  onSelect: (id: string) => void
  preview: RefObject<HTMLDivElement | null>
}

type PreviewProps = SavedProps & {
  sessionId: string
  run: (operation: InspectionOperation) => Promise<boolean>
  onEdit: () => void
  onIssues: (revision: number, ids: string[]) => void
  onLoading: (loading: boolean) => void
}

function signed(value: number) {
  return value > 0 ? '+' + String(value) : String(value)
}

function scrollToPreview(preview: SavedProps['preview'], block: ScrollLogicalPosition) {
  if (typeof Element.prototype.scrollIntoView === 'function') {
    preview.current?.scrollIntoView({ block })
  }
}

function SavedItem({ item, number, selected, onSelect, disabled, zh, units, diameter }: {
  item: PrecisionItem
  number: number
  selected: boolean
  onSelect: SavedProps['onSelect']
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

/** @param props Current saved rows and review actions. @returns The preview with position editing for this revision. */
export function PrecisionSavedPreview({ run, preview, onIssues, ...props }: PreviewProps) {
  const { review, zh, disabled, sessionId } = props
  const [failed, setFailed] = useState(false)
  const { jobId, revision } = review
  const firstView = useRef(true)
  const showSheet = useCallback((version: number, ids: string[]) => {
    onIssues(version, ids)
    if (!firstView.current) return
    firstView.current = false
    scrollToPreview(preview, 'start')
  }, [onIssues, preview])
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
  return <div ref={preview}>
    {failed && <p role="alert" className={fields.invalid}>{zh
      ? '气泡位置保存失败，请刷新核对后重试。' : 'Could not save the balloon position. Refresh and retry.'}</p>}
    <PrecisionSheetPreview {...props} run={run} onPosition={onPosition} onIssues={showSheet} />
  </div>
}

/** @param props Saved values and source choices. @returns Rows linked to the active preview. */
export function PrecisionSavedItems({ review, selected, onSelect, zh, disabled, choices, preview }: SavedProps & {
  choices: { id: string; diameter: number }[]
}) {
  const items = review.inspectionItems ?? []
  const selectRow = useCallback((id: string) => {
    onSelect(id)
    scrollToPreview(preview, 'nearest')
  }, [onSelect, preview])
  return <>
    <span className={fields.label}>{zh ? '已保存检验特性' : 'Saved features'} · {items.length}</span>
    {items.map((item, index) => <SavedItem key={item.id} item={item} number={review.inspectionNumbers?.[item.id] ?? index + 1}
      selected={item.id === selected} onSelect={selectRow} disabled={disabled} zh={zh} units={review.units}
      diameter={choices.find(entry => entry.id === item.id)?.diameter} />)}
  </>
}
