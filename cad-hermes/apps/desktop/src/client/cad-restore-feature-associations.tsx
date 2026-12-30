/** Review the view and feature links required to redraw a mechanical drawing. */
import { useCallback, type ChangeEvent } from 'react'
import { Checkbox } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Checkbox.tsx'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx'
import detail from '@deepseek-ai/dsh-client-ui-primitives/src/client/DetailDocument.module.css'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import modal from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.module.css'
import type { CadRestoreFeatureAssociation } from '../cad-restore-recognition.ts'
import type { RestoreReviewCopy } from './cad-restore-review-copy.ts'
import { CadDisclosure, RestoreButton, RestoreSelect } from './cad-restore-review-controls.tsx'
import type { RestoreDraft } from './cad-restore-review-types.ts'

type Association = CadRestoreFeatureAssociation
type Entity = RestoreDraft['recognition']['entities'][number]
type Dimension = RestoreDraft['recognition']['dimensions'][number]
type Item = ({ itemType: 'entity'; item: Entity } | { itemType: 'dimension'; item: Dimension })
type Props = {
  draft: RestoreDraft
  pageId: string
  copy: RestoreReviewCopy
  disabled: boolean
  edits: Readonly<Record<string, Association | null>>
  locate: (region: Entity['sourceRegion']) => void
  update: (itemType: Item['itemType'], itemId: string, association: Association | null) => void
}

const viewValues = [
  ['unknown', 'viewUnknown'], ['front', 'viewFront'], ['end', 'viewEnd'], ['top', 'viewTop'],
  ['side', 'viewSide'], ['section', 'viewSection'], ['detail', 'viewDetail'], ['assembly', 'viewAssembly'],
] as const
const evidenceValues = [
  ['geometry', 'evidenceGeometry'], ['printed-dimension', 'evidencePrintedDimension'], ['leader', 'evidenceLeader'],
  ['projection', 'evidenceProjection'], ['table', 'evidenceTable'], ['user-confirmed', 'evidenceUserconfirmed'],
] as const

function isView(value: string): value is NonNullable<Association['view']> {
  return viewValues.some(([candidate]) => candidate === value)
}

function isEvidence(value: string): value is NonNullable<Association['evidenceType']> {
  return evidenceValues.some(([candidate]) => candidate === value)
}

function key(item: Item): string { return `${item.itemType}:${item.item.id}` }

function itemLabel(item: Item, copy: RestoreReviewCopy): string {
  if (item.itemType === 'dimension') return `${copy[item.item.kind]} · ${item.item.id} · ${item.item.value} ${item.item.unit}`
  return item.item.geometry.type === 'text'
    ? `${copy.text} · ${item.item.geometry.value}`
    : `${copy[item.item.geometry.type]} · ${item.item.id}`
}

function currentAssociation(item: Item, edits: Props['edits']): Association {
  const itemKey = key(item)
  return Object.hasOwn(edits, itemKey) ? edits[itemKey] ?? {} : item.item.featureAssociation ?? {}
}

