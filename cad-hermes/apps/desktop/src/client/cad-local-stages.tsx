/** Live stages reported by the local drawing channel for one conversation. */
import { useCallback, useState } from 'react'
import { waiting, type Progress } from './cad-local-jobs.ts'
import { DisclosureRow } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DisclosureRow.tsx'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import { IconChevronDownOutlineRegular, IconChevronRightOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'

const copy = { waiting, process: '查看过程' }

/** Keep the live region independent of the user-controlled stage list. */
export function LocalStages({ action, stages }: Progress) {
  const [open, setOpen] = useState(false)
  const toggle = useCallback(() => { setOpen(value => !value) }, [])
  return <div>
    <div className={fields.head}>
      <div className={fields.head} role="status" aria-atomic="true">
        <StateDot state="ongoing" size={16} />
        <span className={fields.label}>{action}</span>
      </div>
      <div>
        <DisclosureRow title={copy.process} icon={<IconChevronDownOutlineRegular size={16} />}
          expandable expandOnRowClick open={open} onToggle={toggle} />
      </div>
    </div>
    {open && (stages.length > 0
      ? <ol className={fields.hint}>{stages.map(stage => <li key={stage} className={fields.head}
        aria-current={stage === action ? 'step' : undefined}>
        {stage === action ? <IconChevronRightOutlineRegular size={12} /> : <StateDot state="done" appearance="step" size={12} />}
        {stage === action ? stage : stage.replace(/^正在/u, '')}
      </li>)}</ol>
      : <p className={fields.hint}>{copy.waiting}</p>)}
  </div>
}
