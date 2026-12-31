/** Editable recognition dimensions and their source coordinates. */
import { useCallback, useMemo, useState } from 'react'
import { Checkbox } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Checkbox.tsx'
import detail from '@deepseek-ai/dsh-client-ui-primitives/src/client/DetailDocument.module.css'
import modal from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.module.css'
import risk from '@deepseek-ai/dsh-client-ui-primitives/src/client/RiskConfirmation.module.css'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import form from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/SettingsForm.module.css'
import type { CadRestoreFeatureAssociation } from '../cad-restore-recognition.ts'
import { type CadRestorePartReviewState } from '../cad-restore-parts.ts'
import { detectedNtsPages } from '../cad-restore-scale.ts'
import type { RestoreReviewCopy } from './cad-restore-review-copy.ts'
import { CadDisclosure, RestoreButton, RestoreSelect } from './cad-restore-review-controls.tsx'
import { RestoreFeatureAssociations } from './cad-restore-feature-associations.tsx'
import { DimensionRow, EntityRow } from './cad-restore-review-rows.tsx'
import { validRestoreDimensions, type RestoreDimensionEdit, type RestoreDraft } from './cad-restore-review-types.ts'
import { RestoreSourcePreview } from './cad-restore-source-preview.tsx'
import { PartReview } from './cad-restore-part-review.tsx'
import { buildPartReviewRows, partReviewPayload } from './cad-restore-part-review-data.ts'

type Unit = RestoreDraft['recognition']['units']
type Props = {
  sessionId: string
  draft: RestoreDraft
  copy: RestoreReviewCopy
  zh: boolean
  disabled: boolean
  busy: 'save' | 'generate' | undefined
  submit: (kind: 'save' | 'generate', payload: Record<string, unknown>) => Promise<boolean>
}

