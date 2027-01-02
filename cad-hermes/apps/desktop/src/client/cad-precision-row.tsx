/** Original dimension evidence and the user's independent correction. */
import { useCallback, useId, useState, type ChangeEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import type { PrecisionDecision, PrecisionOption, PrecisionRow } from '../cad-precision-contract.ts'
import { RestoreSelect } from './cad-restore-review-controls.tsx'
import { location, PrecisionPreview } from './cad-precision-preview.tsx'

/** Keep partially typed corrections separate from numeric source evidence. */
export type PrecisionEdit = { source: string; value: string; reason: string; pdfView?: string }

function blocked(row: PrecisionRow, option: PrecisionOption) {
  return Boolean(option.page && (row.pdfBlocked || option.pdfBlocked))
}

/** @param row Original evidence. @param edit Pending input. @returns A complete decision or undefined for invalid input. */
export function decisionFor(row: PrecisionRow, edit: PrecisionEdit): PrecisionDecision | undefined {
  const { source } = edit
  if (source !== 'manual') {
    const option = row.options.find(item => item.id === source)
    if (!option || blocked(row, option)) return
    const decision = { id: row.id, source, value: option.value }
    if (!option.page) return decision
    const pdfView = edit.pdfView?.trim()
    if (!pdfView || pdfView.length > 120) return
    return { ...decision, pdfView }
  }
  const value = Number(edit.value)
  const reason = edit.reason.trim()
  if (!Number.isFinite(value) || value <= 0 || !reason || reason.length > 500) return
  return { id: row.id, source, value, reason }
}

type Props = {
  format: 'DWG' | 'DXF'
  sessionId: string
  jobId: string
  row: PrecisionRow
  saved: PrecisionDecision | undefined
  pending?: boolean
  edit: PrecisionEdit | undefined
  disabled: boolean
  zh: boolean
  update(this: void, id: string, edit?: PrecisionEdit): void
}

function display(value: number) {
  return String(Number(value.toPrecision(14)))
}

function Evidence({ option, row, zh, locate }: {
  option: PrecisionOption
  row: PrecisionRow
  zh: boolean
  locate: (focus: ReturnType<typeof location>) => void
}) {
  const show = useCallback(() => { locate(location(option)) }, [locate, option])
  const sourceId = useId()
  const readOnly = blocked(row, option)
  const { unit } = row
  const value = display(option.value)
  const original = option.text !== value && option.text !== String(option.value)
  return <div className="halv-restore-field">
    <p id={sourceId} className={fields.hint}>{option.label}{option.page && original && <> · <span>{option.text}</span></>}</p>
    {option.page ? <Button size="sm" variant="outline" onClick={show}
      aria-describedby={readOnly ? `${sourceId} ${sourceId}-status` : sourceId}>
      {zh ? '定位' : 'Locate'} · {value} {unit}
    </Button> : <span className={fields.label}>{original ? option.text : value} {unit}</span>}
    {readOnly && <p id={sourceId + '-status'} className={fields.hint}>{zh ? '仅可定位' : 'Preview only'}</p>}
  </div>
}

/** @param props Evidence and session-owned edit. @returns One editable dimension with optional PDF location. */
export function PrecisionRowEditor({ sessionId, jobId, format, row, saved, pending, edit, disabled, zh, update }: Props) {
  const [focus, setFocus] = useState<ReturnType<typeof location>>()
  const closePreview = useCallback(() => { setFocus(undefined) }, [])
  const current = edit ?? {
    source: saved?.source ?? '', value: saved?.source === 'manual' ? display(saved.value) : '', reason: saved?.reason ?? '',
    pdfView: saved?.pdfView ?? '',
  }
  const label = row.handle + ' · ' + row.view
  const selected = row.options.find(option => option.id === current.source)
  const unavailable = selected !== undefined && blocked(row, selected)
  const needsReview = pending || unavailable || Boolean(selected?.page && !current.pdfView?.trim())
  const savedLabel = zh ? '已保存 · 待核对' : 'Saved · Review pending'
  const confirmedLabel = zh ? '已确认' : 'Confirmed'
  const options = row.options.filter(option => !blocked(row, option)).map(option => ({
    value: option.id, label: option.label + ' · ' + display(option.value) + ' ' + row.unit,
  }))
  const manual = zh ? '手动更正' : 'Manual correction'
  const basis = zh ? '确认依据' : 'Evidence'
  const changeSource = useCallback((source: string) => {
    if (source !== current.source) update(row.id, { ...current, source, pdfView: '' })
  }, [row.id, current, update])
  const undo = useCallback(() => { update(row.id) }, [row.id, update])
  const changeValue = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    update(row.id, { ...current, value: event.currentTarget.value })
  }, [row.id, current, update])
  const changeReason = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    update(row.id, { ...current, reason: event.currentTarget.value })
  }, [row.id, current, update])
  const changePdfView = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    update(row.id, { ...current, pdfView: event.currentTarget.value })
  }, [row.id, current, update])
  return <div className={fields.field} role="group" aria-label={label}>
    <div className={fields.head}>
      <StateDot state={edit || !saved || needsReview ? 'warning' : 'done'} />
      <span className={fields.label}>{label} · {row.status} · {row.unit}</span>
      {edit && <span className={fields.hint}>{zh ? '未保存' : 'Unsaved'}</span>}
      {saved && !edit && <span className={fields.hint}>{needsReview ? savedLabel : confirmedLabel}</span>}
    </div>
    <div className="halv-restore-toolbar">
      {row.options.map(option => <Evidence key={option.id} option={option} row={row} zh={zh} locate={setFocus} />)}
    </div>
    <div className="halv-restore-toolbar">
      <RestoreSelect label={basis + ' ' + row.id} placeholder={basis} disabled={disabled}
        choices={[...options, { value: 'manual', label: manual }]} value={unavailable ? null : current.source || null}
        onChange={changeSource} />
      {edit && <Button size="sm" disabled={disabled} onClick={undo}>{zh ? '撤销修改' : 'Undo edit'}</Button>}
      {focus && <Button size="sm" onClick={closePreview}>{zh ? '收起预览' : 'Hide preview'}</Button>}
    </div>
    {selected?.page && <div className="halv-restore-toolbar">
      <div className="halv-restore-field">
        <p className={fields.hint}>{format} {zh ? '块/视图 · 句柄' : 'block/view · Handle'}</p>
        <span className={fields.label}>{row.view} · {row.handle}</span>
      </div>
      <label className="halv-restore-field">
        <span className={fields.label}>{zh ? 'PDF 视图/特性位置' : 'PDF view/feature location'}</span>
        <Input required maxLength={120} disabled={disabled || unavailable} value={current.pdfView ?? ''}
          placeholder={zh ? '主视图右上角法兰孔' : 'Upper right flange hole in the front view'} onChange={changePdfView} />
      </label>
    </div>}
    {unavailable && <p className={fields.invalid} role="alert">
      {zh ? '此 PDF 候选仅可定位，请选择其他依据。' : 'This PDF candidate is preview only. Select another source.'}
    </p>}
    <PrecisionPreview sessionId={sessionId} jobId={jobId} focus={focus} zh={zh} />
    {current.source === 'manual' && <div className="halv-restore-toolbar">
      <label className="halv-restore-field">
        <span className={fields.label}>{zh ? '更正值' : 'Corrected value'} ({row.unit})</span>
        <Input type="number" step="any" min="0" required disabled={disabled} value={current.value}
          onChange={changeValue} />
      </label>
      <label className="halv-restore-field">
        <span className={fields.label}>{zh ? '更正原因' : 'Reason'}</span>
        <Input required maxLength={500} disabled={disabled} value={current.reason}
          onChange={changeReason} />
      </label>
    </div>}
    {edit && selected?.page && !unavailable && !decisionFor(row, edit) && <p className={fields.invalid} role="alert">
      {zh ? '请明确填写 PDF 中的视图或特性位置（最多 120 字）。' :
        'Specify the PDF view or feature location (up to 120 characters).'}
    </p>}
    {edit && !selected?.page && !decisionFor(row, edit) && <p className={fields.invalid} role="alert">
      {zh ? '请选择有效依据，或填写正数更正值和更正原因（最多 500 字）。' :
        'Select valid evidence or enter a positive value and a reason (up to 500 characters).'}
    </p>}
  </div>
}
