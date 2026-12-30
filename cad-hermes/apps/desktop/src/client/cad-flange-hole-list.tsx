/** Paginated hole mappings for the flange comparison sidebar. */
import { useCallback, useEffect, useState, type MouseEvent } from 'react'
import { Toggle } from '@animate-ui/react/primitives/base-ui/toggle'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { Pill } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Pill.tsx'
import marquee from '@deepseek-ai/dsh-client-ui-primitives/src/client/Marquee.module.css'
import pill from '@deepseek-ai/dsh-client-ui-primitives/src/client/Pill.module.css'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import type { HoleDiff } from './cad-flange-hole-diff.ts'

const pageSize = 4

type Props = {
  rows: HoleDiff[]
  selected: HoleDiff | undefined
  changesOnly: boolean
  onToggle: () => void
  onLocate: (row: HoleDiff) => void
}

function mappingLabel({ before, after }: HoleDiff) {
  if (before && after) return `原${before.label} → ${after.label}`
  if (before) return `移除 原${before.label}`
  return `新增 ${after?.label}`
}

/**
 * @param props All mappings, current drawing selection and shared filter controls.
 * @returns Up to four locatable holes, following selection across pages.
 */
export function FlangeHoleList({ rows, selected, changesOnly, onToggle, onLocate }: Props) {
  const visible = changesOnly ? rows.filter(row => row.kind !== 'kept') : rows
  const selectedIndex = selected ? visible.indexOf(selected) : -1
  const selectedPage = Math.floor(Math.max(0, selectedIndex) / pageSize)
  const [page, setPage] = useState(selectedPage)
  useEffect(() => {
    setPage(selectedPage)
  }, [changesOnly, selectedIndex, selectedPage])

  const pages = Math.ceil(visible.length / pageSize)
  const current = Math.min(page, Math.max(0, pages - 1))
  const locate = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    const row = visible[Number(event.currentTarget.value)]
    if (row) onLocate(row)
  }, [visible, onLocate])
  const previous = useCallback(() => { setPage(current - 1) }, [current])
  const next = useCallback(() => { setPage(current + 1) }, [current])
  const start = current * pageSize
  return <div className={fields.field}>
    <div className={fields.head}>
      <Toggle pressed={changesOnly} onPressedChange={onToggle} aria-label="只看变化"
        aria-pressed={changesOnly} className={`${pill.pill} ${pill.interactive} ${changesOnly ? pill.active : ''}`}>
        只看变化
      </Toggle>
    </div>
    {visible.length === 0 && <span className={fields.hint}>暂无孔位变化</span>}
    {visible.slice(start, start + pageSize).map((row, index) => {
      const label = mappingLabel(row)
      const active = start + index === selectedIndex
      return <Pill key={label} active={active} aria-pressed={active} aria-label={label}
        title={[label, ...row.reasons].join(' · ')} value={start + index} onClick={locate}>
        <span className={marquee.text}>{label}</span>
        {row.kind === 'changed' && <span>{row.reasons.length === 1 ? row.reasons[0] : `${row.reasons.length} 项变更`}</span>}
      </Pill>
    })}
    {pages > 1 && <div className={fields.head}>
      <Button size="sm" aria-label="上一页" disabled={current === 0}
        onClick={previous}>上一页</Button>
      <span className={fields.hint}>{current + 1} / {pages}</span>
      <Button size="sm" aria-label="下一页" disabled={current + 1 === pages}
        onClick={next}>下一页</Button>
    </div>}
  </div>
}
