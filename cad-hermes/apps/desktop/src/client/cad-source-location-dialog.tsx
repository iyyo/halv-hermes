import { useCallback, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { Dialog } from '@animate-ui/react/primitives/base-ui/dialog'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { DesktopSettingsSelect, DesktopSettingsToggle } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import menu from '@deepseek-ai/dsh-client-ui-primitives/src/client/Menu.module.css'
import modal from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.module.css'
import type { SourcePage } from '../cad-source-balloon-contract.ts'
import type { SourceInspection } from '../cad-source-inspection.ts'
import { CadInspectionBrand } from './cad-inspection-brand.tsx'
import { SourceLocationCanvas } from './cad-source-location-canvas.tsx'
import { useSourceLocations, type LocationEditor, type PositionGroup } from './cad-source-location-state.ts'

type Props = {
  sheet: SourcePage
  position?: PositionGroup | undefined
  number: string
  text: string
  plan: SourceInspection
  onApply: (plan: SourceInspection) => void
}

const directions = [{ label: '顺时针', value: 'clockwise' }, { label: '逆时针', value: 'counterclockwise' }] as const

function PointList({ plan, prefix, editor }: { plan: SourceInspection; prefix: string; editor: LocationEditor }) {
  const { draft, select } = editor
  const list = useRef<HTMLDivElement>(null)
  const locate = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    select(Number(event.currentTarget.value))
  }, [select])
  useLayoutEffect(() => {
    const active = list.current?.querySelector('[aria-pressed="true"]')
    if (typeof active?.scrollIntoView === 'function') active.scrollIntoView({ block: 'nearest' })
  }, [draft?.selected, draft?.locations.length])
  if (!draft) return null
  return <div className="halv-restore-body">
    <div className={fields.head}>
      <span className={fields.label}>{plan.name} · {plan.unit}</span>
      <span className={fields.hint}>已定位 {draft.locations.length} / {plan.count}</span>
    </div>
    <div ref={list} className="halv-restore-preview-viewport">
      {Array.from({ length: plan.count }, (_, index) => {
        const active = Boolean(draft.locations[index]) && index === draft.selected
        const id = prefix + '-' + String(index + 1).padStart(2, '0')
        const label = plan.count > 1 ? `${plan.point} ${index + 1}` : plan.point
        return <Button key={id} onClick={locate} value={index} disabled={!draft.locations[index]} aria-pressed={active}
          aria-label={`${label} ${id}`} className={active ? `${menu.item} ${menu.selectedFill}` : menu.item}>
          <span className={menu.itemLabel}>{label}</span>
          <span className={fields.hint}>{id}</span>
        </Button>
      })}
    </div>
  </div>
}

function instructions(editor: LocationEditor) {
  const { draft, error, ring, complete } = editor
  if (!draft || error) return error
  if (draft.replacing) return `在图上重新点选测点 ${draft.selected + 1} 的位置。`
  if (ring?.length === 2) return complete ? '请核对首孔和测点顺序。' : '请核对孔组，点选首孔。'
  if (ring && !complete) return '请核对视图和孔组，点选首孔后按所选方向编号。'
  if (editor.unmatched && !draft.locations.length) {
    if (editor.singlePdfRingCount) {
      return `标注为 ${editor.unmatched} 孔，本页仅识别到一组 ${editor.singlePdfRingCount} 孔。请核对视图和页码。`
    }
    return `本页未识别到完整的 ${editor.unmatched} 孔组。请核实孔位后按顺序点选。`
  }
  if (!complete) return `在原图上点选测点 ${draft.locations.length + 1} 的位置。`
  if (ring) return '请核对首孔、编号方向和现场检验顺序。'
  return '选择编号可查看或调整对应位置。'
}

function LocationControls({ editor, position }: { editor: LocationEditor; position: PositionGroup | undefined }) {
  const { draft, ring, rings, prompt, complete } = editor
  if (!draft) return null
  if (prompt) return <>
    <span role="alert" className={fields.label}>
      {prompt === 'clear' ? '清除此气泡的全部位置，保留测点编号和检验设置？' : '测点位置有未应用的修改。'}
    </span>
    <Button size="sm" variant="outline" onClick={editor.confirm}>{prompt === 'clear' ? '确认清除' : '放弃修改'}</Button>
    <Button size="sm" variant="primary" onClick={editor.cancel}>继续编辑</Button>
  </>
  const choices = rings.map((group, i) => ({ value: String(i), label: `候选孔组 ${position?.group ?? i + 1} · ${group.length} 孔` }))
  choices.push({ value: 'manual', label: '手动点选' })
  return <>
    {rings.length > 0 && !draft.locations.length && <DesktopSettingsSelect label="定位方式" value={draft.method}
      choices={choices} onChange={editor.method} />}
    {ring && complete && position && <span className={fields.label}>{position.group} · {ring.length} 孔</span>}
    {ring && ring.length > 2 && !draft.replacing && <DesktopSettingsToggle label="编号方向" choices={directions} value={draft.direction} onChange={editor.direction} />}
    {complete && <Button size="sm" variant="outline" onClick={editor.replace}>
      {draft.replacing ? '取消调整' : '调整选中位置'}</Button>}
    {!ring && !complete && draft.locations.length > 0 && <Button size="sm" variant="outline" onClick={editor.undo}>撤销上个</Button>}
    {draft.locations.length > 0 && !draft.replacing && <Button size="sm" onClick={editor.restart}>
      {ring ? '重选首孔' : '重新定位'}</Button>}
    <span role="status" className={editor.error ? fields.invalid : fields.hint}>{instructions(editor)}</span>
  </>
}

export function SourceLocationDialog({ sheet, position, number, text, plan, onApply }: Props) {
  const editor = useSourceLocations(sheet, text, plan, onApply, position)
  const [details, setDetails] = useState(false)
  const toggle = useCallback(() => { setDetails(value => !value) }, [])
  const locked = Boolean(editor.prompt)
  return <Dialog.Root open={Boolean(editor.draft)} onOpenChange={editor.change}>
    <Dialog.Trigger render={<Button size="sm" variant="outline" />}>
      {plan.locations ? '查看测点位置' : '定位测点'}
    </Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Popup className={`${modal.dialog} halv-flange-workspace`} data-details={details} data-selecting="false">
        <header className={modal.header}>
          <CadInspectionBrand />
          <Dialog.Close render={<Button size="sm" />}>返回气泡</Dialog.Close>
          <Dialog.Title className={modal.title}>气泡 {number} · 测点定位</Dialog.Title>
          <Dialog.Description className={fields.hint}>{text}</Dialog.Description>
          <span className="halv-flange-toggle">
            <Button size="sm" variant="outline" aria-expanded={details} onClick={toggle}>{details ? '收起清单' : '测点清单'}</Button>
          </span>
          {plan.locations && <Button size="sm" disabled={locked} onClick={editor.clear}>清除位置</Button>}
          <Button size="sm" variant="primary" disabled={locked || !editor.complete || !editor.dirty || editor.placing}
            onClick={editor.apply}>应用位置</Button>
        </header>
        {editor.draft && <SourceLocationCanvas sheet={sheet} editor={editor} />}
        <aside inert={locked}>
          <PointList plan={plan} prefix={`P${sheet.page}-${number}`} editor={editor} />
        </aside>
        <footer className="halv-flange-footer">
          <div className={`${modal.header} halv-restore-toolbar`} data-select-portal="">
            <LocationControls editor={editor} position={position} />
          </div>
        </footer>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}
