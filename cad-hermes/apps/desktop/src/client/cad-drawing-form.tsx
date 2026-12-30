/** Desktop flange dimensions. Remount for a new recipe revision. */
import { useId, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx'
import { DesktopSettingsSelect } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import layout from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/SettingsForm.module.css'
import type { CadDrawingCardCopy } from './CadDrawingCard.tsx'
import type { DrawingSnapshot } from '../cad-drawing-events.ts'

const dimensions = ['outerDiameter', 'boreDiameter', 'holeCount', 'holeDiameter', 'pitchDiameter', 'startAngleDegrees'] as const

/** Submit the numeric fields and selected rotation direction together. */
export function DrawingForm({ zh, copy, editing, ready, starting, reset, submit }: {
  zh: boolean
  copy: CadDrawingCardCopy
  editing: DrawingSnapshot | undefined
  ready: boolean
  starting: boolean
  reset: () => void
  submit: (recipe: Record<string, number | string>) => Promise<void>
}) {
  const legendId = useId()
  const [direction, setDirection] = useState(editing?.recipe.direction ?? 'counterclockwise')
  const disabled = !ready || starting
  const submitText = zh ? '提交尺寸' : 'Submit dimensions'
  const choices = [
    { value: 'counterclockwise', label: copy.counterclockwise },
    { value: 'clockwise', label: copy.clockwise },
  ] as const
  let legend = zh ? '法兰尺寸' : 'Flange dimensions'
  if (editing) legend = zh ? '补充或修改尺寸' : 'Edit dimensions'
  if (editing?.confirmed) legend = zh ? '改版尺寸' : 'Revised dimensions'
  return <form onSubmit={(event) => {
    event.preventDefault()
    if (disabled) return
    const form = new FormData(event.currentTarget)
    const recipe: Record<string, number | string> = { units: 'mm', direction }
    for (const key of dimensions) {
      const value = form.get(key)
      if (value !== null && value !== '') recipe[key] = Number(value)
    }
    void submit(recipe)
  }}>
    <div className={fields.field} role="group" aria-labelledby={legendId} aria-disabled={disabled} aria-busy={starting}>
      <span className={fields.label} id={legendId}>{legend}</span>
      <div className="halv-drawing-grid">
        {dimensions.map((key) => {
          let unit = 'mm'
          if (key === 'startAngleDegrees') unit = '°'
          if (key === 'holeCount') unit = zh ? '个' : 'pcs'
          return <label key={key} className={layout.form}>
            <span className={fields.label}>
              {copy[key === 'startAngleDegrees' ? 'startAngle' : key]}{' '}<span className={fields.hint}>{unit}</span>
            </span>
            <Input name={key} type="number" disabled={disabled} defaultValue={editing?.recipe[key]}
              step={key === 'holeCount' ? 1 : 'any'} />
          </label>
        })}
        <div className={layout.form}>
          <span className={fields.label}>{copy.direction}</span>
          <DesktopSettingsSelect<typeof direction> label={copy.direction} choices={choices} value={direction}
            disabled={disabled} onChange={setDirection} />
        </div>
        <Button size="sm" variant="primary" type="submit" disabled={disabled}>
          {starting ? (zh ? '正在提交…' : 'Submitting…') : submitText}
        </Button>
      </div>
    </div>
    {editing && <Button size="sm" disabled={starting} onClick={reset}>{zh ? '取消编辑' : 'Cancel editing'}</Button>}
  </form>
}
