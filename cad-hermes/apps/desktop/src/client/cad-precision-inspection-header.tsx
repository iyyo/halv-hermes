import { useCallback, useId } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { DesktopAccordion } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import { IconChevronDownOutlineRegular, IconChevronRightOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx'
import modal from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.module.css'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import type { PrecisionItem } from '../cad-precision-contract.ts'
import type { inspectionChoices } from '../cad-precision-inspection.ts'

type Choice = ReturnType<typeof inspectionChoices>[number]
export type InspectionPanel = 'closed' | 'editor' | 'preview'

function sourceHint(choice: Choice, zh: boolean) {
  const section = zh ? '跨视图候选' : 'Cross-view candidates'
  return [section, choice.id, choice.blocked].join(' · ')
}

/**
 * @param items Saved inspection rows for this drawing.
 * @param choices Admission results for the current revision.
 * @param choice Circle selected in the editor.
 * @param dimensionsDirty Whether the review has unsaved dimension changes.
 * @param zh Whether to display Chinese guidance.
 * @returns The next action required for preview, or undefined when all saved rows are eligible.
 */
export function previewBlocker(items: PrecisionItem[], choices: Choice[], choice: Choice | undefined,
  dimensionsDirty: boolean, zh: boolean) {
  for (const item of items) {
    const source = choices.find(entry => entry.id === item.id)
    if (!source) return item.id + (zh ? ' · 找不到源圆，请重新读图' : ' · Source circle missing. Reopen the drawing.')
    if (source.blocked) return sourceHint(source, zh)
  }
  if (items.length) return
  if (!choice) return zh ? '未找到跨视图源圆，请读取含源圆和对应投影的图纸'
    : 'No cross-view circle found. Open a drawing with a circle and its projection.'
  if (dimensionsDirty) return zh ? '先点「保存确认」，再添加检验特性' : 'Select Save review before adding a feature.'
  if (choice.blocked) return sourceHint(choice, zh)
  return zh ? '填写名称、上下偏差和公差依据，点「确认并加入检验表」'
    : 'Enter a name, both deviations and a tolerance basis, then select Confirm and add to sheet.'
}

type Props = {
  zh: boolean
  disabled: boolean
  panel: InspectionPanel
  onChange: (panel: InspectionPanel) => void
  choice: Choice | undefined
  items: PrecisionItem[]
  onSelect: (id: string) => void
  blocker: string | undefined
  dirty: boolean
  previewId: string
}

/** @param props Active drawing, editor state and eligibility. @returns The disclosure and its independent preview action. */
export function PrecisionInspectionHeader(props: Props) {
  const { zh, disabled, panel, onChange, choice, items, onSelect, blocker } = props
  const hintId = useId()
  const savedOnly = zh ? '仅预览已保存的检验特性' : 'Preview shows saved features only.'
  const hint = blocker ?? (props.dirty && savedOnly)
  const open = panel === 'preview'
  const toggle = useCallback(() => {
    if (!open && items[0] && !items.some(item => item.id === choice?.id)) onSelect(items[0].id)
    onChange(open ? 'editor' : 'preview')
  }, [open, items, choice, onSelect, onChange])
  const showLabel = zh ? '预览气泡图' : 'Preview balloons'
  const hideLabel = zh ? '收起气泡图' : 'Hide balloons'
  return <div className="halv-connection-row">
    {choice && <DesktopAccordion.Header className={modal.title}>
      <DesktopAccordion.Trigger render={<Button size="sm" />}>
        {panel === 'closed' ? <IconChevronRightOutlineRegular size={14} /> : <IconChevronDownOutlineRegular size={14} />}
        {zh ? '外图检验特性' : 'Drawing inspection features'}
      </DesktopAccordion.Trigger>
    </DesktopAccordion.Header>}
    <Button size="sm" variant="outline" disabled={disabled || Boolean(blocker)} aria-expanded={open}
      aria-controls={props.previewId} aria-describedby={hint ? hintId : undefined} onClick={toggle}>
      {open ? hideLabel : showLabel}
    </Button>
    {hint && <span id={hintId} role="status" className={fields.hint}>{hint}</span>}
  </div>
}
