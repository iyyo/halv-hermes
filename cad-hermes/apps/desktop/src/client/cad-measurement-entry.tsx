import { useCallback, useRef, useState } from 'react'
import { Dialog } from '@animate-ui/react/primitives/base-ui/dialog'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import modal from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.module.css'
import confirmation from '@deepseek-ai/dsh-client-ui-primitives/src/client/RiskConfirmation.module.css'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { controlLabel, type InspectionItem, type InspectionPosition, type InspectionSheet } from '../cad-inspection-contract.ts'
import type { MeasurementScope } from '../cad-measurement-contract.ts'
import { threadGauge } from '../cad-thread-statement.ts'
import type { LocalCadApi } from './cad-attachments.ts'
import { DiscardReading, WorkpieceForm, WorkpieceSummary } from './cad-measurement-controls.tsx'
import { buildMeasurement, emptyMeasurement, MeasurementFields, type MeasurementDraft } from './cad-measurement-fields.tsx'
import { MeasurementHistory } from './cad-measurement-history.tsx'
import { useMeasurementState } from './cad-measurement-state.ts'

export interface MeasurementContext {
  api: LocalCadApi
  sessionId: string
  operation?: string
  balloonNumber?: number
  onWorkpiece?: (scope: MeasurementScope) => void
  onAdvance: (item: InspectionItem, position: InspectionPosition) => void
}

type Props = MeasurementContext & {
  sheet: InspectionSheet
  item: InspectionItem
  position: InspectionPosition
  disabled?: boolean
  balloonNext?: { item: InspectionItem; position: InspectionPosition; sameRow: boolean } | undefined
}

function following(sheet: InspectionSheet, item: InspectionItem, position: InspectionPosition) {
  const positionIndex = item.positions.findIndex(row => row.id === position.id)
  const itemIndex = sheet.characteristics.findIndex(row => row.id === item.id)
  if (positionIndex < 0 || itemIndex < 0) return
  const point = item.positions[positionIndex + 1]
  if (point) return { item, position: point, sameRow: true }
  const next = sheet.characteristics.slice(itemIndex + 1)
    .find(row => row.id !== item.id && !row.reference && row.positions.length)
  if (next?.positions[0]) return { item: next, position: next.positions[0], sameRow: false }
}

const emptyGauge: MeasurementDraft = { ...emptyMeasurement, kind: 'GAUGE' }

