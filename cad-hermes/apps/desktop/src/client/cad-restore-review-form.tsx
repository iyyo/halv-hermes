/** Editable recognition dimensions and their source coordinates. */
import { useState } from 'react'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx'
import { Checkbox } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Checkbox.tsx'
import type { RestoreReviewCopy } from './cad-restore-review-copy.ts'
import { CadDisclosure, RestoreButton, RestoreSelect } from './cad-restore-review-controls.tsx'
import { validRestoreDimensions, type RestoreDimensionEdit, type RestoreDraft } from './cad-restore-review-types.ts'
import { RestoreSourcePreview } from './cad-restore-source-preview.tsx'

type Unit = RestoreDraft['recognition']['units']
type Props = {
  sessionId: string
  draft: RestoreDraft
  copy: RestoreReviewCopy
  disabled: boolean
  busy: 'save' | 'generate' | undefined
  submit(kind: 'save' | 'generate', payload: Record<string, unknown>): Promise<boolean>
}

function SourcePosition({ item, draft, copy, locate }: {
  item: RestoreDraft['recognition']['dimensions'][number] | RestoreDraft['recognition']['entities'][number]
  draft: RestoreDraft; copy: RestoreReviewCopy; locate(): void
}) {
  const page = draft.recognition.pages.find(value => value.id === item.pageId)
  const file = draft.recognition.sourceFiles.find(value => value.attachmentId === page?.sourceAttachmentId)
  if (!page || !file) return <p role="alert">{copy.sourceMissing}</p>
  return <div className="halv-restore-source-position"><p className="halv-restore-position">{file.name} · {copy.pagePrefix} {page.pageNumber} {copy.pageSuffix} · {copy.bounds}{' '}
    [{item.sourceRegion.bounds.map(value => Number(value.toFixed(2))).join(', ')}] {page.coordinateSpace === 'image-pixels' ? copy.pixels : copy.points}
    {' · '}{copy.confidence} {Math.round(item.confidence * 100)}%</p><RestoreButton onClick={locate}>{copy.locate}</RestoreButton></div>
}

