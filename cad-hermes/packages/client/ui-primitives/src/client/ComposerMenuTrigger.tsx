import type { ComponentProps, ReactNode } from 'react'
import clsx from 'clsx'
import { IconChevronDownOutlineRegular } from './icons/index.tsx'
import css from './ComposerMenuTrigger.module.css'

/** Shared trigger for menus alongside the composer. */
export function ComposerMenuTrigger({ label, icon, open, ...button }: Pick<ComponentProps<'button'>,
  'aria-label' | 'title' | 'disabled' | 'onClick'> & {
  readonly label: string
  readonly icon?: ReactNode
  readonly open: boolean
}) {
  return <button type="button" className={css.trigger} aria-haspopup="menu" aria-expanded={open} {...button}>
    {icon != null && <span className={css.triggerIcon} aria-hidden>{icon}</span>}
    <span className={css.triggerLabel}>{label}</span>
    <span className={clsx(css.chevron, open && css.chevronOpen)} aria-hidden>
      <IconChevronDownOutlineRegular />
    </span>
  </button>
}