/** Record the selected workpiece and point, preserving the original reading on each remeasurement. */
export function MeasurementEntry({ api, sessionId, sheet, item, position, onAdvance, operation,
  balloonNumber, balloonNext, onWorkpiece, disabled: inactive }: Props) {
  const [open, setOpen] = useState(false)
  const [scope, setScope] = useState<MeasurementScope>()
  const [switching, setSwitching] = useState(false)
  const pointKey = JSON.stringify([sessionId, sheet.versionId, item.id, position.id])
  const [entry, setEntry] = useState<{
    key: string
    editing: string | null
    initial: MeasurementDraft
    draft: MeasurementDraft
  }>()
  const current = entry?.key === pointKey ? entry : undefined
  const editing = current?.editing
  const initial = current?.initial ?? emptyMeasurement
  const draft = current?.draft ?? emptyMeasurement
  const gauge = sheet.part === 'stem' ? threadGauge(item) : undefined
  const [leaving, setLeaving] = useState<'close' | 'switch' | 'history'>()
  const [saved, setSaved] = useState('')
  const body = useRef<HTMLDivElement>(null)
  const target = open && scope ? { jobId: sheet.versionId, itemId: item.id, positionId: position.id, scope } : undefined
  const { page, loading, saving, error, load, save } = useMeasurementState(api, sessionId, target)
  const chooseScope = !scope || switching
  const latest = page?.rows[0]?.id ?? null
  const writing = editing !== undefined || page?.total === 0
  const changed = writing && editing !== undefined && page?.page === 1 && editing !== latest
  const dirty = (Object.keys(draft) as (keyof MeasurementDraft)[]).some(key => draft[key] !== initial[key])
  const next = balloonNumber === undefined ? following(sheet, item, position) : balloonNext
  const isFlangePosition = sheet.part === 'flange' && item.dimensionId === 'position-dimension'
  const input = buildMeasurement(draft, isFlangePosition)
  const busy = loading || saving
  const disabled = busy || !input || page?.page !== 1 || changed
  const reset = useCallback(() => {
    setEntry(undefined)
    setLeaving(undefined)
    setSaved('')
    if (body.current) body.current.scrollTop = 0
  }, [])
  const discard = useCallback(() => {
    reset()
    if (leaving === 'switch') setSwitching(true)
    if (leaving === 'close') setOpen(false)
  }, [leaving, reset])
  const resume = useCallback(() => { setLeaving(undefined) }, [])
  const cancelScope = useCallback(() => {
    if (scope) setSwitching(false)
    else setOpen(false)
  }, [scope])
  const apply = useCallback((value: MeasurementScope) => {
    reset()
    setScope(value)
    onWorkpiece?.(value)
    setSwitching(false)
    if (scope?.operation === value.operation && scope.batch === value.batch && scope.piece === value.piece) load(1)
  }, [reset, load, scope, onWorkpiece])
  const switchPiece = useCallback(() => {
    if (dirty) setLeaving('switch')
    else setSwitching(true)
  }, [dirty])
  const back = useCallback(() => {
    if (dirty) setLeaving('history')
    else reset()
  }, [dirty, reset])
  const changeOpen = useCallback((value: boolean, event: Dialog.Root.ChangeEventDetails) => {
    if (!value && (saving || leaving || dirty)) {
      event.cancel()
      if (!saving) setLeaving(leaving ? undefined : 'close')
      return
    }
    reset()
    setSwitching(false)
    setOpen(value)
  }, [dirty, saving, leaving, reset])
  const retry = useCallback(() => { load(1) }, [load])
  const remeasurement = gauge && page?.rows[0]?.input.reading.kind === 'GAUGE' ? emptyGauge : emptyMeasurement
  const edit = useCallback(() => {
    reset()
    setEntry({ key: pointKey, editing: latest, initial: remeasurement, draft: remeasurement })
  }, [latest, pointKey, remeasurement, reset])
  const changeDraft = useCallback((value: MeasurementDraft) => {
    setEntry({ key: pointKey, editing: editing === undefined ? latest : editing, initial, draft: value })
    setSaved('')
  }, [editing, initial, latest, pointKey])
  const submit = useCallback(async (advance: boolean) => {
    if (disabled) return
    const result = await save(input)
    if (!result) return
    reset()
    const previous = balloonNumber
      ? '上一测点 ' + String(balloonNumber).padStart(2, '0') + ' · ' + position.label + ' 已保存，待复核'
      : '上一测点已保存，待复核'
    setSaved(advance ? previous : '实测已保存')
    if (advance && next) onAdvance(next.item, next.position)
  }, [balloonNumber, disabled, input, next, onAdvance, position.label, reset, save])
  const saveOnly = useCallback(() => { void submit(false) }, [submit])
  const saveNext = useCallback(() => { void submit(true) }, [submit])
  return <Dialog.Root open={open} onOpenChange={changeOpen}>
    <Dialog.Trigger disabled={Boolean(inactive)} render={<Button size="sm" variant="outline" />}>实测记录</Dialog.Trigger>
    <Dialog.Portal container={document.body} className={modal.root}>
      <Dialog.Backdrop forceRender className={modal.mask} />
      <Dialog.Popup className={`${modal.dialog} ${confirmation.confirmation}`}>
        <div className={modal.content}>
          <div className={modal.header}>
            <Dialog.Title className={modal.title}>{chooseScope ? '选择工件' : '实测记录'}</Dialog.Title>
            {saving ? <span className={fields.head} role="status"><StateDot state="ongoing" />保存中</span> :
              !leaving && <Dialog.Close render={<Button size="sm" />}>关闭</Dialog.Close>}
          </div>
          <Dialog.Description className={modal.description}>
            {balloonNumber && String(balloonNumber).padStart(2, '0') + '　'}
            {controlLabel(sheet.part, item.dimensionId)
              ? <>{item.statement}{position.holeId && ' · ' + position.label}</>
              : <>{item.name} · {position.label} · 名义值 {item.nominal} {item.unit}</>}
          </Dialog.Description>
        </div>
        {leaving ? <DiscardReading action={leaving} cancel={resume} discard={discard} /> :
          chooseScope ? <WorkpieceForm scope={scope} operation={operation} onApply={apply} onCancel={cancelScope} /> : <>
            <div ref={body} className={confirmation.confirmationContent}>
              <div className={modal.description} data-select-portal="">
                <WorkpieceSummary scope={scope} onSwitch={switchPiece} disabled={saving} total={page?.total} />
                {loading && <p role="status" className={fields.head}><StateDot state="ongoing" />正在读取实测记录</p>}
                {saved && <p role="status" className={fields.hint}>{saved}</p>}
                {changed && <p role="alert" className={fields.invalid}>已有新记录，请返回历史核对后再复测。</p>}
                {page && (writing ?
                  <MeasurementFields value={draft} onChange={changeDraft} disabled={busy} unit={item.unit} gauge={gauge}
                    isFlangePosition={isFlangePosition} /> :
                  <MeasurementHistory page={page} onPage={load} disabled={busy} />)}
              </div>
            </div>
            {error && <div className={modal.footer}>
              <span role="alert" className={fields.label}>
                <span className={fields.head}><StateDot state="error" />{error}</span>
              </span>
              <Button size="sm" variant="outline" disabled={busy} onClick={retry}>刷新</Button>
            </div>}
            {page && <div className={modal.footer}>
              {writing ? <>
                {!!page.total && <Button disabled={busy} onClick={back}>返回历史</Button>}
                <Button variant={next ? 'outline' : 'primary'} disabled={disabled} onClick={saveOnly}>保存</Button>
                {next && <Button variant="primary" disabled={disabled} onClick={saveNext}>
                  {next.sameRow ? '保存并转下一测点' : '保存并转下一项'}
                </Button>}
              </> : page.page === 1 ? <Button variant="primary" onClick={edit} disabled={busy}>新增复测</Button>
                : <Button onClick={retry} disabled={busy}>回到最新记录</Button>}
            </div>}
          </>}
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}
