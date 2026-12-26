/** Desktop flange dimensions. Remount for a new recipe revision. */
import { useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx'
import { DesktopSettingsSelect } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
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
  reset(): void
  submit(recipe: Record<string, number | string>): Promise<void>
}) {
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
  return <form onSubmit={event => {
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
    <fieldset disabled={disabled} aria-busy={starting}>
      <legend>{legend}</legend>
      {dimensions.map(key => {
        let unit = 'mm'
        if (key === 'startAngleDegrees') unit = '°'
        if (key === 'holeCount') unit = zh ? '个' : 'pcs'
        return <label key={key}>
          {copy[key === 'startAngleDegrees' ? 'startAngle' : key]}{' '}
          <span className="halv-drawing-value">
            <Input className="halv-drawing-input" name={key} type="number" defaultValue={editing?.recipe[key]}
              step={key === 'holeCount' ? 1 : 'any'} />
            <span className="halv-drawing-unit">{unit}</span>
          </span>
        </label>
      })}
      <div className="halv-drawing-direction">{copy.direction}
        <DesktopSettingsSelect<typeof direction> label={copy.direction} choices={choices} value={direction}
          disabled={disabled} onChange={setDirection} />
      </div>
      <Button className="halv-drawing-submit" variant="primary" type="submit" disabled={disabled}>
        {starting ? (zh ? '正在提交…' : 'Submitting…') : submitText}
      </Button>
    </fieldset>
    {editing && <Button size="sm" disabled={starting} onClick={reset}>{zh ? '取消编辑' : 'Cancel editing'}</Button>}
  </form>
}