function FeatureAssociationRow({ item, association, copy, disabled, locate, update }: {
  item: Item
  association: Association
  copy: RestoreReviewCopy
  disabled: boolean
  locate: Props['locate']
  update: Props['update']
}) {
  const change = useCallback((patch: Partial<Association>) => {
    update(item.itemType, item.item.id, { ...association, ...patch })
  }, [association, item.item.id, item.itemType, update])
  const changeFeatureGroup = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    change({ featureGroup: event.currentTarget.value || undefined })
  }, [change])
  const changeAnnotationTarget = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    change({ annotationTarget: event.currentTarget.value || undefined })
  }, [change])
  const changeProjectionSource = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    change({ projectionSource: event.currentTarget.value || undefined })
  }, [change])
  const changeAmbiguity = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    change({ ambiguity: event.currentTarget.value || undefined })
  }, [change])
  const locateSource = useCallback(() => { locate(item.item.sourceRegion) }, [item.item.sourceRegion, locate])
  const changeView = useCallback((value: string) => { if (isView(value)) change({ view: value }) }, [change])
  const changeEvidence = useCallback((value: string) => { if (isEvidence(value)) change({ evidenceType: value }) }, [change])
  const changeNeedsConfirmation = useCallback((value: boolean) => { change({ needsConfirmation: value }) }, [change])
  const viewChoices = viewValues.map(([value, label]) => ({ value, label: copy[label] }))
  const evidenceChoices = evidenceValues.map(([value, label]) => ({ value, label: copy[label] }))
  return <div className={fields.field} role="group" aria-label={`${copy.associationItem} ${item.item.id}`}>
    <span className={fields.label}>{itemLabel(item, copy)}</span>
    <div className="halv-restore-source-position">
      <p className={fields.hint}>{copy.associationHint}</p>
      <RestoreButton disabled={disabled} onClick={locateSource}>{copy.locate}</RestoreButton>
    </div>
    <div className="halv-restore-toolbar">
      <label className="halv-restore-field">
        <span className={fields.label}>{copy.featureGroup}</span>
        <Input value={association.featureGroup ?? ''} disabled={disabled} aria-label={`${copy.featureGroup} ${item.item.id}`} onChange={changeFeatureGroup} />
      </label>
      <label className="halv-restore-field">
        <span className={fields.label}>{copy.view}</span>
        <RestoreSelect label={`${copy.view} ${item.item.id}`} value={association.view ?? null} choices={viewChoices}
          disabled={disabled} onChange={changeView} />
      </label>
      <label className="halv-restore-field">
        <span className={fields.label}>{copy.evidenceType}</span>
        <RestoreSelect label={`${copy.evidenceType} ${item.item.id}`} value={association.evidenceType ?? null} choices={evidenceChoices}
          disabled={disabled} onChange={changeEvidence} />
      </label>
    </div>
    <div className="halv-restore-toolbar">
      <label className="halv-restore-field">
        <span className={fields.label}>{copy.annotationTarget}</span>
        <Input value={association.annotationTarget ?? ''} disabled={disabled} aria-label={`${copy.annotationTarget} ${item.item.id}`} onChange={changeAnnotationTarget} />
      </label>
      <label className="halv-restore-field">
        <span className={fields.label}>{copy.projectionSource}</span>
        <Input value={association.projectionSource ?? ''} disabled={disabled} aria-label={`${copy.projectionSource} ${item.item.id}`} onChange={changeProjectionSource} />
      </label>
    </div>
    <label className="halv-restore-field">
      <span className={fields.label}>{copy.associationAmbiguity}</span>
      <Input value={association.ambiguity ?? ''} disabled={disabled} aria-label={`${copy.associationAmbiguity} ${item.item.id}`} onChange={changeAmbiguity} />
    </label>
    <Checkbox label={copy.needsConfirmation} checked={Boolean(association.needsConfirmation)} disabled={disabled}
      onChange={changeNeedsConfirmation} />
  </div>
}

/** Render only recognized semantic links on the selected source page. */
export function RestoreFeatureAssociations({ draft, pageId, copy, disabled, edits, locate, update }: Props) {
  const items: Item[] = [
    ...draft.recognition.entities.filter(item => item.pageId === pageId && (item.featureAssociation || edits[`entity:${item.id}`]))
      .map(item => ({ itemType: 'entity' as const, item })),
    ...draft.recognition.dimensions.filter(item => item.pageId === pageId &&
      (item.kind === 'diameter' || item.featureAssociation || edits[`dimension:${item.id}`]))
      .map(item => ({ itemType: 'dimension' as const, item })),
  ]
  if (!items.length) return null
  const groups = new Map<string, Item[]>()
  for (const item of items) {
    const group = currentAssociation(item, edits).featureGroup ?? copy.ungroupedAssociation
    groups.set(group, [...(groups.get(group) ?? []), item])
  }
  return <CadDisclosure title={`${copy.associations} · ${items.length}`} defaultOpen>
    <div className={detail.section}>
      <p className={fields.hint}>{copy.associationHint}</p>
      {[...groups.entries()].map(([group, groupItems]) => <section key={group} aria-label={`${copy.featureGroup} ${group}`}>
        <h4 className={modal.title}>{group}</h4>
        {groupItems.map(item => <FeatureAssociationRow key={key(item)} item={item} copy={copy} disabled={disabled}
          association={currentAssociation(item, edits)} locate={locate} update={update} />)}
      </section>)}
    </div>
  </CadDisclosure>
}
