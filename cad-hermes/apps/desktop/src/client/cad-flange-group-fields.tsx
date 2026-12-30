/** Shared pattern controls for the primary and additional groups. */
import { useCallback, useMemo, type ChangeEvent } from 'react'
import { DesktopSettingsSelect } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { addGroup, updateGroup, type EditDraft } from './cad-flange-edit-groups.ts'
import { FlangeSectionFields, type SectionValues } from './cad-flange-section-fields.tsx'
import { taperCopy } from './cad-flange-taper.tsx'

const zh = {
  select: '编辑孔组', primary: '主孔组', add: '添加孔组', remove: '移除孔组',
  angle: '首孔角度 (°)', direction: '均布方向', clockwise: '顺时针', counterclockwise: '逆时针',
}
const en: typeof zh = {
  select: 'Edit group', primary: 'Primary group', add: 'Add group', remove: 'Remove group',
  angle: 'Start angle (°)', direction: 'Direction', clockwise: 'Clockwise', counterclockwise: 'Counterclockwise',
}

/**
 * @param props Shared revision inputs and the active group's controls.
 * @returns A single set of fields for the selected pattern.
 */
export function FlangeGroupFields({ draft, save, pending, calculatedDepth, recessIssue }: {
  draft: EditDraft
  save: (draft: EditDraft) => void
  pending: boolean
  calculatedDepth: string | undefined
  recessIssue: string | undefined
}) {
  const lang = document.documentElement.lang
  const labels = !lang || lang.startsWith('zh') ? zh : en
  const { primary, additional, selected } = draft
  const active = additional.find(group => group.id === selected)
  const { count, diameter, pitch, angle, direction } = active ?? primary
  const section = useMemo(() => active ? { ...active.section, thickness: primary.section.thickness } : primary.section,
    [active, primary.section])
  const taper = section.holeType === 'taperPin'
  const copy = taperCopy()
  const changeField = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    save(updateGroup(draft, { [event.target.name]: event.target.value }))
  }, [draft, save])
  const changeSection = useCallback((values: Partial<SectionValues>) => {
    save(updateGroup(draft, { section: { ...section, ...values } }))
  }, [draft, save, section])
  const changeDirection = useCallback((next: typeof direction) => {
    save(updateGroup(draft, { direction: next }))
  }, [draft, save])
  const selectGroup = useCallback((id: string) => {
    save({ ...draft, selected: id })
  }, [draft, save])
  const add = useCallback(() => {
    save(addGroup(draft))
  }, [draft, save])
  const remove = useCallback(() => {
    save({
      ...draft, additional: draft.additional.filter(group => group.id !== draft.selected),
      selected: draft.primary.id, error: undefined,
    })
  }, [draft, save])
  return <>
    {additional.length > 0 && <label className={fields.head}>
      <span className={fields.label}>{labels.select}</span>
      <DesktopSettingsSelect label={labels.select} value={selected} disabled={pending}
        choices={[{ value: primary.id, label: labels.primary }, ...additional.map(({ id }) => ({ value: id, label: id.toUpperCase() }))]}
        onChange={selectGroup} />
    </label>}
    <div className={fields.head}>
      <Button type="button" size="sm" variant="outline" disabled={pending || additional.length >= 1993}
        onClick={add}>{labels.add}</Button>
      {active && <Button type="button" size="sm" variant="outline" disabled={pending} onClick={remove}>{labels.remove}</Button>}
    </div>
    <label className={fields.head}>
      <span className={fields.label}>新孔数</span>
      <Input className={fields.label ?? ''} autoFocus={!draft.focusThickness && !draft.focusFlatness && !draft.focusPosition}
        type="number" min={1} max={1994} step={1} name="count" value={count} disabled={pending} onChange={changeField} />
    </label>
    <label className={fields.head}>
      <span className={fields.label}>{taper ? copy.nominal : '孔径'} (mm)</span>
      <Input className={fields.label ?? ''} name="diameter" type="number" step="any" value={diameter}
        disabled={pending} onChange={changeField} />
    </label>
    <label className={fields.head}>
      <span className={fields.label}>分度圆直径 (mm)</span>
      <Input className={fields.label ?? ''} name="pitch" type="number" step="any" value={pitch} disabled={pending} onChange={changeField} />
    </label>
    <label className={fields.head}>
      <span className={fields.label}>{labels.angle}</span>
      <Input className={fields.label ?? ''} name="angle" type="number" min={-360} max={360} step="any"
        disabled={pending} value={angle} onChange={changeField} />
    </label>
    <label className={fields.head}>
      <span className={fields.label}>{labels.direction}</span>
      <DesktopSettingsSelect<typeof direction> label={labels.direction} value={direction} disabled={pending}
        choices={[{ value: 'counterclockwise', label: labels.counterclockwise }, { value: 'clockwise', label: labels.clockwise }]}
        onChange={changeDirection} />
    </label>
    <FlangeSectionFields focusThickness={draft.focusThickness} additional={Boolean(active)} values={section}
      hasTolerance={draft.flatness.face !== 'none' || draft.position.groupId !== 'none'}
      calculatedDepth={calculatedDepth} recessIssue={recessIssue} disabled={pending} onChange={changeSection} />
  </>
}
