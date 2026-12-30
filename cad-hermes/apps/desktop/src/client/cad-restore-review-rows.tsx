import { useCallback, type ChangeEvent } from 'react'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx'
import { Checkbox } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Checkbox.tsx'
import risk from '@deepseek-ai/dsh-client-ui-primitives/src/client/RiskConfirmation.module.css'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import type { RestoreReviewCopy } from './cad-restore-review-copy.ts'
import { RestoreButton, RestoreSelect } from './cad-restore-review-controls.tsx'
import type { RestoreDimensionEdit, RestoreDraft } from './cad-restore-review-types.ts'

type Dimension = RestoreDraft['recognition']['dimensions'][number]
type Entity = RestoreDraft['recognition']['entities'][number]
type Unit = RestoreDimensionEdit['unit']
type Decision = 'accepted' | 'ignored'
type SourceProps = {
  item: Dimension | Entity
  draft: RestoreDraft
  copy: RestoreReviewCopy
  locate: (region: Dimension['sourceRegion']) => void
}

function SourcePosition({ item, draft, copy, locate }: SourceProps) {
  const showRegion = useCallback(() => { locate(item.sourceRegion) }, [item.sourceRegion, locate])
  const page = draft.recognition.pages.find(value => value.id === item.pageId)
  const file = draft.recognition.sourceFiles.find(value => value.attachmentId === page?.sourceAttachmentId)
  if (!page || !file) return <p className={fields.invalid} role="alert">{copy.sourceMissing}</p>
  return <div className="halv-restore-source-position">
    <p className={risk.description}>{file.name} · {copy.pagePrefix} {page.pageNumber} {copy.pageSuffix} · {copy.bounds}{' '}
      [{item.sourceRegion.bounds.map(value => Number(value.toFixed(2))).join(', ')}]{' '}
      {page.coordinateSpace === 'image-pixels' ? copy.pixels : copy.points}
      {' · '}{copy.confidence} {Math.round(item.confidence * 100)}%</p>
    <RestoreButton onClick={showRegion}>{copy.locate}</RestoreButton>
  </div>
}

type DimensionProps = SourceProps & {
  item: Dimension
  edit: RestoreDimensionEdit
  disabled: boolean
  unitChoices: {
    value: Unit
    label: string
  }[]
  update: (id: string, change: Partial<RestoreDimensionEdit>) => void
}

/** Edit one dimension while keeping the source coordinates available for review. */
export function DimensionRow({ item, edit, draft, copy, locate, disabled, unitChoices, update }: DimensionProps) {
  const changeValue = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    update(item.id, { value: event.currentTarget.value })
  }, [item.id, update])
  const changeUnit = useCallback((unit: Unit) => { update(item.id, { unit }) }, [item.id, update])
  const confirm = useCallback((accepted: boolean) => { update(item.id, { accepted }) }, [item.id, update])
  const dimensionLabel = `${copy[item.kind]} · ${item.id}`
  return <div className={fields.field} role="group" aria-label={dimensionLabel} aria-disabled={disabled}>
    <span className={fields.label}>{dimensionLabel}</span>
    <SourcePosition item={item} draft={draft} copy={copy} locate={locate} />
    <p className={fields.hint}>{item.source === 'printed-dimension' ? copy.printed : copy.userBaseline}</p>
    <div className="halv-restore-toolbar">
      <label className="halv-restore-field">
        <span className={fields.label}>{copy.value}</span>
        <Input type="number" step="any" min="0" value={edit.value} disabled={disabled}
          aria-invalid={edit.value.trim() === '' || !Number.isFinite(Number(edit.value)) || Number(edit.value) <= 0}
          onChange={changeValue} />
      </label>
      <label className="halv-restore-field">
        <span className={fields.label}>{copy.unit}</span>
        <RestoreSelect label={`${copy.unit} ${item.id}`} value={edit.unit}
          choices={unitChoices} disabled={disabled} onChange={changeUnit} />
      </label>
    </div>
    <Checkbox label={copy.accepted} checked={edit.accepted} disabled={disabled} onChange={confirm} />
  </div>
}

type EntityProps = SourceProps & {
  item: Entity
  edit: Decision | undefined
  disabled: boolean
  update: (id: string, value: Decision) => void
}

/** Show the current review decision for one recognized entity. */
export function EntityRow({ item, edit, draft, copy, locate, disabled, update }: EntityProps) {
  const change = useCallback((value: Decision) => { update(item.id, value) }, [item.id, update])
  const saved = draft.entityReviews[item.id]
  const value = edit ?? (saved === 'accepted' || saved === 'ignored' ? saved : null)
  return <div className={fields.field}>
    <span className={fields.label}>
      {item.geometry.type === 'text' ? item.geometry.value : `${copy[item.geometry.type]} · ${item.id}`}
    </span>
    <SourcePosition item={item} draft={draft} copy={copy} locate={locate} />
    <RestoreSelect label={`${copy.pending} ${item.id}`} placeholder={copy.pending} value={value} disabled={disabled}
      choices={[{ value: 'accepted', label: copy.accept }, { value: 'ignored', label: copy.ignore }]} onChange={change} />
  </div>
}