/** Keep edits local until explicit review submission, then enable generation. */
export function RestoreReviewForm({ sessionId, draft, copy, disabled, busy, submit }: Props) {
  const { recognition } = draft
  const [pageId, setPageId] = useState(recognition.pages[0]?.id ?? '')
  const [units, setUnits] = useState<Unit>(recognition.units)
  const [edits, setEdits] = useState<RestoreDimensionEdit[]>(() => recognition.dimensions.map(item => ({
    id: item.id, value: String(item.value), unit: item.unit, accepted: draft.dimensionReviews[item.id] === 'accepted',
  })))
  const [entityEdits, setEntityEdits] = useState<Record<string, 'accepted' | 'ignored'>>({})
  const [baselineId, setBaselineId] = useState('')
  const [dirty, setDirty] = useState(false)
  const [focusedRegion, setFocusedRegion] = useState<RestoreDraft['recognition']['dimensions'][number]['sourceRegion']>()
  const unitChoices = (['unknown', 'mm', 'cm', 'in'] as const).map(value => ({ value, label: copy[value] }))
  const valid = validRestoreDimensions(edits)
  const canGenerate = !disabled && !dirty && draft.state === 'reviewed'
  const page = recognition.pages.find(item => item.id === pageId)
  const source = recognition.sourceFiles.find(item => item.attachmentId === page?.sourceAttachmentId)
  const candidates = recognition.dimensions.filter(item => {
    const edit = edits.find(value => value.id === item.id)
    return 'measurement' in item && Boolean(item.measurement) && edit?.accepted && edit.unit !== 'unknown'
  })
  const pageEntities = recognition.entities.filter(item => item.pageId === pageId)
  const update = (id: string, change: Partial<RestoreDimensionEdit>) => {
    setEdits(current => current.map(item => item.id === id ? { ...item, ...change } : item))
    setDirty(true)
  }
  return <div className="halv-restore-content">
    <div className="halv-restore-toolbar">
      <RestoreSelect label={copy.page} value={pageId} choices={recognition.pages.map(item => ({ value: item.id,
        label: `${recognition.sourceFiles.find(file => file.attachmentId === item.sourceAttachmentId)?.name ?? item.id} · ${copy.pagePrefix} ${item.pageNumber} ${copy.pageSuffix}` }))}
        disabled={Boolean(busy)} onChange={setPageId} />
      <label className="halv-restore-field">{copy.units}<RestoreSelect label={copy.units} value={units} choices={unitChoices}
        disabled={disabled} onChange={value => { setUnits(value); setDirty(true) }} /></label>
    </div>
    <section className="halv-restore-source" aria-label={copy.source}>
      <h4>{copy.source}</h4><p>{copy.sourceHint}</p>
      {page && <p>{source?.name} · {copy.pagePrefix} {page.pageNumber} {copy.pageSuffix} · {page.width} × {page.height}{' '}
        {page.coordinateSpace === 'image-pixels' ? copy.pixels : copy.points}</p>}
    </section>
    {page && <RestoreSourcePreview sessionId={sessionId} jobId={draft.jobId} page={page} copy={copy} focusedRegion={focusedRegion} />}
    <section className="halv-restore-dimensions" aria-label={copy.dimensions}>
      <h4>{copy.dimensions}</h4>
      {!recognition.dimensions.some(item => item.pageId === pageId) && <p>{copy.noDimensions}</p>}
      {recognition.dimensions.filter(item => item.pageId === pageId).map(item => {
        const edit = edits.find(value => value.id === item.id)!
        return <fieldset key={item.id} className="halv-restore-dimension" aria-disabled={disabled}>
          <legend>{copy[item.kind]} · {item.id}</legend>
          <SourcePosition item={item} draft={draft} copy={copy} locate={() => setFocusedRegion(item.sourceRegion)} />
          <p>{item.source === 'printed-dimension' ? copy.printed : copy.userBaseline}</p>
          <div className="halv-restore-toolbar">
            <label className="halv-restore-field">{copy.value}<Input type="number" step="any" min="0" value={edit.value} disabled={disabled}
              aria-invalid={edit.value.trim() === '' || !Number.isFinite(Number(edit.value)) || Number(edit.value) <= 0}
              onChange={event => update(item.id, { value: event.currentTarget.value })} /></label>
            <label className="halv-restore-field">{copy.unit}<RestoreSelect label={`${copy.unit} ${item.id}`} value={edit.unit}
              choices={unitChoices} disabled={disabled} onChange={value => update(item.id, { unit: value })} /></label>
          </div>
          <Checkbox label={copy.accepted} checked={edit.accepted} disabled={disabled}
            onChange={accepted => update(item.id, { accepted })} />
        </fieldset>
      })}
    </section>
    {pageEntities.length > 0 && <CadDisclosure title={`${copy.pending} · ${pageEntities.length}`}>
      <RestoreButton disabled={disabled} onClick={() => {
        setEntityEdits(current => ({ ...current, ...Object.fromEntries(pageEntities.map(item => [item.id, 'accepted' as const])) }))
        setDirty(true)
      }}>{copy.confirmPage}</RestoreButton>
      {pageEntities.map(item => {
        const savedState = draft.entityReviews[item.id]
        const selectedState = entityEdits[item.id] ?? (savedState === 'accepted' || savedState === 'ignored' ? savedState : null)
        return <div className="halv-restore-entity" key={item.id}>
        <p>{item.geometry.type === 'text' ? item.geometry.value : `${copy[item.geometry.type]} · ${item.id}`}</p>
        <SourcePosition item={item} draft={draft} copy={copy} locate={() => setFocusedRegion(item.sourceRegion)} />
        <RestoreSelect label={`${copy.pending} ${item.id}`} placeholder={copy.pending} value={selectedState} disabled={disabled}
          choices={[{ value: 'accepted', label: copy.accept }, { value: 'ignored', label: copy.ignore }]}
          onChange={value => { setEntityEdits(current => ({ ...current, [item.id]: value })); setDirty(true) }} />
      </div>})}
    </CadDisclosure>}
    {!valid && <p role="alert">{copy.invalid}</p>}
    {dirty && <p role="status">{copy.changed}</p>}
    <div className="halv-restore-actions">
      <RestoreButton primary={dirty || draft.state !== 'reviewed'} disabled={disabled || !valid} onClick={() => { void submit('save', {
        units, dimensions: edits.map(item => ({ ...item, value: Number(item.value) })), entityReviews: entityEdits,
      }) }}>{busy === 'save' ? copy.saving : copy.save}</RestoreButton>
      {candidates.length > 0 && <>
        <RestoreSelect label={copy.noBaseline} placeholder={copy.noBaseline} value={baselineId || null} disabled={!canGenerate}
          choices={candidates.map(item => ({ value: item.id, label: `${item.id} · ${item.value} ${item.unit}` }))} onChange={setBaselineId} />
        <RestoreButton primary={canGenerate && Boolean(baselineId)} disabled={!canGenerate || !candidates.some(item => item.id === baselineId)}
          onClick={() => { void submit('generate', { mode: 'model_calibrated', baselineDimensionId: baselineId }) }}>{copy.generate}</RestoreButton>
      </>}
      <p>{copy.uncalibrated}</p>
      <RestoreButton primary={canGenerate && !baselineId} disabled={!canGenerate}
        onClick={() => { void submit('generate', { mode: 'estimated' }) }}>{copy.estimated}</RestoreButton>
    </div>
  </div>
}
