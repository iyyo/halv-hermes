/** Per-group hole numbering controls for the end-view preview. */
import { useCallback } from 'react'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import type { groupRecipe, sourceGroups } from '../cad-precision-groups.ts'
import { RestoreSelect } from './cad-restore-review-controls.tsx'

type Selection = Parameters<typeof groupRecipe>[2][number]
type GroupProps = {
  group: ReturnType<typeof sourceGroups>[number]
  index: number
  heading?: string | undefined
  selection: Partial<Selection>
  disabled: boolean
  zh: boolean
  update: (index: number, change: Partial<Selection>) => void
}

/** Select the first hole and numbering direction independently for each ring. */
export function GroupFields({ group, index, heading, selection, disabled, zh, update }: GroupProps) {
  const prefix = heading ? (zh ? `孔组 ${index + 1} ` : `Group ${index + 1} `) : ''
  const firstLabel = prefix + (zh ? '首孔' : 'First hole')
  const directionLabel = prefix + (zh ? '编号方向' : 'Numbering direction')
  const changeFirst = useCallback((firstHandle: string) => {
    if (firstHandle !== selection.firstHandle) update(index, { firstHandle })
  }, [index, selection.firstHandle, update])
  const changeDirection = useCallback((direction: Selection['direction']) => {
    if (direction !== selection.direction) update(index, { direction })
  }, [index, selection.direction, update])
  return <div className={fields.field}>
    {heading && <span className={fields.hint}>{heading}</span>}
    <label className={fields.head}>
      <span className={fields.label}>{firstLabel}</span>
      <RestoreSelect label={firstLabel} placeholder={zh ? '选择首孔' : 'Select first hole'}
        value={selection.firstHandle ?? null} disabled={disabled} choices={group.holes.map(hole => ({
          value: hole.handle, label: `${Number(hole.angleDegrees.toFixed(4)) % 360}° · ${zh ? '句柄' : 'Handle'} ${hole.handle}`,
        }))} onChange={changeFirst} />
    </label>
    <label className={fields.head}>
      <span className={fields.label}>{directionLabel}</span>
      <RestoreSelect<Selection['direction']> label={directionLabel} placeholder={zh ? '选择编号方向' : 'Select direction'}
        value={selection.direction ?? null} disabled={disabled} choices={[
          { value: 'clockwise', label: zh ? '顺时针' : 'Clockwise' },
          { value: 'counterclockwise', label: zh ? '逆时针' : 'Counterclockwise' },
        ]} onChange={changeDirection} />
    </label>
  </div>
}
