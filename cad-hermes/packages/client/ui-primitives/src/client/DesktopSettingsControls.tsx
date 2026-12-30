import { useCallback, useState, type ReactNode } from 'react'
import { Select } from '@animate-ui/react/primitives/base-ui/select'
import { Toggle } from '@animate-ui/react/primitives/base-ui/toggle'
import { ToggleGroup } from '@animate-ui/react/primitives/base-ui/toggle-group'
import { Button } from '@animate-ui/react/primitives/buttons/button'
import { DatePicker, Dialog, Group, Popover } from 'react-aria-components'
import { IconChevronDownOutlineRegular } from './icons/index.tsx'
import css from './DesktopSettingsControls.module.css'
import overlay from './HoverCard.module.css'

export { Accordion as DesktopAccordion } from '@animate-ui/react/primitives/base-ui/accordion'
export { Tabs as DesktopTabs } from '@animate-ui/react/primitives/base-ui/tabs'
export { Popover as DesktopPopover } from '@animate-ui/react/primitives/base-ui/popover'
export { Tooltip as DesktopTooltip } from '@animate-ui/react/primitives/base-ui/tooltip'
export { Button as DesktopButton } from '@animate-ui/react/primitives/buttons/button'
export { Calendar, CalendarGrid, CalendarCell, Heading as CalendarHeading, Button as CalendarButton } from 'react-aria-components'
export { I18nProvider as CalendarLocale } from 'react-aria-components/I18nProvider'
export { parseDate as parseCalendarDate } from '@internationalized/date'

/** React Aria picker parts that share selection, overlay and focus with Calendar. */
export const DesktopDatePicker = { Root: DatePicker, Group, Popover, Dialog } as const

interface Choice<T extends string> { value: T; label: ReactNode }

/** Shared appearance for native settings buttons that own their menu behavior. */
export const desktopSettingsControlClassName = css.control

export function DesktopSettingsToggle<T extends string>({ label, value, choices, onChange }: {
  label: string
  value: T
  choices: readonly Choice<T>[]
  onChange(this: void, value: T): void
}) {
  const change = useCallback((values: readonly T[]) => {
    if (values[0] !== undefined) onChange(values[0])
  }, [onChange])
  return <ToggleGroup<T> aria-label={label} value={[value]} className={css.toggleGroup} onValueChange={change}>
    {choices.map(choice => <Toggle key={choice.value} value={choice.value} className={css.control} render={<Button />}>
      {choice.label}
    </Toggle>)}
  </ToggleGroup>
}

export function DesktopSettingsSelect<T extends string>({ label, value, choices, onChange, disabled, placeholder }: {
  label: string
  value: T | null
  choices: readonly Choice<T>[]
  onChange(this: void, value: T): void
  disabled?: boolean
  placeholder?: string
}) {
  const [container, setContainer] = useState<HTMLElement | undefined>()
  // Select keeps hidden options for keyboard typeahead. The portal must not add a flex gap.
  const inline = container?.hasAttribute('data-select-portal')
  const attach = useCallback((node: HTMLElement | null) => {
    if (node) setContainer(node.closest<HTMLElement>('[data-shortcut-modal="settings"], [data-select-portal]') ?? undefined)
  }, [])
  const change = useCallback((next: T | null) => { if (next !== null) onChange(next) }, [onChange])
  return <Select.Root<T> value={value} modal={false} disabled={disabled ?? false} onValueChange={change}>
    <Select.Trigger ref={attach} aria-label={label} className={css.control}>
      {choices.find(choice => choice.value === value)?.label ?? placeholder ?? value}
      <Select.Icon className={css.selectIcon}><IconChevronDownOutlineRegular size={14} /></Select.Icon>
    </Select.Trigger>
    <Select.Portal {...(container ? { container } : {})} className={inline ? overlay.portal : undefined}>
      <Select.Positioner align="end" sideOffset={4} alignItemWithTrigger={false} className={css.positioner}>
        <Select.Popup className={css.popup}>
          <Select.List>
            {choices.map(choice => <Select.Item key={choice.value} value={choice.value} className={css.item}>
              <Select.ItemText>{choice.label}</Select.ItemText>
              <span className={css.indicator} aria-hidden="true"><Select.ItemIndicator>✓</Select.ItemIndicator></span>
            </Select.Item>)}
          </Select.List>
        </Select.Popup>
      </Select.Positioner>
    </Select.Portal>
  </Select.Root>
}

export function DesktopSettingsButton({ children, onClick, disabled }: {
  children: ReactNode
  onClick(this: void): void
  disabled?: boolean
}) {
  return <Button type="button" className={css.control} onClick={onClick} disabled={disabled}>{children}</Button>
}
