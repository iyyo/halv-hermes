import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { DesktopSettingsButton } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import { IconPanelLeftOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx'
import { WorkbenchContext } from './cad-workbench-context.ts'
import './cad-workbench.css'

export { useCadWorkbench } from './cad-workbench-context.ts'

export function CadWorkbench({ host, children }: { host: HTMLElement; children: ReactNode }) {
  const [active, setActive] = useState(false)
  const [previewClosed, setPreviewClosed] = useState(false)
  const open = active && !previewClosed
  const activate = useCallback(() => { setActive(true) }, [])
  useEffect(() => {
    const sessionId = host.dataset.conversationSession
    const update = (event: Event) => {
      if (!(event instanceof CustomEvent) || event.detail?.sessionId !== sessionId || typeof event.detail?.open !== 'boolean') return
      setPreviewClosed(!event.detail.open)
    }
    window.addEventListener('halv-cad-preview-visibility', update)
    return () => { window.removeEventListener('halv-cad-preview-visibility', update) }
  }, [host])
  const [instructions, setInstructions] = useState(true)
  const [usage, setUsage] = useState(false)
  const expander = useRef<HTMLButtonElement | null>(null)
  const zh = host.ownerDocument.documentElement.lang.startsWith('zh')
  const header = host.closest('[data-phase]')?.querySelector('[data-conversation-header-corner]')
  const focusComposer = useCallback(() => {
    setInstructions(true)
    // The composer is owned by the host and becomes visible after the state update.
    requestAnimationFrame(() => host.querySelector<HTMLElement>('[data-composer-card] [contenteditable="true"]')?.focus())
  }, [host])
  const attachDrawing = useCallback(() => {
    const input = host.querySelector<HTMLInputElement>('[data-composer-card] input[type="file"]:enabled')
    if (input) {
      setInstructions(true)
      input.click()
    } else focusComposer()
  }, [host, focusComposer])
  const workbench = useMemo(() => ({ active, activate, attachDrawing }), [active, activate, attachDrawing])
  const hideInstructions = useCallback(() => {
    setInstructions(false)
    requestAnimationFrame(() => expander.current?.focus())
  }, [])
  const toggleUsage = useCallback(() => {
    setUsage(visible => !visible)
  }, [])
  const controls = <div className="halv-instructions-toolbar" role="group" aria-label={zh ? '指令与记录' : 'Instructions and history'}>
    {instructions ? <>
      <Button size="sm" variant="ghost" aria-pressed={usage} onClick={toggleUsage}>
        {zh ? '用量' : 'Usage'}
      </Button>
      <Button size="sm" variant="ghost" aria-expanded="true" onClick={hideInstructions}
        aria-label={zh ? '收起' : 'Hide'} title={zh ? '收起指令' : 'Hide instructions'}>
        <IconPanelLeftOutlineRegular size={16} aria-hidden />
      </Button>
    </> : <Button ref={expander} size="sm" variant="outline" aria-expanded={false} onClick={focusComposer}>
      <IconPanelLeftOutlineRegular size={16} aria-hidden />
      {zh ? '展开指令' : 'Show instructions'}
    </Button>}
  </div>
  return <WorkbenchContext.Provider value={workbench}>
    <section className="halv-workbench" aria-label={zh ? '图纸工作区' : 'Drawing workspace'}
      hidden={!active} data-halv-workbench={open ? '' : undefined}
      data-halv-workbench-inline={active && previewClosed || undefined}
      data-halv-instructions={instructions ? 'open' : 'closed'} data-halv-usage={usage && instructions || undefined}>
      {open && (header ? createPortal(controls, header) : controls)}
      <div className="halv-workbench-details">{children}</div>
      {open && <div data-halv-paper="" className="halv-workbench-paper">
        <div className="halv-workbench-paper-empty">
          <h3>{zh ? '绘制或还原图纸' : 'Draw or restore a drawing'}</h3>
          <p>{zh ? '输入零件规格，或添加要还原的原图。' : 'Enter part specifications or attach a drawing to restore.'}</p>
          <div className="halv-workbench-empty-actions">
            <Button size="sm" variant="primary" onClick={focusComposer}>{zh ? '输入绘图要求' : 'Enter drawing instructions'}</Button>
            <DesktopSettingsButton onClick={attachDrawing}>{zh ? '添加原图' : 'Attach original'}</DesktopSettingsButton>
          </div>
        </div>
        <p className="halv-workbench-paper-idle">{zh ? '选择下方的图纸进行预览。' : 'Choose a drawing preview below.'}</p>
      </div>}
    </section>
  </WorkbenchContext.Provider>
}
