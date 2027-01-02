import { useCallback, useId, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { DesktopAccordion } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { precisionItem, precisionReview, type PrecisionItem, type PrecisionReview } from '../cad-precision-contract.ts'
import { batchChoices, inspectionChoices } from '../cad-precision-inspection.ts'
import { PrecisionItemActions } from './cad-precision-item-actions.tsx'
import { RestoreSelect } from './cad-restore-review-controls.tsx'
import { restoreReviewApi } from './cad-restore-review-types.ts'
import { PrecisionSavedItems, PrecisionSavedPreview } from './cad-precision-saved-items.tsx'
import { PrecisionInspectionHeader, previewBlocker, type InspectionPanel } from './cad-precision-inspection-header.tsx'
import { useSheetExport } from './cad-precision-sheet-export.ts'

/** Export shares the review write lock but returns no revision. */
export type InspectionOperation = () => Promise<PrecisionReview | undefined>
type Props = {
  sessionId: string
  review: PrecisionReview
  zh: boolean
  disabled: boolean
  dimensionsDirty: boolean
  run: (operation: InspectionOperation) => Promise<boolean>
}
type Draft = { name: string; lower: string; upper: string; basis: string }

function unchanged(draft: Draft, saved?: PrecisionItem) {
  return saved && draft.name.trim() === saved.name && draft.basis.trim() === saved.basis
    && draft.lower.trim() !== '' && draft.upper.trim() !== ''
    && Number(draft.lower) === saved.lower && Number(draft.upper) === saved.upper
}

function formValues(item?: PrecisionItem): Draft {
  return item ? { name: item.name, lower: String(item.lower), upper: String(item.upper), basis: item.basis }
    : { name: '', lower: '', upper: '', basis: '' }
}

function matchesReceipt(review: PrecisionReview, id: string, item: PrecisionItem | null) {
  const rows = review.inspectionItems?.filter(row => row.id === id) ?? []
  if (!item) return rows.length === 0
  const saved = rows[0]
  return rows.length === 1 && saved?.name === item.name && saved.basis === item.basis
    && saved.lower === item.lower && saved.upper === item.upper
}

function InspectionSheet({ review, zh, disabled, dimensionsDirty, sessionId, run, drafts, update }: Props & {
  drafts: ReadonlyMap<string, Draft>
  update: (key: string, value?: Draft) => void
}) {
  const { jobId, revision, inspectionItems: items = [] } = review
  const choices = useMemo(() => inspectionChoices(review, zh), [review, zh])
  const [selection, setSelection] = useState<string>()
  const [panel, setPanel] = useState<InspectionPanel>('closed')
  const toggle = useCallback((next: string[]) => { setPanel(next.length ? 'editor' : 'closed') }, [])
  const previewId = useId()
  const preview = useRef<HTMLDivElement>(null)
  const nameField = useRef<HTMLInputElement>(null)
  const editFeature = useCallback(() => {
    nameField.current?.scrollIntoView({ block: 'center' })
    nameField.current?.focus({ preventScroll: true })
  }, [])
  const [error, setError] = useState('')
  const { loading, blocked, result, onLoading, onIssues, exportSvg, exportExcel, clearExport } =
    useSheetExport(sessionId, jobId, revision, run)
  const choice = choices.find(entry => entry.id === selection) ?? choices[0]
  const id = choice?.id ?? ''
  const key = JSON.stringify([jobId, id])
  const saved = items.find(item => item.id === id)
  const draft = drafts.get(key)
  const dirty = choices.filter((entry) => {
    const pending = drafts.get(JSON.stringify([jobId, entry.id]))
    return pending && !unchanged(pending, items.find(item => item.id === entry.id))
  })
  const values = draft ?? formValues(saved)
  const lower = Number(values.lower)
  const upper = Number(values.upper)
  const parsed = precisionItem.safeParse({ ...values, id, lower, upper })
  const complete = values.lower.trim() && values.upper.trim()
  const invalidLimits = complete && choice && !(Math.abs(lower) <= 1e6 && Math.abs(upper) <= 1e6
    && lower < upper && choice.diameter + lower > 0 && choice.diameter + lower < choice.diameter + upper)
  const valid = complete && parsed.success && !invalidLimits && !dimensionsDirty && !unchanged(values, saved)
  const targets = batchChoices(choices, id, items).map(entry => entry.id)
    .filter(target => !drafts.has(JSON.stringify([jobId, target])))
  const locked = disabled || !choice || Boolean(choice.blocked)
  const clearFeedback = useCallback(() => {
    setError('')
    clearExport()
  }, [clearExport])
  const select = useCallback((value: string) => {
    setSelection(value)
    clearFeedback()
  }, [clearFeedback])
  const edit = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const { name, value } = event.currentTarget
    update(key, { ...values, [name]: value })
    clearFeedback()
  }, [key, update, values, clearFeedback])
  const discard = useCallback(() => {
    update(key)
    setError('')
  }, [key, update])
  const save = useCallback(async (item: PrecisionItem | null, additionalIds: string[] = []) => {
    if (disabled || !id || (item ? locked : !saved)) return
    clearFeedback()
    const accepted = await run(async () => {
      const result = await restoreReviewApi()?.cadDrawing({
        action: 'precision-item-save', sessionId, jobId, revision, id, item,
        ...(additionalIds.length ? { additionalIds } : {}),
      })
      const next = precisionReview.parse(result)
      if (next.jobId !== jobId || ![id, ...additionalIds].every(target => matchesReceipt(next, target, item))) {
        throw new Error('invalid_inspection_item')
      }
      return next
    })
    if (accepted) update(key)
    else setError(zh ? '检验特性保存失败，已保留输入。请刷新核对后重试。' :
      'Could not save the feature. Edits kept. Refresh and retry.')
  }, [disabled, id, locked, saved, run, sessionId, jobId, revision, update, key, zh, clearFeedback])
  const blocker = previewBlocker(items, choices, choice, dimensionsDirty, zh)
  const pending = dimensionsDirty || dirty.length > 0
  const exportDisabled = disabled || pending || Boolean(blocker) || loading || blocked
  if (blocker && panel === 'preview') setPanel('editor')
  const inputs = [
    { name: 'name', label: zh ? '特性名称' : 'Feature name', props: { maxLength: 64 } },
    { name: 'lower', label: zh ? '下偏差' : 'Lower deviation', props: { type: 'number', step: 'any' } },
    { name: 'upper', label: zh ? '上偏差' : 'Upper deviation', props: { type: 'number', step: 'any' } },
    { name: 'basis', label: zh ? '公差依据' : 'Tolerance basis', props: { maxLength: 120 } },
  ] as const
  const content = <>
    {dimensionsDirty && <p className={fields.hint} role="status">{zh
      ? '尺寸有未保存修改，请先保存确认再加入或导出检验表。'
      : 'Save pending dimension changes before adding features or exporting.'}</p>}
    {choice && <>
      <div className="halv-restore-toolbar">
        <RestoreSelect label={zh ? '选择源圆' : 'Source circle'} disabled={disabled} value={id} onChange={select}
          choices={choices.map(entry => ({ value: entry.id, label: entry.label }))} />
        <span className={fields.label}>{zh ? '源圆直径' : 'Source diameter'} {choice.diameter} {review.units}</span>
      </div>
      {items.length > 0 && !saved && choice.blocked && <p className={fields.hint} role="status">{choice.blocked}</p>}
      {saved && !choice.blocked && <p className={fields.hint} role="status">{zh ? '已加入检验表' : 'Added to sheet'}</p>}
      <div className="halv-restore-toolbar">
        {inputs.map(({ name, label, props }) => <label key={name} className="halv-restore-field">
          <span className={fields.label}>{label}</span>
          <Input {...props} name={name} ref={name === 'name' ? nameField : null}
            required disabled={locked} value={values[name]} onChange={edit} />
        </label>)}
      </div>
      {draft && invalidLimits && <p role="alert" className={fields.invalid}>{zh
        ? '下偏差须小于上偏差，偏差绝对值不超过 1000000，直径加下偏差须为正。'
        : 'Lower must be below upper, both within ±1000000, with a positive minimum diameter.'}</p>}
      <PrecisionItemActions key={JSON.stringify([id, revision])} targets={targets}
        zh={zh} disabled={disabled} saved={Boolean(saved)} draft={Boolean(draft)}
        item={!locked && valid ? parsed.data : undefined} save={save} discard={discard} />
    </>}
    <PrecisionSavedItems review={review} choices={choices} zh={zh} selected={id} onSelect={select} disabled={disabled} preview={preview} />
    {blocked && !loading && <p role="status" className={fields.invalid}>
      {zh ? '导出前请在气泡图预览中处理待核对项。' : 'Resolve issues in the preview before export.'}
    </p>}
    {dirty.length > 0 && <p className={fields.hint} role="status">
      {zh ? '导出前请保存或放弃修改 · ' : 'Save or discard changes before export · '}{dirty.map(entry => entry.id).join('、')}
    </p>}
    <div className="halv-restore-toolbar">
      <Button size="sm" variant="outline" disabled={exportDisabled} onClick={exportSvg}>
        {zh ? '导出气泡图与检验表' : 'Export balloon drawing and inspection sheet'}
      </Button>
      <Button size="sm" variant="outline" disabled={exportDisabled} onClick={exportExcel}>
        {zh ? '导出 Excel 检验表' : 'Export Excel inspection sheet'}
      </Button>
    </div>
    {error && <p role="alert" className={fields.invalid}>{error}</p>}
    {result === 'failed' ? <p role="alert" className={fields.invalid}>{zh
      ? '导出失败，请预览气泡图检查待调整项。原图已移动或换版时请重新读图。'
      : 'Export failed. Check balloon placement in the preview. Reopen the drawing if moved or changed.'}</p>
      : result && <p role="status" className={fields.hint}>
        {result === 'xlsx' ? (zh ? '已导出 Excel 检验表' : 'Excel inspection sheet exported')
          : (zh ? '已导出气泡图与检验表' : 'Balloon drawing and inspection sheet exported')}
      </p>}
  </>
  return <DesktopAccordion.Root<string> keepMounted value={panel === 'closed' ? [] : ['editor']} onValueChange={toggle}>
    <DesktopAccordion.Item value="editor">
      <PrecisionInspectionHeader zh={zh} disabled={disabled} panel={panel} onChange={setPanel} choice={choice}
        items={items} onSelect={select} blocker={blocker} dirty={pending} previewId={previewId} />
      <div id={previewId}>
        {panel === 'preview' && !blocker && <PrecisionSavedPreview sessionId={sessionId} review={review} zh={zh}
          selected={id} onSelect={select} disabled={disabled} onEdit={editFeature} run={run}
          onIssues={onIssues} onLoading={onLoading} preview={preview} />}
      </div>
      {choice && <DesktopAccordion.Panel><div className="halv-restore-body">{content}</div></DesktopAccordion.Panel>}
    </DesktopAccordion.Item>
  </DesktopAccordion.Root>
}

/** Preserve unsaved circle edits across drawing switches within the current review session. */
export function PrecisionInspection(props: Props) {
  const [drafts, setDrafts] = useState(() => new Map<string, Draft>())
  const update = useCallback((key: string, value?: Draft) => {
    setDrafts((previous) => {
      const next = new Map(previous)
      if (value) next.set(key, value)
      else next.delete(key)
      return next
    })
  }, [])
  if (props.review.balloonSource && !props.review.viewMatches?.length && !props.review.inspectionItems?.length) return null
  return <InspectionSheet key={props.review.jobId} {...props} drafts={drafts} update={update} />
}
