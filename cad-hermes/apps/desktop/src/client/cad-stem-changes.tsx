import { useCallback, useState } from 'react'
import { DisclosureRow } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DisclosureRow.tsx'
import { IconCompareSplitOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import type { LocalCadResult } from './cad-local-progress.tsx'
import { stemDelta } from './cad-stem-delta.ts'

type Props = { current: NonNullable<LocalCadResult['stem']>; versions: LocalCadResult[]; compact?: boolean }

/** Compare only the recorded parent, including when the user revises an older drawing. */
export function StemChanges({ current, versions, compact = false }: Props) {
  const [open, setOpen] = useState(!compact)
  const toggle = useCallback(() => { setOpen(value => !value) }, [])
  const parent = versions.find(row =>
    row.jobId === current.parentId && row.stem?.drawingId === current.drawingId)?.stem
  if (!parent) return <span className={fields.hint}>原版记录暂不可用，无法对比本次改动。</span>
  const changes = stemDelta(parent.recipe, current.recipe)
  if (!changes.length) return null
  return <DisclosureRow title="本次改动" className={compact ? 'halv-cad-result-changes' : undefined}
    icon={<IconCompareSplitOutlineRegular size={16} />}
    open={open} expandable expandOnRowClick onToggle={toggle}>
    <div className={fields.field}>
      {changes.map(line => <span key={line} className={fields.label}>{line}</span>)}
    </div>
  </DisclosureRow>
}