/** Keep edits local until explicit review submission, then enable generation. */
export function RestoreReviewForm({ sessionId, draft, copy, zh, disabled, busy, submit }: Props) {
  const { recognition } = draft
  const [pageId, setPageId] = useState(recognition.pages[0]?.id ?? '')
  const [units, setUnits] = useState<Unit>(recognition.units)
  const [edits, setEdits] = useState<RestoreDimensionEdit[]>(() => recognition.dimensions.map(item => ({
    id: item.id, value: String(item.value), unit: item.unit, accepted: draft.dimensionReviews[item.id] === 'accepted',
  })))
  const [entityEdits, setEntityEdits] = useState<Record<string, 'accepted' | 'ignored'>>({})
  const [partEdits, setPartEdits] = useState<Record<string, CadRestorePartReviewState>>({})
  const [featureAssociationEdits, setFeatureAssociationEdits] = useState<Record<string, {
    itemType: 'entity' | 'dimension'
    itemId: string
    association: CadRestoreFeatureAssociation | null
  }>>({})
  const [baselineId, setBaselineId] = useState('')
  const [edited, setEdited] = useState(false)
  const detected = useMemo(() => detectedNtsPages(recognition), [recognition])
  const savedManual = (draft.notToScalePageIds ?? []).filter(id => !detected.has(id))
  const [manual, setManual] = useState(savedManual)
  const ntsChanged = manual.length !== savedManual.length || manual.some(id => !savedManual.includes(id))
  const dirty = edited || ntsChanged
  const partRows = useMemo(() => buildPartReviewRows(draft, partEdits, zh), [draft, partEdits, zh])
  const pendingPartCount = partRows.filter(item => item.status !== 'accepted').length
  const outputPages = new Set(recognition.entities
    .filter(item => (entityEdits[item.id] ?? draft.entityReviews[item.id]) !== 'ignored')
    .map(item => item.pageId))
  const hasNts = [...outputPages].some(id => detected.has(id) || manual.includes(id))
  const associationEdits = Object.fromEntries(Object.entries(featureAssociationEdits)
    .map(([key, value]) => [key, value.association]))
  const associationOf = (itemType: 'entity' | 'dimension', itemId: string, association: CadRestoreFeatureAssociation | undefined) =>
    Object.hasOwn(associationEdits, `${itemType}:${itemId}`) ? associationEdits[`${itemType}:${itemId}`] ?? undefined : association
  const editsById = new Map(edits.map(edit => [edit.id, edit]))
  const pendingAssociationCount = [
    ...recognition.entities.filter(item => outputPages.has(item.pageId) &&
      (entityEdits[item.id] ?? draft.entityReviews[item.id]) !== 'ignored' &&
      associationOf('entity', item.id, item.featureAssociation)?.needsConfirmation),
    ...recognition.dimensions.filter(item => outputPages.has(item.pageId) && draft.dimensionReviews[item.id] !== 'ignored' &&
      associationOf('dimension', item.id, item.featureAssociation)?.needsConfirmation),
  ].length
  const missingDiameterTargetCount = recognition.dimensions.filter((item) => {
    const edit = editsById.get(item.id)
    if (item.kind !== 'diameter' || !outputPages.has(item.pageId) || edit?.accepted !== true || draft.dimensionReviews[item.id] === 'ignored') return false
    const targetId = associationOf('dimension', item.id, item.featureAssociation)?.annotationTarget
    const target = recognition.entities.find(entity => entity.id === targetId)
    return !target || target.pageId !== item.pageId || (target.geometry.type !== 'circle' && target.geometry.type !== 'arc')
  }).length
  const calibrationBlocked = hasNts || outputPages.size !== 1 || pendingAssociationCount > 0 || pendingPartCount > 0
  const [focusedRegion, setFocusedRegion] = useState<RestoreDraft['recognition']['dimensions'][number]['sourceRegion']>()
  const unitChoices = (['unknown', 'mm', 'cm', 'in'] as const).map(value => ({ value, label: copy[value] }))
  const valid = validRestoreDimensions(edits)
  const ready = draft.state === 'reviewed' || draft.state === 'failed'
  const canGenerate = ready && !disabled && !dirty && outputPages.size > 0
  const page = recognition.pages.find(item => item.id === pageId)
  const source = recognition.sourceFiles.find(item => item.attachmentId === page?.sourceAttachmentId)
  const candidates = recognition.dimensions.filter((item) => {
    const edit = editsById.get(item.id)
    return outputPages.has(item.pageId) && Boolean(item.measurement) && edit?.accepted && edit.unit !== 'unknown'
  })
  const pages = recognition.pages.map((item) => {
    const file = recognition.sourceFiles.find(value => value.attachmentId === item.sourceAttachmentId)
    return { value: item.id, label: `${file?.name ?? item.id} · ${copy.pagePrefix} ${item.pageNumber} ${copy.pageSuffix}` }
  })
  const pageEntities = useMemo(() => recognition.entities.filter(item => item.pageId === pageId), [recognition.entities, pageId])
  const changeUnits = useCallback((value: Unit) => {
    setUnits(value)
    setEdited(true)
  }, [])
  const markPage = useCallback((checked: boolean) => {
    setManual(current => checked ? [...current, pageId] : current.filter(id => id !== pageId))
  }, [pageId])
  const update = useCallback((id: string, change: Partial<RestoreDimensionEdit>) => {
    setEdits(current => current.map(item => item.id === id ? { ...item, ...change } : item))
    setEdited(true)
  }, [])
  const confirmPage = useCallback(() => {
    const accepted = Object.fromEntries(pageEntities.map(item => [item.id, 'accepted' as const]))
    setEntityEdits(current => ({ ...current, ...accepted }))
    setEdited(true)
  }, [pageEntities])
  const updateEntity = useCallback((id: string, value: 'accepted' | 'ignored') => {
    setEntityEdits(current => ({ ...current, [id]: value }))
    setEdited(true)
  }, [])
  const updatePart = useCallback((change: { id: string; status: 'pending' | 'accepted' }) => {
    setPartEdits(current => ({ ...current, [change.id]: change.status === 'accepted' ? 'accepted' : 'needs_review' }))
    setEdited(true)
  }, [])
  const save = useCallback(() => {
    void submit('save', {
      units, dimensions: edits.map(item => ({ ...item, value: Number(item.value) })), entityReviews: entityEdits,
      partReviews: partReviewPayload(partRows),
      ...(Object.keys(featureAssociationEdits).length ? { featureAssociations: Object.values(featureAssociationEdits) } : {}),
      ...(ntsChanged ? { notToScalePageIds: manual } : {}),
    })
  }, [submit, units, edits, entityEdits, partRows, featureAssociationEdits, ntsChanged, manual])
  const updateFeatureAssociation = useCallback((itemType: 'entity' | 'dimension', itemId: string,
    association: CadRestoreFeatureAssociation | null) => {
    setFeatureAssociationEdits(current => ({ ...current, [`${itemType}:${itemId}`]: { itemType, itemId, association } }))
    setEdited(true)
  }, [])
  const generate = useCallback(() => {
    void submit('generate', { mode: 'model_calibrated', baselineDimensionId: baselineId })
  }, [submit, baselineId])
  const estimate = useCallback(() => {
    void submit('generate', { mode: 'estimated' })
  }, [submit])
  return <div className={detail.section}>
    <div className="halv-restore-toolbar">
      <RestoreSelect label={copy.page} value={pageId} choices={pages} disabled={Boolean(busy)} onChange={setPageId} />
      <label className="halv-restore-field">
        <span className={fields.label}>{copy.units}</span>
        <RestoreSelect label={copy.units} value={units} choices={unitChoices}
          disabled={disabled} onChange={changeUnits} />
      </label>
    </div>
    <section className={fields.field} aria-label={copy.source}>
      <h4 className={modal.title}>{copy.source}</h4>
      <p className={fields.hint}>{copy.sourceHint}</p>
      {page && <p className={risk.description}>
        {source?.name} · {copy.pagePrefix} {page.pageNumber} {copy.pageSuffix} · {page.width} × {page.height}{' '}
        {page.coordinateSpace === 'image-pixels' ? copy.pixels : copy.points}
      </p>}
      {page && <Checkbox label={copy.nts} disabled={disabled || detected.has(pageId)}
        checked={detected.has(pageId) || manual.includes(pageId)}
        onChange={markPage} />}
      {detected.has(pageId) && <p className={fields.hint}>{copy.ntsDetected}</p>}
    </section>
    {page && <RestoreSourcePreview sessionId={sessionId} jobId={draft.jobId} page={page} copy={copy} focusedRegion={focusedRegion} />}
    <RestoreFeatureAssociations draft={draft} pageId={pageId} copy={copy} disabled={disabled} edits={associationEdits}
      locate={setFocusedRegion} update={updateFeatureAssociation} />
    <PartReview parts={partRows} zh={zh} disabled={disabled || Boolean(busy)} onChange={updatePart} />
    <section className={form.form} aria-label={copy.dimensions}>
      <h4 className={modal.title}>{copy.dimensions}</h4>
      {!recognition.dimensions.some(item => item.pageId === pageId) && <p className={fields.hint}>{copy.noDimensions}</p>}
      {recognition.dimensions.filter(item => item.pageId === pageId).map((item) => {
        const edit = editsById.get(item.id)
        return edit && <DimensionRow key={item.id} item={item} draft={draft} copy={copy} edit={edit}
          disabled={disabled} unitChoices={unitChoices} locate={setFocusedRegion} update={update} />
      })}
    </section>
    {pageEntities.length > 0 && <CadDisclosure title={`${copy.pending} · ${pageEntities.length}`}>
      <RestoreButton disabled={disabled} onClick={confirmPage}>{copy.confirmPage}</RestoreButton>
      {pageEntities.map(item => <EntityRow key={item.id} item={item} draft={draft} copy={copy} edit={entityEdits[item.id]}
        disabled={disabled} locate={setFocusedRegion} update={updateEntity} />)}
    </CadDisclosure>}
    {!valid && <p className={fields.invalid} role="alert">{copy.invalid}</p>}
    {dirty && <p className={risk.description} role="status">{copy.changed}</p>}
    {hasNts && <p className={fields.hint}>{copy.ntsBlocked}</p>}
    {outputPages.size > 1 && <p className={fields.hint}>{copy.multiplePages}</p>}
    {pendingAssociationCount > 0 && <p className={fields.hint}>{copy.associationBlocked}</p>}
    {pendingPartCount > 0 && <p className={fields.hint}>{copy.partReviewBlocked}</p>}
    {missingDiameterTargetCount > 0 && <p className={fields.invalid} role="alert">{copy.diameterTargetBlocked}</p>}
    <div className="halv-restore-actions">
      <RestoreButton primary={dirty || !ready} disabled={disabled || !valid} onClick={save}>
        {busy === 'save' ? copy.saving : copy.save}
      </RestoreButton>
      {candidates.length > 0 && <>
        <RestoreSelect label={copy.noBaseline} placeholder={copy.noBaseline} value={baselineId || null}
          disabled={!canGenerate || calibrationBlocked}
          choices={candidates.map(item => ({ value: item.id, label: `${item.id} · ${item.value} ${item.unit}` }))} onChange={setBaselineId} />
        <RestoreButton primary={canGenerate && !calibrationBlocked && missingDiameterTargetCount === 0 && Boolean(baselineId)}
          disabled={!canGenerate || calibrationBlocked || missingDiameterTargetCount > 0 ||
            !candidates.some(item => item.id === baselineId)}
          onClick={generate}>{copy.generate}</RestoreButton>
      </>}
      {outputPages.size === 0 ? <p className={fields.invalid} role="alert">{copy.noOutput}</p> :
        <p className={fields.hint}>{copy.uncalibrated}</p>}
      <RestoreButton primary={canGenerate && (calibrationBlocked || !baselineId) && missingDiameterTargetCount === 0}
        disabled={!canGenerate || missingDiameterTargetCount > 0}
        onClick={estimate}>{copy.estimated}</RestoreButton>
    </div>
  </div>
}
