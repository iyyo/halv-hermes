import { useCallback, useId, useMemo, useState, type ChangeEvent, type SubmitEvent } from 'react'
import { Dialog } from '@animate-ui/react/primitives/base-ui/dialog'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { DesktopSettingsSelect } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx'
import modal from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.module.css'
import confirmation from '@deepseek-ai/dsh-client-ui-primitives/src/client/RiskConfirmation.module.css'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import type { SourceMark } from '../cad-source-balloon-contract.ts'
import { sourceInspection, sourcePointLimit, type SourceInspection } from '../cad-source-inspection.ts'
import { sourceInspectionHint } from '../cad-source-inspection-hint.ts'
import type { PositionGroup } from './cad-source-location-state.ts'

type Props = {
  mark: SourceMark
  position?: PositionGroup | undefined
  number: string
  page: number
  otherPoints: number
  onApply: (inspection: SourceInspection | undefined) => void
}

const units = sourceInspection.shape.unit.options.map(value => ({ label: value, value }))
const printed = '原图标注'

function initialFields(mark: SourceMark, position?: PositionGroup) {
  const text = mark.text.trim()
  const hint = mark.inspection ?? sourceInspectionHint(text)
  const fromDrawing = !mark.inspection && mark.original === text && Boolean(hint.lowerLimit || hint.upperLimit)
  return {
    name: hint.name ?? '', point: hint.point ?? (position ? position.group + ' 孔' : ''),
    count: String(hint.count ?? position?.holes.length ?? 1), locations: mark.inspection?.locations,
    unit: hint.unit ?? null, instrument: mark.inspection?.instrument ?? '',
    lowerLimit: hint.lowerLimit ?? '', upperLimit: hint.upperLimit ?? '',
    toleranceSource: mark.inspection?.toleranceSource ?? (fromDrawing ? printed : ''),
  }
}

type Draft = ReturnType<typeof initialFields>
type Confirmation = 'clear' | 'discard' | SourceInspection['unit']

function confirmationText(kind: Confirmation) {
  if (kind === 'clear') return '将移除此气泡的测点、原图位置、量具及公差设置。'
  if (kind === 'discard') return '测点设置有未应用的修改。'
  return `改用 ${kind} 将清空原单位的尺寸上下限及公差依据。切换后请按新单位填写。`
}

function validate(draft: Draft, otherPoints: number) {
  const count = Number(draft.count)
  if (!/^[0-9]{1,3}$/u.test(draft.count) || count < 1 || count > 200) {
    return { field: 'count', message: '测点数须为 1 至 200 的整数。' }
  }
  if (count + otherPoints > sourcePointLimit) {
    return { field: 'count', message: `本页还可设置 ${sourcePointLimit - otherPoints} 个测点。` }
  }
  const result = sourceInspection.safeParse({
    ...draft, count, instrument: draft.instrument.trim() || undefined,
    lowerLimit: draft.lowerLimit.trim() || undefined, upperLimit: draft.upperLimit.trim() || undefined,
    toleranceSource: draft.toleranceSource.trim() || undefined,
  })
  if (result.success) return { inspection: result.data }
  const issue = result.error.issues[0]
  if (!issue) return { message: '请检查测点设置。' }
  const field = issue.path[0]
  if (field === 'unit') return { field, message: '请选择图纸单位。' }
  if (field === 'name') return { field, message: '请填写检验特性名称。' }
  if (field === 'point') return { field, message: '请填写测点名称。' }
  return { field, message: issue.message }
}

