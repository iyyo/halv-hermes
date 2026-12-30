import { useCallback, useId, useRef, useState, type ChangeEvent } from 'react'
import { Modal } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.tsx'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import dialog from '@deepseek-ai/dsh-client-ui-primitives/src/client/RiskConfirmation.module.css'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { Checkbox } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Checkbox.tsx'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import form from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/SettingsForm.module.css'
import { DesktopSettingsSelect } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import type { StemRecipe } from '../cad-stem-model.ts'
import type { StemThread } from '../cad-stem-features.ts'
import type { LocalCadApi } from './cad-local-progress.tsx'
import { useStemDraft } from './cad-stem-edit-drafts.ts'
import { StemDatumFields } from './cad-stem-datum-fields.tsx'
import { editedIndices, previewSegment, previewSegments } from './cad-stem-edit-values.ts'
import { StemFeatureFields } from './cad-stem-feature-fields.tsx'
import { StemFeaturePreview } from './cad-stem-inspection-view.tsx'

type Props = {
  api: LocalCadApi
  sessionId: string
  jobId: string
  recipe: StemRecipe
  busy: boolean
  status?: string | undefined
}

function ThreadLength({ thread }: { thread: StemThread }) {
  if (thread.kind === 'external') return <span>外螺纹有效长度 {thread.length} mm</span>
  const total = (Math.round(thread.drillDepth * 1000) + Math.round(thread.tipDepth * 1000)) / 1000
  return <span>内螺纹有效深度 {thread.length} mm · 钻孔总深 {total} mm</span>
}

