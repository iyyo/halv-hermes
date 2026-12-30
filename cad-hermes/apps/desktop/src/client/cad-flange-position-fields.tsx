/** One controlled pattern and up to three datum slots, in frame order. */
import { useCallback, type ChangeEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { DesktopSettingsSelect } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import type { FlangeRecipe } from '../cad-flange.ts'
import type { EditDraft } from './cad-flange-edit-groups.ts'
import { positionCopy, positionDescription, positionChanged, type PositionDraft } from './cad-flange-position-draft.ts'

type InputDatum = PositionDraft['datums'][number]
type Target = NonNullable<InputDatum['target']>
type Choice = { value: string; label: string; target: Target }

function datumChoices(recipe: FlangeRecipe, draft: EditDraft) {
  const copy = positionCopy()
  const features = ['front', 'back', 'boreAxis', 'outerAxis'] as const
  const choices: Choice[] = features.filter(feature => feature !== 'boreAxis' || recipe.kind !== 'blind')
    .map(feature => ({ value: feature, label: copy[feature], target: { feature } }))
  for (const { id, section, count } of [draft.primary, ...draft.additional]) {
    if (id === draft.position.groupId || Number(count) !== 1 || section.holeType !== 'through' || section.face !== 'none') continue
    choices.push({ value: id, label: id.toUpperCase() + ' ' + copy.holeAxis, target: { feature: 'holeAxis', groupId: id } })
  }
  return choices
}

function DatumFields({ index, datum, choices, disabled, datums, onChange }: {
  index: number
  datum: InputDatum
  choices: Choice[]
  disabled: boolean
  datums: InputDatum[]
  onChange: (next: InputDatum[]) => void
}) {
  const copy = positionCopy()
  const name = copy.datum + ' ' + String(index + 1)
  const update = useCallback((next: InputDatum) => {
    onChange(datums.with(index, next))
  }, [datums, index, onChange])
  const label = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    update({ ...datum, label: event.target.value })
  }, [datum, update])
  const feature = useCallback((value: string) => {
    const choice = choices.find(item => item.value === value)
    if (choice) update({ ...datum, target: choice.target })
  }, [choices, datum, update])
  const moveUp = useCallback(() => {
    const next = datums.toSpliced(index, 1)
    next.splice(index - 1, 0, datum)
    onChange(next)
  }, [datum, datums, index, onChange])
  const remove = useCallback(() => { onChange(datums.toSpliced(index, 1)) }, [datums, index, onChange])
  const target = datum.target?.groupId ?? datum.target?.feature
  const value = choices.find(choice => choice.value === target)?.value ?? null
  return <div className={fields.field}>
    <label className={fields.head}>
      <span className={fields.label}>{name} {copy.label}</span>
      <Input className={fields.label ?? ''} value={datum.label} disabled={disabled} onChange={label} />
    </label>
    <label className={fields.head}>
      <span className={fields.label}>{name} {copy.feature}</span>
      <DesktopSettingsSelect label={name + ' ' + copy.feature} value={value} choices={choices} disabled={disabled}
        placeholder={datum.target?.groupId?.toUpperCase() ?? copy.select} onChange={feature} />
    </label>
    {datums.length > 1 && <div className={fields.head}>
      {index > 0 && <Button size="sm" type="button" variant="outline" disabled={disabled}
        aria-label={copy.up + name} onClick={moveUp}>{copy.up}</Button>}
      <Button size="sm" type="button" variant="outline" disabled={disabled}
        aria-label={copy.remove + name} onClick={remove}>{copy.remove}</Button>
    </div>}
  </div>
}

/**
 * @param props Drawing-wide draft and original source, including pending group edits.
 * @returns The explicit control group and its position inputs.
 */
export function PositionFields({ draft, recipe, disabled, save }: {
  draft: EditDraft
  recipe: FlangeRecipe
  disabled: boolean
  save: (draft: EditDraft) => void
}) {
  const copy = positionCopy()
  const { position } = draft
  const update = useCallback((changes: Partial<PositionDraft>) => {
    const selected = changes.groupId && changes.groupId !== 'none' ? changes.groupId : draft.selected
    save({ ...draft, selected, position: { ...position, ...changes }, error: undefined })
  }, [draft, position, save])
  const group = useCallback((groupId: string) => { update({ groupId }) }, [update])
  const change = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    update({ [event.target.name]: event.target.value })
  }, [update])
  const setDatums = useCallback((datums: InputDatum[]) => { update({ datums }) }, [update])
  const add = useCallback(() => {
    setDatums([...position.datums, { label: '', target: null }])
  }, [position.datums, setDatums])
  const groups = [draft.primary, ...draft.additional].filter(item => item.section.holeType !== 'taperPin')
  // A disappearing option must not make Select restore its initial group or datum.
  const valid = position.groupId === 'none' || groups.some(item => item.id === position.groupId)
  const choices = datumChoices(recipe, draft)
  return <>
    <label className={fields.head}>
      <span className={fields.label}>{copy.group}</span>
      <DesktopSettingsSelect label={copy.group} value={valid ? position.groupId : null} disabled={disabled} onChange={group}
        choices={[{ value: 'none', label: copy.none }, ...groups.map(({ id }) => ({ value: id, label: id.toUpperCase() }))]}
        placeholder={position.groupId.toUpperCase()} />
    </label>
    {position.groupId !== 'none' && <>
      <label className={fields.head}>
        <span className={fields.label}>{copy.tolerance}</span>
        <Input className={fields.label ?? ''} name="tolerance" type="number" step="any" autoFocus={draft.focusPosition}
          value={position.tolerance} disabled={disabled} onChange={change} />
      </label>
      {position.datums.map((datum, index) => <DatumFields key={index} index={index} datum={datum}
        datums={position.datums} choices={choices} disabled={disabled} onChange={setDatums} />)}
      {position.datums.length < 3 && <div className={fields.head}>
        <Button type="button" size="sm" variant="outline" onClick={add} disabled={disabled}>{copy.add}</Button>
      </div>}
      <label className={fields.head}>
        <span className={fields.label}>{copy.original}</span>
        <Input className={fields.label ?? ''} name="original" value={position.original} placeholder={copy.optional}
          disabled={disabled} readOnly={Boolean(recipe.position?.original)} onChange={change} />
      </label>
    </>}
  </>
}

/** @param props Parent and active callouts. @returns Ordered requirement and source differences. */
export function PositionChanges({ before, after }: { before: FlangeRecipe['position']; after: FlangeRecipe['position'] }) {
  const copy = positionCopy()
  return <>
    {positionChanged(before, after) &&
      <span>{before ? positionDescription(before) : copy.absent} → {after ? positionDescription(after) : copy.absent}</span>}
    {before?.original !== after?.original &&
      <span>{copy.original} {before?.original ?? copy.absent} → {after?.original ?? copy.absent}</span>}
  </>
}
