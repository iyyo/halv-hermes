/** 按整项特性选择本工序的检验范围，测点随所属特性一起选取。 */
import { memo, useCallback, useMemo, useRef, useState } from 'react'
import { Dialog } from '@animate-ui/react/primitives/base-ui/dialog'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { Checkbox } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Checkbox.tsx'
import modal from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.module.css'
import confirmation from '@deepseek-ai/dsh-client-ui-primitives/src/client/RiskConfirmation.module.css'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { balloonPlan } from '../cad-balloon-contract.ts'
import type { InspectionItem } from '../cad-inspection-contract.ts'

type Props = {
  items: InspectionItem[]
  itemIds: string[] | undefined
  disabled: boolean
  allowOrder?: boolean
  initialOrder?: string[] | undefined
  onApply: (ids: string[] | undefined, initialOrder?: string[]) => void
}

const zh = {
  title: '检验范围', selectAll: '全选', clear: '清空', cancel: '取消', apply: '应用', list: '检验特性',
  order: '按勾选顺序编号',
  counts: (selected: number, total: number) => `${selected}/${total} 项`,
  summary: (count: number) => `已选 ${count} 项特性`,
  points: (count: number) => `${count} 个测点`,
  tooMany: '指定范围最多包含 2048 项特性',
  invalid: '请核对所选特性 ID，每项须为 1～512 个字符且不能重复',
}
const en: typeof zh = {
  title: 'Inspection scope', selectAll: 'Select all', clear: 'Clear', cancel: 'Cancel', apply: 'Apply', list: 'Characteristics',
  order: 'Number in selection order',
  counts: (selected, total) => `${selected}/${total}`,
  summary: count => `Characteristics selected: ${count}`,
  points: count => `${count} measurement point${count === 1 ? '' : 's'}`,
  tooMany: 'Select up to 2048 characteristics for a custom scope',
  invalid: 'Check that each selected ID is unique and contains 1 to 512 characters',
}

const ScopeRow = memo(function ScopeRow({ item, checked, rank, disabled, labels, toggle }: {
  item: InspectionItem
  checked: boolean
  rank: number | undefined
  disabled: boolean
  labels: typeof zh
  toggle: (id: string, checked: boolean) => void
}) {
  const change = useCallback((next: boolean) => { toggle(item.id, next) }, [item.id, toggle])
  const title = item.statement.startsWith(item.name) ? item.statement : item.name + ' · ' + item.statement
  const prefix = rank ? String(rank) + '. ' : ''
  const label = prefix + title + ' · ' + labels.points(item.positions.length)
  return <div className={fields.field}>
    <Checkbox checked={checked} disabled={disabled} label={label} onChange={change} />
  </div>
})

/**
 * @param props 按图纸顺序合并的非参考特性和工序范围。省略 ID 表示全图，空数组允许重新选取。
 * @returns 按图纸顺序回传范围，全选回传 undefined。首次编号可另传勾选顺序。
 */
export function BalloonScope({ items, itemIds, disabled, allowOrder, initialOrder, onApply }: Props) {
  const lang = document.documentElement.lang
  const labels = !lang || lang.startsWith('zh') ? zh : en
  const trigger = useRef<HTMLButtonElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const allIds = useMemo(() => items.map(item => item.id), [items])
  const applied = useMemo(() => {
    if (itemIds === undefined) return allIds
    const included = new Set(itemIds)
    return allIds.filter(id => included.has(id))
  }, [allIds, itemIds])
  const [draft, setDraft] = useState<Set<string>>()
  const [ordered, setOrdered] = useState(false)
  const changeOpen = useCallback((open: boolean) => {
    if (!open) {
      setDraft(undefined)
      return
    }
    const selected = new Set(applied)
    const restore = allowOrder && initialOrder?.length
    setOrdered(Boolean(restore))
    if (restore) setDraft(new Set([...initialOrder.filter(id => selected.has(id)), ...applied]))
    else setDraft(selected)
  }, [applied, allowOrder, initialOrder])
  const selectAll = useCallback(() => {
    setDraft(previous => new Set([...(previous ?? []), ...allIds]))
  }, [allIds])
  const clear = useCallback(() => { setDraft(new Set()) }, [])
  const toggle = useCallback((id: string, checked: boolean) => {
    setDraft((previous) => {
      const next = new Set(previous)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])

  const selected = draft ? items.filter(item => draft.has(item.id)) : []
  const points = selected.reduce((total, item) => total + item.positions.length, 0)
  const order = allowOrder && ordered && draft?.size ? [...draft] : undefined
  const ranks = new Map(order?.map((id, index) => [id, index + 1]))
  const partial = selected.length > 0 && selected.length < items.length
  const scope = balloonPlan.shape.itemIds.safeParse(partial || order ? selected.map(item => item.id) : undefined)
  const ids = partial ? scope.data : undefined
  const tooMany = scope.error?.issues.some(issue => issue.code === 'too_big' && issue.origin === 'array')
  const blocked = disabled || !selected.length || !scope.success
  const apply = useCallback(() => {
    if (blocked) return
    if (order) onApply(ids, order)
    else onApply(ids)
  }, [blocked, onApply, ids, order])

  return <Dialog.Root open={draft !== undefined} onOpenChange={changeOpen}>
    <Dialog.Trigger ref={trigger} disabled={disabled || !items.length} render={<Button size="sm" variant="outline" />}>
      {labels.title} {labels.counts(applied.length, items.length)}
    </Dialog.Trigger>
    <Dialog.Portal container={document.body} className={modal.root}>
      <Dialog.Backdrop forceRender className={modal.mask} />
      <Dialog.Popup className={`${modal.dialog} ${confirmation.confirmation}`} aria-modal="true"
        initialFocus={viewport} finalFocus={trigger}>
        <div className={modal.content}>
          <div className={modal.header}>
            <Dialog.Title className={modal.title}>{labels.title}</Dialog.Title>
            <div className={fields.head}>
              <Button size="sm" disabled={disabled} onClick={selectAll}>{labels.selectAll}</Button>
              <Button size="sm" disabled={disabled} onClick={clear}>{labels.clear}</Button>
            </div>
          </div>
          <Dialog.Description className={modal.description} aria-live="polite">
            {labels.summary(selected.length)} · {labels.points(points)}
          </Dialog.Description>
          {allowOrder && <div className={modal.description}>
            <Checkbox checked={ordered} disabled={disabled} label={labels.order} onChange={setOrdered} />
          </div>}
          {!scope.success && <div className={modal.description}>
            <p className={fields.invalid} role="alert">{tooMany ? labels.tooMany : labels.invalid}</p>
          </div>}
        </div>
        <div ref={viewport} className={confirmation.confirmationContent} role="region" aria-label={labels.list} tabIndex={0}>
          <div className={`${modal.description} ${confirmation.description}`}>
            {draft && items.map(item => <ScopeRow key={item.id} item={item} checked={draft.has(item.id)}
              rank={ranks.get(item.id)} disabled={disabled} labels={labels} toggle={toggle} />)}
          </div>
        </div>
        <div className={modal.footer}>
          <Dialog.Close render={<Button size="sm" variant="outline" />}>{labels.cancel}</Dialog.Close>
          <Dialog.Close render={<Button size="sm" variant="primary" />} disabled={blocked} onClick={apply}>
            {labels.apply}
          </Dialog.Close>
        </div>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}
