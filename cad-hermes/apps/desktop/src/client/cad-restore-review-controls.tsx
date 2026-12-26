/** Shared desktop controls for the conversation's CAD tools. */
import type { ComponentProps, ReactNode } from 'react'
import { DesktopAccordion, DesktopSettingsButton } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { IconChevronRightOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx'

export { DesktopSettingsSelect as RestoreSelect } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'

/** Use the desktop primary action for the current review step. */
export function RestoreButton({ primary, ...props }: ComponentProps<typeof DesktopSettingsButton> & { primary?: boolean }) {
  if (primary === undefined) return <DesktopSettingsButton {...props} />
  return <Button size="sm" variant={primary ? 'primary' : 'outline'} {...props} />
}

/** Keep unsaved form values mounted when the user collapses a section. */
export function CadDisclosure({ title, defaultOpen = false, children }: {
  title: string
  defaultOpen?: boolean
  children: ReactNode
}) {
  return <DesktopAccordion.Root<string> keepMounted defaultValue={defaultOpen ? ['content'] : []}>
    <DesktopAccordion.Item value="content">
      <DesktopAccordion.Header className="halv-cad-heading">
        <DesktopAccordion.Trigger className="halv-cad-trigger">
          <IconChevronRightOutlineRegular size={14} />
          {title}
        </DesktopAccordion.Trigger>
      </DesktopAccordion.Header>
      <DesktopAccordion.Panel>{children}</DesktopAccordion.Panel>
    </DesktopAccordion.Item>
  </DesktopAccordion.Root>
}