/** Show the selected fit and the effect on the axial chain before generating a revision. */
export function StemEdit({ api, sessionId, jobId, recipe, busy, status }: Props) {
  const formId = useId()
  const formRef = useRef<HTMLFormElement>(null)
  const editButton = useRef<HTMLButtonElement>(null)
  const [minimized, setMinimized] = useState(false)
  const { editing, index, current, values, datums, pending, sending, open, select, change, changeDatums,
    edits, combined, combine, error, cancel, dismiss, submit } = useStemDraft(api, sessionId, jobId, recipe, busy)
  const changeLength = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    change({ length: event.target.value })
  }, [change])
  const changeDiameter = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    change({ diameter: event.target.value })
  }, [change])
  const changeDesignation = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    change({ designation: event.target.value })
  }, [change])
  const close = useCallback(() => {
    if (pending) setMinimized(true)
    else {
      dismiss()
      // A failed minimized job reopens the dialog without a focused trigger.
      editButton.current?.focus()
    }
  }, [pending, dismiss])
  const discard = useCallback(() => {
    cancel()
    editButton.current?.focus()
  }, [cancel])
  const edit = useCallback(() => {
    setMinimized(false)
    open()
  }, [open])
  const batch = editing && combined ? previewSegments(recipe, index, edits, datums) : undefined
  const target = batch?.errorIndex
  const field = batch?.field
  const locateError = useCallback(() => {
    if (target === undefined) return
    select(String(target))
    const input = field && formRef.current?.elements.namedItem(field)
    if (input instanceof HTMLInputElement) input.focus()
  }, [select, target, field])
  const trigger = <Button ref={editButton} size="sm" variant="outline" disabled={pending} onClick={edit}>轴段与公差</Button>
  if (!editing || (pending && minimized)) return trigger
  const { length, diameter } = values
  const end = index === 0 ? '左端' : index === recipe.segments.length - 1 ? '右端' : undefined
  const modified = editedIndices(recipe, edits)
  const preview = batch ?? previewSegment(recipe, index, values, datums)
  const { segment, tolerance, changes } = preview
  const footer = <>
    {pending ? <span className={fields.labelGroup} role="status">
      <StateDot state="ongoing" size={16} />
      <span className={fields.label}>{status ?? '正在生成新版'}</span>
    </span> : (preview.error || error) && <span className={fields.labelGroup}>
      <span role="alert" className={fields.invalid}>{preview.error ?? error}</span>
    </span>}
    <Button variant="outline" onClick={pending ? close : discard}>{pending ? '收起' : combined ? '放弃全部' : '取消'}</Button>
    <Button type="submit" form={formId} variant="primary" disabled={pending || !changes}>
      {sending ? '生成中…' : '生成新版'}
    </Button>
  </>
  return <>
    {trigger}
    <Modal open title="轴段与公差" closeLabel="关闭轴段编辑" onClose={close}
      className={dialog.confirmation ?? ''} contentClassName={dialog.confirmationContent ?? ''} footer={footer}>
      <form ref={formRef} id={formId} className={fields.field} data-select-portal="" onSubmit={(event) => {
        event.preventDefault()
        if (changes) {
          setMinimized(false)
          void submit(changes)
        }
      }}>
        <DesktopSettingsSelect label="选择轴段" value={String(index)} disabled={pending}
          choices={recipe.segments.map((item, i) => ({ value: String(i), label: '轴段 ' + String(i + 1) +
            ' · 原 Ø' + String(item.diameter) + (item.designation ? ' ' + item.designation : '') }))}
          onChange={select} />
        {(combined || modified.length > 1) && <>
          <div className={fields.head}>
            <Checkbox label="合并生成" checked={combined} disabled={pending} onChange={combine} />
            <span className={fields.hint} aria-live="polite">
              {modified.length ? (combined ? '已选轴段 ' : '仅生成当前段 · 已改 ') + modified.map(i => i + 1).join('、') : '暂无轴段修改'}
            </span>
          </div>
          {target !== undefined && target !== index &&
            <Button type="button" size="sm" variant="outline" disabled={pending}
              onClick={locateError}>前往轴段 {target + 1}</Button>}
        </>}
        <label className={fields.head}><span className={fields.label}>段长 (mm)</span>
          <Input name="length" data-modal-autofocus="" className={fields.label ?? ''} type="number" value={length} disabled={pending}
            min={0.001} step={0.001} onChange={changeLength} />
        </label>
        <label className={fields.head}><span className={fields.label}>轴径 (mm)</span>
          <Input name="diameter" className={fields.label ?? ''} type="number" value={diameter} disabled={pending}
            min={0.001} step={0.001} onChange={changeDiameter} />
        </label>
        <label className={fields.head}><span className={fields.label}>轴公差代号</span>
          <Input name="designation" className={fields.label ?? ''} value={values.designation} disabled={pending}
            placeholder="选填，如 k6" onChange={changeDesignation} />
        </label>
        {current.designation && !values.designation.trim() &&
          <span className={fields.hint} role="status">将移除原轴公差代号 {current.designation}。</span>}
        {segment && tolerance && <div className={[form.form, fields.hint].join(' ')} aria-live="polite">
          {tolerance.state === 'review'
            ? <span>Ø{segment.diameter} {tolerance.designation} 的公差待核，极限尺寸留空。</span>
            : <>
              <span className={fields.label}>
                Ø{segment.diameter} {tolerance.designation}　极限尺寸{' '}
                {(tolerance.lower / 1000).toFixed(3)}～{(tolerance.upper / 1000).toFixed(3)} mm
              </span>
              <span>{tolerance.source}</span>
            </>}
        </div>}
        <StemFeatureFields current={current} end={end} values={values} disabled={pending} onChange={change} />
        {segment && <StemFeaturePreview recipe={preview.recipe} index={index} />}
        {segment && <div className={[form.form, fields.hint].join(' ')} aria-live="polite">
          {segment.thread && <ThreadLength thread={segment.thread} />}
          {segment.centerHole && <span>{end}中心孔 B{segment.centerHole.diameter}/{segment.centerHole.outerDiameter}
            {' · '}含钻尖总深 {Number((segment.centerHole.depth + segment.centerHole.tipDepth).toFixed(3))} mm</span>}
          <span>轴向位置 {segment.start}～{segment.end} mm　总长 {preview.total} mm（参考）</span>
        </div>}
        <StemDatumFields count={recipe.segments.length} datums={datums} preview={preview.recipe}
          disabled={pending} onChange={changeDatums} />
      </form>
    </Modal>
  </>
}