/** Keep unconfirmed edits inside this dialog. Only the explicit confirmation binds a reading to points. */
export function SourceInspectionDialog({ mark, position, page, number, otherPoints, onApply }: Props) {
  const id = useId()
  const initial = useMemo(() => initialFields(mark, position), [mark, position])
  const [draft, setDraft] = useState<Draft>()
  const [confirm, setConfirm] = useState<Confirmation>()
  const dirty = draft && (Object.keys(initial) as (keyof Draft)[]).some(key => initial[key] !== draft[key])
  const close = useCallback(() => {
    setDraft(undefined)
    setConfirm(undefined)
  }, [])
  const change = useCallback((open: boolean, event: Dialog.Root.ChangeEventDetails) => {
    if (open) setDraft(initial)
    else if (confirm || dirty) {
      event.cancel()
      setConfirm(confirm ? undefined : 'discard')
    } else close()
  }, [initial, dirty, confirm, close])
  const update = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const { name, value } = event.currentTarget
    if (!draft) return
    const next = { ...draft, [name]: value }
    if ((name === 'lowerLimit' || name === 'upperLimit') && next.toleranceSource === printed) next.toleranceSource = ''
    setDraft(next)
  }, [draft])
  const unit = useCallback((value: SourceInspection['unit']) => {
    if (!draft || draft.unit === value) return
    if (draft.unit && (draft.lowerLimit || draft.upperLimit || draft.toleranceSource)) {
      setConfirm(value)
      return
    }
    setDraft({ ...draft, unit: value })
  }, [draft])
  const apply = useCallback((event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!draft || confirm) return
    const { inspection } = validate(draft, otherPoints)
    if (inspection) {
      if (!mark.inspection || dirty) onApply(inspection)
      close()
    }
  }, [draft, confirm, otherPoints, onApply, close, mark.inspection, dirty])
  const askClear = useCallback(() => { setConfirm('clear') }, [])
  const resume = useCallback(() => { setConfirm(undefined) }, [])
  const accept = useCallback(() => {
    if (draft && confirm && confirm !== 'clear' && confirm !== 'discard') {
      setDraft({ ...draft, unit: confirm, lowerLimit: '', upperLimit: '', toleranceSource: '' })
      setConfirm(undefined)
      return
    }
    if (confirm === 'clear') onApply(undefined)
    close()
  }, [draft, confirm, onApply, close])
  const result = draft && validate(draft, otherPoints)
  const inspection = result?.inspection
  const firstId = `P${page}-${number}-01`
  const lastId = inspection && inspection.count > 1 ? ` 至 P${page}-${number}-${String(inspection.count).padStart(2, '0')}` : ''
  function input(name: Exclude<keyof Draft, 'unit' | 'locations'>, label: string, placeholder: string, maxLength = 64) {
    const numeric = name === 'lowerLimit' || name === 'upperLimit'
    return <label className="halv-restore-field">
      <span className={fields.label}>{label}</span>
      <Input name={name} autoComplete="off" maxLength={maxLength} value={draft?.[name] ?? ''}
        inputMode={name === 'count' ? 'numeric' : numeric ? 'decimal' : 'text'}
        placeholder={placeholder} aria-invalid={dirty && result?.field === name} onChange={update} />
    </label>
  }
  return <Dialog.Root open={Boolean(draft)} onOpenChange={change}>
    <Dialog.Trigger disabled={!mark.text.trim()} render={<Button size="sm" variant="outline" />}>
      {mark.inspection ? `测点 · ${mark.inspection.count}` : '设置测点'}
    </Dialog.Trigger>
    <Dialog.Portal container={document.body} className={modal.root}>
      <Dialog.Backdrop forceRender className={modal.mask} />
      <Dialog.Popup className={`${modal.dialog} ${confirmation.confirmation}`}>
        <div className={modal.content}>
          <div className={modal.header}>
            <Dialog.Title className={modal.title}>气泡 {number} · 检验测点</Dialog.Title>
            {mark.inspection && !confirm && <Button size="sm" onClick={askClear}>解除关联</Button>}
          </div>
          <Dialog.Description className={`${modal.description} ${confirmation.description}`}>尺寸读数　{mark.text}</Dialog.Description>
        </div>
        {confirm ? <>
          <div className={modal.body}>
            <span role="alert" className={confirmation.description}>
              {confirmationText(confirm)}
            </span>
          </div>
          <div className={modal.footer}>
            <Button variant="outline" onClick={accept}>
              {confirm === 'clear' ? '确认解除' : confirm === 'discard' ? '放弃修改' : '切换单位'}
            </Button>
            <Button variant="primary" onClick={resume}>继续编辑</Button>
          </div>
        </> : draft && <>
          <div className={confirmation.confirmationContent}>
            <form id={id} className={modal.description} onSubmit={apply} data-select-portal="">
              <div className="halv-restore-preview">
                {position && <span className={fields.hint}>原图匹配 {position.group} · {position.holes.length} 孔，请核对孔组和测点数。</span>}
                <div className="halv-restore-toolbar">
                  {input('name', '检验特性', '如法兰孔径')}
                  <div className="halv-restore-field">
                    <span className={fields.label}>单位</span>
                    <DesktopSettingsSelect label="单位" choices={units} value={draft.unit} onChange={unit} placeholder="请选择" />
                  </div>
                  {input('point', '测点名称', '如入口法兰孔')}
                  {input('count', '测点数', '1 至 200', 3)}
                </div>
                {input('instrument', '量具', '选填')}
                <div className="halv-restore-toolbar">
                  {input('lowerLimit', '下限尺寸', '选填', 26)}
                  {input('upperLimit', '上限尺寸', '选填', 26)}
                </div>
                {input('toleranceSource', '公差依据', '填写上下限时注明原图或文件条款', 160)}
              </div>
            </form>
          </div>
          <div className={modal.description}>
            {inspection ? <span className={fields.hint} role="status">测点编号　{firstId}{lastId}</span> :
              <span className={dirty ? fields.invalid : fields.hint} role="status">{result?.message}</span>}
          </div>
          <div className={modal.footer}>
            <Dialog.Close render={<Button variant="outline" />}>取消</Dialog.Close>
            <Button variant="primary" form={id} type="submit" disabled={!inspection}>
              {mark.checked ? '应用测点' : '核对读数并应用'}
            </Button>
          </div>
        </>}
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}
