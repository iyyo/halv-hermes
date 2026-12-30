/** Shared desktop controls for the conversation's CAD tools. */
import type { ComponentProps, ReactNode } from 'react'
import { DesktopAccordion, DesktopSettingsButton } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { IconChevronDownOutlineRegular, IconChevronRightOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx'
import menu from '@deepseek-ai/dsh-client-ui-primitives/src/client/Menu.module.css'
import modal from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.module.css'

export { DesktopSettingsSelect as RestoreSelect } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'

/** Use the desktop primary action for the current review step. */
export function RestoreButton({ primary, ...props }: ComponentProps<typeof DesktopSettingsButton> & { primary?: boolean }) {
  if (primary === undefined) return <DesktopSettingsButton {...props} />
  return <Button size="sm" variant={primary ? 'primary' : 'outline'} {...props} />
}

const renderDisclosure: ComponentProps<typeof DesktopAccordion.Trigger>['render'] = (props, { open }) => (
  <Button {...props} size="sm">
    {open ? <IconChevronDownOutlineRegular size={14} /> : <IconChevronRightOutlineRegular size={14} />}
    {props.children}
  </Button>
)

/** Keep unsaved form values mounted when the user collapses a section. */
export function CadDisclosure({ title, defaultOpen = false, bodyClassName, children }: {
  title: string
  defaultOpen?: boolean
  bodyClassName?: string
  children: ReactNode
}) {
  return <DesktopAccordion.Root<string> keepMounted defaultValue={defaultOpen ? ['content'] : []}>
    <DesktopAccordion.Item value="content">
      <DesktopAccordion.Header className={modal.title}>
        <DesktopAccordion.Trigger className={menu.item} render={renderDisclosure}>{title}</DesktopAccordion.Trigger>
      </DesktopAccordion.Header>
      <DesktopAccordion.Panel>
        {bodyClassName ? <div className={bodyClassName}>{children}</div> : children}
      </DesktopAccordion.Panel>
    </DesktopAccordion.Item>
  </DesktopAccordion.Root>
}
