import { useCallback, useEffect, useMemo, useState } from 'react'
import { Dialog } from '@animate-ui/react/primitives/base-ui/dialog'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { DesktopSettingsSelect } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import { IconChevronLeftOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Tag.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import modal from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.module.css'
import { balloonScopeItems } from '../cad-balloon-candidates.ts'
import type { BalloonMode } from '../cad-balloon-contract.ts'
import type { MeasurementScope } from '../cad-measurement-contract.ts'
import { BalloonCanvas } from './cad-balloon-canvas.tsx'
import { useBalloonDraft, type BalloonSession } from './cad-balloon-draft.ts'
import { BalloonList } from './cad-balloon-list.tsx'
import { BalloonOperation } from './cad-balloon-operation.tsx'
import { BalloonScope } from './cad-balloon-scope.tsx'
import { useBalloonSelection } from './cad-balloon-selection.ts'
import type { BalloonZoom } from './cad-balloon-zoom.ts'
import { ReportDialog } from './cad-report-dialog.tsx'

const modes = [{ value: 'group', label: '按组' }, { value: 'hole', label: '逐孔' }] as const
type Action = 'close' | 'reload' | BalloonMode | { mode: BalloonMode; operation: string }
type Props = BalloonSession & {
  initialItem?: string
  initialPoint?: string | undefined
  onOpenChange?: (open: boolean) => void
}

/** @param props Session and selected drawing version from the current inspection. */
export function BalloonWorkspace(props: Props) {
  const [open, setVisible] = useState(false)
  const { initialItem = '', initialPoint, onOpenChange } = props
  const setOpen = useCallback((value: boolean) => {
    setVisible(value)
    onOpenChange?.(value)
  }, [onOpenChange])
  const [operation, setOperation] = useState('')
  const [scope, setScope] = useState<MeasurementScope>()
  const [details, setDetails] = useState(false)
  const [zoom, setZoom] = useState<BalloonZoom>(1)
  const enlarged = typeof zoom !== 'number' || zoom > 1
  const [pending, setPending] = useState<Action>()
  const { draft, busy, error, clearError, dirty, save, load, place, arrange, selectItems } = useBalloonDraft(props, open)
  const current = draft?.current
  const sheet = draft?.source.sheet
  const items = useMemo(() => sheet ? balloonScopeItems(sheet) : [], [sheet])
  const { selection, select, setSelected, workspace, focus } = useBalloonSelection(draft?.candidates, {
    item: initialItem, point: initialPoint,
  })
  const { active, point, key } = selection
  const mark = draft?.marks.find(row => row.key === key)
  const locked = Boolean(busy || pending)
  const changed = operation.trim() !== (current?.operation ?? '')
  const editable = Boolean(current && !locked && !changed)
  useEffect(() => {
    if (!open) return
    const compact = window.matchMedia('(max-width: 700px)')
    const fitSelection = () => { setZoom(compact.matches ? 'compact' : 1) }
    fitSelection()
    compact.addEventListener('change', fitSelection)
    return () => { compact.removeEventListener('change', fitSelection) }
  }, [open])
  const locateFromDialog = useCallback((target: string) => {
    const placed = draft?.marks.find(row => row.key === target)?.center
    focus(target)
    setDetails(!placed)
    if (placed) setZoom(value => typeof value === 'number' && value >= 3 ? value : 'selection')
  }, [draft, focus])
  const reflow = useCallback(() => {
    arrange()
    if (!mark?.locked) select(key, point?.id)
  }, [arrange, mark?.locked, select, key, point?.id])
  const toggle = useCallback(() => { setDetails(value => !value) }, [])
  const locate = useCallback(() => {
    setDetails(false)
    setZoom(enlarged ? 1 : 'selection')
  }, [enlarged])
  const update = useCallback((value: string) => {
    clearError()
    setOperation(value)
  }, [clearError])
  const run = useCallback((action: Action) => {
    setPending(undefined)
    if (action === 'close') {
      setOpen(false)
      return
    }
    if (typeof action === 'object') {
      void load(draft?.source, action.mode, action.operation)
      return
    }
    const nextMode = action === 'reload' ? draft?.mode : action
    const nextOperation = action === 'reload' ? operation.trim() : current?.operation
    void load(draft?.source, nextMode, nextOperation)
  }, [draft, operation, current, load, setOpen])
  const ask = useCallback((action: Action) => {
    if (dirty) setPending(action)
    else run(action)
  }, [dirty, run])
  const change = useCallback((value: boolean, event: Dialog.Root.ChangeEventDetails) => {
    if (value) {
      setOperation('')
      setScope(undefined)
      setSelected({ item: initialItem, point: initialPoint })
      setPending(undefined)
      setDetails(false)
      setOpen(true)
    } else if (pending || (draft && busy) || dirty) {
      event.cancel()
      if (pending) setPending(undefined)
      else if (!busy) ask('close')
    } else setOpen(false)
  }, [ask, pending, draft, busy, dirty, initialItem, initialPoint, setSelected, setOpen])
  const confirm = useCallback(() => { if (pending) run(pending) }, [pending, run])
  const cancel = useCallback(() => {
    clearError()
    setPending(undefined)
    setOperation(current?.operation ?? '')
  }, [current, clearError])
  const submit = useCallback(() => {
    if (!locked && operation.trim()) ask('reload')
  }, [locked, operation, ask])
  const retry = useCallback(() => {
    if (error?.retry === 'save') void save()
    else if (error) ask(error.retry)
  }, [ask, error, save])
  const commit = useCallback(() => { void save() }, [save])
  const mode = draft?.mode ?? 'group'
  const locateButton = active && mark?.center &&
    <Button size="sm" variant="outline" onClick={locate}>{enlarged ? '查看全图' : '放大选中'}</Button>
  return <Dialog.Root open={open} onOpenChange={change}>
    <Dialog.Trigger render={<Button size="sm" variant="outline" />}>
      {initialItem ? '检验气泡图' : '生成气泡图'}
    </Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Popup ref={workspace} className={`${modal.dialog} halv-flange-workspace`} data-details={details} data-selecting="false" data-select-portal="">
        <header className={modal.header}>
          <Dialog.Close disabled={Boolean(draft && busy)} render={<Button size="sm"
            icon={<IconChevronLeftOutlineRegular size={16} />} />}>返回图纸</Dialog.Close>
          <Dialog.Title className={modal.title}>检验气泡图</Dialog.Title>
          <Dialog.Description className={fields.hint}>
            {current ? current.operation + (current.revision ? ' · 修订 ' + String(current.revision) : ' · 新草稿') : '排布预览'}
          </Dialog.Description>
          {draft?.source.sheet.part === 'flange' && <DesktopSettingsSelect<BalloonMode> label="编号方式" value={mode}
            choices={modes} onChange={ask} disabled={locked || Boolean(current && changed)} />}
          {draft && <span className="halv-flange-toggle">
            <Button size="sm" variant="outline" aria-expanded={details} onClick={toggle}>
              {details ? '收起清单' : '工序与清单'}
            </Button>
          </span>}
          {current && <div className={fields.head}>
            <Button size="sm" disabled={!editable} onClick={reflow}>重排未锁定项</Button>
            <Button size="sm" variant={dirty || !current.revision ? 'primary' : 'outline'} disabled={!editable || Boolean(draft.issues.length) ||
              !draft.marks.length || (!dirty && current.revision > 0)} onClick={commit}>
              {busy === '正在保存气泡草稿' ? '保存中' : '保存草稿'}
            </Button>
            {current.revision > 0 && <ReportDialog {...props} plan={current} draft={draft} dirty={dirty} onLocate={locateFromDialog}
              key={JSON.stringify([current.operation, current.mode, current.revision])} scope={scope} disabled={!editable} />}
          </div>}
        </header>
        {draft ? <BalloonCanvas draft={draft} selection={selection} editable={editable} zoom={zoom} onZoom={setZoom}
          onSelect={select} onPlace={place} /> :
          <div className="halv-flange-stage" />}
        <aside inert={Boolean(pending)}>
          {draft && <>
            <BalloonOperation value={operation} onChange={update} loaded={current?.operation}
              disabled={locked} onSubmit={submit} onCancel={cancel} />
            {current && <BalloonScope items={items} itemIds={draft.itemIds} disabled={!editable} onApply={selectItems}
              allowOrder={!current.revision && !draft.hasParentPlan} initialOrder={draft.initialOrder} />}
            <BalloonList {...props} draft={draft} selected={key} pointId={point?.id} onLocate={locateFromDialog}
              onSelect={select} editable={editable} onPlace={place} dirty={dirty} onWorkpiece={setScope} />
          </>}
        </aside>
        <footer className="halv-flange-footer">
          <div className={modal.header}>
            {pending ? <>
              <span className={fields.label} role="alert">检验范围或气泡位置有未保存的修改。</span>
              <Button size="sm" variant="outline" onClick={confirm}>{pending === 'close' ? '放弃并关闭' : '放弃并切换'}</Button>
              <Button size="sm" variant="primary" onClick={cancel}>继续编辑</Button>
            </> : busy ? <div role="status" className={fields.head}><StateDot state="ongoing" />{busy}</div> :
              error ? <>
                <span className={fields.label} role="alert">{error.message}</span>
                {locateButton}
                <Button size="sm" onClick={retry} variant="outline">
                  {error.retry === 'save' ? '重试保存' : draft ? '重新读取草稿' : '重新读取图纸'}
                </Button>
              </> : <>
                {active && <span className={fields.label}>
                  {String(active.number).padStart(2, '0')}　{point?.holeId && point.label + ' · '}{active.item.statement}
                </span>}
                {editable && <span className={fields.hint}>拖动气泡可锁定位置</span>}
                {locateButton}
                {current && <Tag tone={dirty ? 'warning' : 'neutral'}>
                  {dirty || !current.revision ? '未保存' : '草稿已保存'}
                </Tag>}
              </>}
          </div>
        </footer>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}
