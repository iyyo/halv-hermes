import { useCallback, type MouseEvent } from 'react'
import { Dialog } from '@animate-ui/react/primitives/base-ui/dialog'
import { Menu } from '@animate-ui/react/primitives/base-ui/menu'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx'
import menu from '@deepseek-ai/dsh-client-ui-primitives/src/client/Menu.module.css'
import type { SourceUpload } from '../cad-source-balloon-contract.ts'
import { useCadWorkbench } from './cad-workbench.tsx'

export type SourceChoice = { label: string; upload: SourceUpload }

/** A later drawing may have no source. Require explicit selection across turns. */
export function SourceBalloonTrigger({ choices, hasModel, open }: {
  choices: SourceChoice[]
  hasModel: boolean
  open: (file: SourceUpload) => void
}) {
  const layout = useCadWorkbench()
  const choose = useCallback((event: MouseEvent<HTMLElement>) => {
    const choice = choices[Number(event.currentTarget.dataset.index)]
    if (choice) open(choice.upload)
  }, [choices, open])
  if (!choices.length) return <Dialog.Trigger render={<Button size="sm" variant="outline" />}>
    {hasModel ? '原件气泡图' : '生成气泡图'}
  </Dialog.Trigger>
  return <Menu.Root>
    <Menu.Trigger render={<Button size="sm" variant="outline" />}>
      生成气泡图<IconChevronDownOutlineRegular size={14} />
    </Menu.Trigger>
    <Menu.Portal>
      <Menu.Positioner className="halv-drawing-download-menu" sideOffset={4} align="end">
        <Menu.Popup aria-label="选择标泡原件" className="halv-restore-preview-viewport">
          {choices.map(({ label, upload }, index) => <Menu.Item className={menu.item} nativeButton render={<button type="button" />}
            key={label + upload.id} data-index={index} title={label} onClick={choose}>
            <span className={menu.itemLabel}>{label}</span>
          </Menu.Item>)}
          {layout && <Menu.Item className={menu.item} nativeButton render={<button type="button" />}
            onClick={layout.attachDrawing}>添加原图</Menu.Item>}
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  </Menu.Root>
}
