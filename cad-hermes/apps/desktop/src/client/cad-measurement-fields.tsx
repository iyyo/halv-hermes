/** Controlled observation fields for one selected inspection point. */
import { useCallback, type ChangeEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { DesktopSettingsSelect } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { measurementInput, type MeasurementInput } from '../cad-measurement-contract.ts'
import type { threadGauge } from '../cad-thread-statement.ts'

/** Both entry modes retain their edits until the owning dialog clears the draft. */
export type MeasurementDraft = {
  instrument: string
  suggestedGauge?: string
  gaugeId: string
  validUntil: string
  environment: string
  kind: MeasurementInput['reading']['kind']
  value: string
  go: boolean | null
  noGo: boolean | null
}

/** Neither end of a gauge has an assumed result. */
export const emptyMeasurement: MeasurementDraft = {
  instrument: '', gaugeId: '', validUntil: '', environment: '', kind: 'NUMBER', value: '', go: null, noGo: null,
}

const positionInput = measurementInput.extend({
  reading: measurementInput.shape.reading.refine(reading => reading.kind === 'NUMBER' && Number(reading.value) >= 0),
})

/**
 * @param draft Entered instrument details and raw observation.
 * @param isFlangePosition Require a nonnegative position deviation while preserving the raw decimal.
 * @returns Only the active reading, or undefined while required fields are incomplete or invalid.
 */
export function buildMeasurement(draft: MeasurementDraft, isFlangePosition = false): MeasurementInput | undefined {
  const { instrument, gaugeId, validUntil, environment, kind, value, go, noGo } = draft
  const schema = isFlangePosition ? positionInput : measurementInput
  const result = schema.safeParse({
    instrument, gaugeId, validUntil: validUntil || null, environment: environment.trim() || null,
    reading: kind === 'NUMBER' ? { kind, value } : { kind, go, noGo },
  })
  return result.success ? result.data : undefined
}

const copy = {
  instrument: '量具', gaugeId: '量具编号', validUntil: '有效期至', environment: '测量环境',
  optional: '选填', kind: '记录方式', number: '数值', gauge: '通止规', reading: '实测值',
  go: '通端', noGo: '止端', choose: '请选择', pass: '通过', blocked: '不通过',
  expired: '量具已过期，记录待复核。', missing: '未填写有效期，量具校准状态待复核。',
  invalidDate: '请填写有效日期。', invalidNumber: '请输入十进制数，可带正负号，整数和小数部分各最多 12 位。',
  invalidPosition: '位置度实测值须为非负十进制数，可填 0，整数和小数部分各最多 12 位。',
} as const
const modes = [{ value: 'NUMBER', label: copy.number }, { value: 'GAUGE', label: copy.gauge }] as const
const outcomes = [{ value: 'true', label: copy.pass }, { value: 'false', label: copy.blocked }]
const businessDay = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
})

type Props = {
  value: MeasurementDraft
  onChange: (value: MeasurementDraft) => void
  disabled: boolean
  unit: string
  gauge?: ReturnType<typeof threadGauge>
  isFlangePosition?: boolean
}

/**
 * @param props Raw draft, owner update callback, edit lock and design unit.
 * @returns Instrument and reading inputs with non-blocking calibration reminders.
 */
export function MeasurementFields({ value, onChange, disabled, unit, gauge, isFlangePosition }: Props) {
  const update = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget
    const next = { ...value, [input.name]: input.value }
    if (input.name === 'instrument') delete next.suggestedGauge
    onChange(next)
  }, [onChange, value])
  const canSuggest = !disabled && !value.instrument && !value.value && value.go === null && value.noGo === null
  const applyGauge = useCallback(() => {
    if (!gauge || !canSuggest) return
    onChange({ ...value, kind: 'GAUGE', instrument: gauge.instrument, suggestedGauge: gauge.instrument })
  }, [canSuggest, gauge, onChange, value])
  const changeMode = useCallback((kind: MeasurementDraft['kind']) => {
    // 快捷带入的量规仅用于通止规模式，手写量具仍沿用原来的切换行为。
    const instrument = value.suggestedGauge ? (kind === 'GAUGE' ? value.suggestedGauge : '') : value.instrument
    onChange({ ...value, kind, instrument })
  }, [onChange, value])
  const changeGo = useCallback((result: string) => {
    onChange({ ...value, go: result === 'true' })
  }, [onChange, value])
  const changeNoGo = useCallback((result: string) => {
    onChange({ ...value, noGo: result === 'true' })
  }, [onChange, value])
  const invalidDate = !measurementInput.shape.validUntil.safeParse(value.validUntil || null).success
  const schema = isFlangePosition ? positionInput : measurementInput
  const invalidNumber = value.kind === 'NUMBER' && value.value !== '' &&
    !schema.shape.reading.safeParse({ kind: value.kind, value: value.value }).success
  const readingLabel = copy.reading + ' (' + unit + ')'
  return <div className={fields.field}>
    {gauge && <div className={fields.head}>
      <span className={fields.label}>{gauge.specification}</span>
      <Button type="button" size="sm" variant="outline" disabled={!canSuggest} onClick={applyGauge}>使用{gauge.kind}</Button>
    </div>}
    {(['instrument', 'gaugeId'] as const).map(name => <label className={fields.labelGroup} key={name}>
      <span className={fields.label}>{name === 'instrument' ? '量具名称' : copy[name]}</span>
      <Input className={fields.labelGroup ?? ''} aria-label={copy[name]} name={name} value={value[name]} disabled={disabled}
        maxLength={64} required onChange={update} />
    </label>)}
    <label className={fields.labelGroup}>
      <span className={fields.label}>{copy.validUntil}</span>
      <Input className={fields.labelGroup ?? ''} name="validUntil" type="date" value={value.validUntil}
        disabled={disabled} aria-invalid={invalidDate} onChange={update} />
    </label>
    {invalidDate ? <span className={fields.invalid}>{copy.invalidDate}</span>
      : !value.validUntil ? <span className={fields.hint}>{copy.missing}</span>
        : value.validUntil < businessDay.format(Date.now()) && <span className={fields.hint} role="status">{copy.expired}</span>}
    <label className={fields.labelGroup}>
      <span className={fields.label}>{copy.environment}</span>
      <Input className={fields.labelGroup ?? ''} name="environment" value={value.environment} placeholder={copy.optional}
        maxLength={256} disabled={disabled} onChange={update} />
    </label>
    {!isFlangePosition && <div className={fields.head}>
      <span className={fields.label}>{copy.kind}</span>
      <DesktopSettingsSelect label={copy.kind} value={value.kind} choices={modes} disabled={disabled} onChange={changeMode} />
    </div>}
    {value.kind === 'NUMBER' ? <label className={fields.head}>
      <span className={fields.label}>{readingLabel}</span>
      <Input className={fields.label ?? ''} name="value" type="text" inputMode="decimal" required
        aria-invalid={invalidNumber} value={value.value} disabled={disabled} onChange={update} />
    </label> : (['go', 'noGo'] as const).map(end => <div key={end} className={fields.head}>
      <span className={fields.label}>{copy[end]}</span>
      <DesktopSettingsSelect label={copy[end]} value={value[end] === null ? null : String(value[end])}
        placeholder={copy.choose} choices={outcomes} disabled={disabled} onChange={end === 'go' ? changeGo : changeNoGo} />
    </div>)}
    {invalidNumber && <span className={fields.invalid} role="alert">
      {isFlangePosition ? copy.invalidPosition : copy.invalidNumber}
    </span>}
  </div>
}
