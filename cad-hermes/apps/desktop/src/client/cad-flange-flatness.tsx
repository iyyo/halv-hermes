/** One datum-free flatness callout applies to a base face of the entire flange. */
import { useCallback, type ChangeEvent } from 'react'
import { DesktopSettingsSelect } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import type { FlangeRecipe } from '../cad-flange.ts'

type Flatness = NonNullable<FlangeRecipe['flatness']>

/** Keep partial input when the operator switches faces or temporarily removes the callout. */
export type FlatnessDraft = {
  face: Flatness['face'] | 'none'
  tolerance: string
  original: string
}

const zh = {
  label: '平面度', face: '平面度受控面', none: '无平面度', front: '基体正面', back: '基体背面',
  name: { front: '基体正面平面度', back: '基体背面平面度' },
  tolerance: '平面度公差 (mm)', original: '平面度原注法', optional: '选填', absent: '无',
  needThickness: '请补充基体净厚，以便在 A-A 全剖标注平面度',
  needTolerance: '请填写平面度公差（mm）', precision: '平面度公差最多支持 6 位小数',
  length: '平面度原注法最多 256 个字符',
}
const en: typeof zh = {
  label: 'Flatness', face: 'Flatness face', none: 'No flatness', front: 'Base front', back: 'Base back',
  name: { front: 'Base front flatness', back: 'Base back flatness' },
  tolerance: 'Flatness tolerance (mm)', original: 'Original flatness callout', optional: 'Optional', absent: 'None',
  needThickness: 'Enter the base thickness to show flatness in section A-A.',
  needTolerance: 'Enter the flatness tolerance in mm.', precision: 'Use up to 6 decimal places for flatness.',
  length: 'Use up to 256 characters for the original flatness callout.',
}

/** @returns Labels shared by the form, confirmed parameters and comparison. */
export function flatnessCopy() {
  const lang = document.documentElement.lang
  return !lang || lang.startsWith('zh') ? zh : en
}

/**
 * @param values Pending face, millimeters and optional source text.
 * @returns The selected body callout, or undefined when explicitly turned off.
 */
export function flatnessValue(values: FlatnessDraft): Flatness | undefined {
  if (values.face === 'none') return
  const original = values.original.trim()
  return { face: values.face, tolerance: Number(values.tolerance), ...(original && { original }) }
}

/**
 * @param props Body draft and the parent revision's original callout policy.
 * @returns A face selector with inputs only for an explicitly selected base face.
 */
export function FlatnessFields({ values, focus, disabled, originalReadOnly, onChange }: {
  values: FlatnessDraft
  focus: boolean
  disabled: boolean
  originalReadOnly: boolean
  onChange: (values: FlatnessDraft) => void
}) {
  const copy = flatnessCopy()
  const changeFace = useCallback((face: FlatnessDraft['face']) => {
    onChange({ ...values, face })
  }, [values, onChange])
  const changeTolerance = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    onChange({ ...values, tolerance: event.target.value })
  }, [values, onChange])
  const changeOriginal = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    onChange({ ...values, original: event.target.value })
  }, [values, onChange])
  return <>
    <label className={fields.head}>
      <span className={fields.label}>{copy.face}</span>
      <DesktopSettingsSelect<FlatnessDraft['face']> label={copy.face} value={values.face}
        choices={[{ value: 'none', label: copy.none }, { value: 'front', label: copy.front }, { value: 'back', label: copy.back }]}
        disabled={disabled} onChange={changeFace} />
    </label>
    {values.face !== 'none' && <>
      <label className={fields.head}>
        <span className={fields.label}>{copy.tolerance}</span>
        <Input className={fields.label ?? ''} type="number" name="flatnessTolerance" step="any" autoFocus={focus}
          value={values.tolerance} disabled={disabled} onChange={changeTolerance} />
      </label>
      <label className={fields.head}>
        <span className={fields.label}>{copy.original}</span>
        <Input className={fields.label ?? ''} name="flatnessOriginal" value={values.original}
          readOnly={originalReadOnly} disabled={disabled} placeholder={copy.optional} onChange={changeOriginal} />
      </label>
    </>}
  </>
}

function description(value: Flatness | undefined, copy: typeof zh) {
  if (!value) return copy.absent
  return copy[value.face] + ' ' + String(value.tolerance) + ' mm'
}

/**
 * @param props Parent and current body callouts.
 * @returns Face, value and source changes once per drawing.
 */
export function FlatnessChanges({ before, after }: { before: FlangeRecipe['flatness']; after: FlangeRecipe['flatness'] }) {
  const copy = flatnessCopy()
  return <>
    {(before?.face !== after?.face || before?.tolerance !== after?.tolerance) &&
      <span>{copy.label} {description(before, copy)} → {description(after, copy)}</span>}
    {before?.original !== after?.original &&
      <span>{copy.original} {before?.original ?? copy.absent} → {after?.original ?? copy.absent}</span>}
  </>
}
