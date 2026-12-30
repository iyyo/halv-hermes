import { useCallback, useMemo } from 'react'
import { DesktopSettingsSelect } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { stemDatumLabel, stemDatumX, type StemDatums, type StemRecipe } from '../cad-stem-model.ts'
import { datumRoles } from './cad-stem-datums.ts'

type Props = {
  datums: StemDatums | null | undefined
  preview: StemRecipe | undefined
  disabled: boolean
  onChange: (datums: StemDatums | null) => void
}

function DatumField({ role, label, choices, datums, preview, disabled, onChange }: Props & {
  role: keyof StemDatums
  label: string
  choices: { value: string; label: string }[]
}) {
  const value = datums?.[role]
  const choose = useCallback((next: string) => {
    const { [role]: _previous, ...others } = datums ?? {}
    if (next === 'none') onChange(Object.keys(others).length ? others : null)
    else onChange({ ...others, [role]: next })
  }, [datums, onChange, role])
  return <label className={fields.head}>
    <span className={fields.label}>{label}</span>
    {value && preview && <span className={fields.hint} aria-live="polite">距左端 {stemDatumX(preview, value)} mm</span>}
    <DesktopSettingsSelect label={label} value={value ?? 'none'} choices={choices} disabled={disabled} onChange={choose} />
  </label>
}

/** 三类基准均属于整根阀杆，轴肩按从左到右的顺序编号。 */
export function StemDatumFields({ count, ...props }: Props & { count: number }) {
  const choices = useMemo(() => {
    const shoulders = Array.from({ length: count - 1 }, (_, index) => 'shoulder-' + String(index + 1))
    return [{ value: 'none', label: '未指定' },
      ...['left', 'right', ...shoulders].map(value => ({ value, label: stemDatumLabel(value) }))]
  }, [count])
  return <>
    <span className={fields.label}>整轴基准</span>
    {datumRoles.map(([role, label]) => <DatumField key={role} role={role} label={label} choices={choices} {...props} />)}
  </>
}
