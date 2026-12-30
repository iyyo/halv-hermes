import { useCallback, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { Checkbox } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Checkbox.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import type { PrecisionItem } from '../cad-precision-contract.ts'

type Props = {
  zh: boolean
  disabled: boolean
  saved: boolean
  draft: boolean
  item: PrecisionItem | undefined
  targets: string[]
  save: (item: PrecisionItem | null, additionalIds?: string[]) => Promise<void>
  discard: () => void
}

function Target({ id, checked, disabled, zh, toggle }: Pick<Props, 'disabled' | 'zh'> & {
  id: string
  checked: boolean
  toggle: (id: string, next: boolean) => void
}) {
  const change = useCallback((next: boolean) => { toggle(id, next) }, [id, toggle])
  return <Checkbox label={(zh ? '同时加入 ' : 'Also add ') + id} checked={checked}
    disabled={disabled} onChange={change} />
}

/** Selection is scoped to the current circle and review revision. */
export function PrecisionItemActions({ zh, disabled, saved, draft, item, targets, save, discard }: Props) {
  const [checked, setChecked] = useState<string[]>([])
  const selected = targets.filter(id => checked.includes(id))
  const count = selected.length + 1
  const toggle = useCallback((id: string, next: boolean) => {
    setChecked(previous => next ? [...previous, id] : previous.filter(value => value !== id))
  }, [])
  const toggleAll = useCallback((next: boolean) => { setChecked(next ? targets : []) }, [targets])
  const confirm = useCallback(() => {
    if (item) void save(item, selected)
  }, [item, save, selected])
  const remove = useCallback(() => { void save(null) }, [save])
  const reset = useCallback(() => {
    setChecked([])
    discard()
  }, [discard])
  let label = zh ? '确认并加入检验表' : 'Confirm and add to sheet'
  if (saved) label = zh ? '更新检验特性' : 'Update inspection feature'
  if (count > 1) label += zh ? '（' + String(count) + ' 项）' : ' (' + String(count) + ' items)'
  return <>
    {targets.length > 0 && <div className={fields.field}>
      <span className={fields.hint}>{zh
        ? '勾选同径孔，共用本次名称、公差和依据，逐孔编号。'
        : 'Selected circles share this name, tolerance and basis. Each gets a separate number.'}</span>
      <div className="halv-restore-toolbar">
        {targets.length > 1 && <Checkbox label={zh ? '全选同径孔' : 'Select all equal diameters'}
          disabled={disabled} checked={selected.length === targets.length}
          indeterminate={selected.length > 0 && selected.length < targets.length} onChange={toggleAll} />}
        {targets.map(id => <Target key={id} id={id} checked={selected.includes(id)}
          disabled={disabled} zh={zh} toggle={toggle} />)}
      </div>
    </div>}
    <div className="halv-restore-toolbar">
      <Button size="sm" variant="primary" disabled={disabled || !item} onClick={confirm}>{label}</Button>
      {saved && <Button size="sm" disabled={disabled} onClick={remove}>{zh ? '移出检验表' : 'Remove from sheet'}</Button>}
      {draft && <Button size="sm" disabled={disabled} onClick={reset}>{zh ? '放弃修改' : 'Discard changes'}</Button>}
    </div>
  </>
}
