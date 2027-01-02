/** Session-scoped review of conflicting drawing dimensions. */
import { useCallback, useEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { precisionReview, type PrecisionReview, type PrecisionDecision } from '../cad-precision-contract.ts'
import { decisionFor, PrecisionRowEditor, type PrecisionEdit } from './cad-precision-row.tsx'
import { CadDisclosure, RestoreSelect } from './cad-restore-review-controls.tsx'
import { restoreReviewCopy } from './cad-restore-review-copy.ts'
import { restoreReviewApi } from './cad-restore-review-types.ts'
import { confirmedDecisions, connectionPdfMatches, reviewRow } from '../cad-precision-pair.ts'
import { drawingChoices, PrecisionTitles } from './cad-precision-titles.tsx'
import { PrecisionMatches } from './cad-precision-matches.tsx'
import { PrecisionParts } from './cad-precision-parts.tsx'
import { PrecisionTable } from './cad-precision-table.tsx'
import { PrecisionPositions } from './cad-precision-positions.tsx'
import { PrecisionInspection } from './cad-precision-inspection.tsx'
import { usePrecisionEvents } from './cad-precision-events.ts'
import { sourceFormat } from './cad-precision-source.ts'
import { PrecisionFlangeRebuild } from './cad-precision-flange-rebuild.tsx'
import { PrecisionFlangeScale } from './cad-precision-flange-scale.tsx'
import { PrecisionConnectionGeometry } from './cad-precision-connection.tsx'
import { PrecisionConnectionDraft } from './cad-precision-connection-draft.tsx'
import { savePrecisionReview, type ReviewSaving } from './cad-precision-review-save.ts'
import { useCadWorkbench } from './cad-workbench.tsx'
import './cad-restore-review.css'

type Drafts = Map<string, Map<string, PrecisionEdit>>
type SessionProps = { sessionId: string; drafts: Drafts; setDrafts: Dispatch<SetStateAction<Drafts>> }
function ReviewSession({ sessionId, drafts, setDrafts }: SessionProps) {
  const activate = useCadWorkbench()?.activate
  const [reviews, setReviews] = useState<PrecisionReview[]>([])
  const [hasShownReview, setHasShownReview] = useState(false)
  const reviewPanel = useRef<HTMLDivElement>(null)
  const [selection, setSelection] = useState<string>()
  const [version, setVersion] = useState(0)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState<ReviewSaving>()
  const busy = saving !== undefined
  const [saveFailure, setSaveFailure] = useState<string>()
  const [removed, setRemoved] = useState<{ jobId: string; revision: number; names: string }>()
  const writing = useRef(false)
  const refresh = useCallback(() => { setVersion(value => value + 1) }, [])
  const { zh, reading } = usePrecisionEvents(sessionId, setSelection, refresh)
  const copy = restoreReviewCopy(zh)
  useEffect(() => {
    const api = restoreReviewApi()
    if (!api) return
    let active = true
    setLoading(true)
    void api.cadDrawing({ action: 'precision-list', sessionId }).then((value) => {
      if (!active) return
      const list = precisionReview.array().parse(value)
      const ids = new Set(list.map(item => item.jobId))
      if (list.some(item => !/^[a-f0-9]{64}$/u.test(item.jobId))) throw new Error('invalid_precision_job')
      if (ids.size !== list.length) throw new Error('duplicate_precision_job')
      if (list.length) {
        setHasShownReview(true)
        activate?.()
      }
      setSelection(current => current && ids.has(current) ? current : list[0]?.jobId)
      setReviews(previous => list.map(item => previous.find(old =>
        old.jobId === item.jobId && old.revision > item.revision) ?? item))
      setFailed(false)
    }).catch(() => { if (active) setFailed(true) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [sessionId, version, activate])

  const review = reviews.find(item => item.jobId === selection) ?? reviews[0]
  const jobId = review?.jobId
  const key = JSON.stringify([sessionId, jobId])
  const update = useCallback((id: string, edit?: PrecisionEdit) => {
    setSelection(jobId)
    setDrafts((previous) => {
      const next = new Map(previous)
      const changes = new Map(previous.get(key))
      if (edit) changes.set(id, edit)
      else changes.delete(id)
      if (changes.size) next.set(key, changes)
      else next.delete(key)
      return next
    })
  }, [jobId, key, setDrafts])
  const edits = drafts.get(key)
  const saved = new Map(review?.decisions.map(item => [item.id, item]))
  const decisions: PrecisionDecision[] = []
  let invalid = false
  const rows = review?.rows.map(row => reviewRow(row, review.titleEvidence)) ?? []
  for (const row of rows) {
    const edit = edits?.get(row.id)
    const decision = edit ? decisionFor(row, edit) : saved.get(row.id)
    if (decision) decisions.push(decision)
    else if (edit) invalid = true
  }
  const save = useCallback((change?: Parameters<typeof savePrecisionReview>[1]) => savePrecisionReview({
    review, loading, invalid, edits, decisions, sessionId, key, jobId, setReviews, setDrafts, setSaving,
    setSaveFailure, setRemoved, writing,
  }, change), [review, loading, invalid, edits, decisions, sessionId, key, jobId, setDrafts])
  const submit = useCallback(() => { void save() }, [save])
  const progress = reading && <div className="halv-cad-result">
    <div className={fields.head} role="status">
      <StateDot state="ongoing" size={16} />
      <span className={fields.label}>{zh ? '正在核对上传图纸的尺寸和视图' : 'Checking dimensions and views in the uploaded drawing'}</span>
    </div>
  </div>
  const retry = failed && <div className="halv-restore-notice" role="alert">
    <div className={fields.head}>
      <StateDot state="error" size={16} />
      <span className={fields.invalid}>{zh ? '尺寸确认记录读取失败' : 'Could not load dimension reviews'}</span>
    </div>
    <Button size="sm" disabled={loading || busy} onClick={refresh}>{copy.retry}</Button>
  </div>
  if (!hasShownReview) return <>{progress}{retry}</>
  const hasRows = rows.length > 0
  const title = zh ? '尺寸冲突确认' : 'Review dimension conflicts'
  const refreshButton = <Button size="sm" disabled={loading || busy} onClick={refresh}>{zh ? '刷新' : 'Refresh'}</Button>
  // Keep the dialog owner in the same React slot even when a refresh removes the last review.
  const panel = (summary: ReactNode, content?: ReactNode) => <>{progress}
    <CadDisclosure title={hasRows ? title : (zh ? '原图审阅' : 'Review drawing')} defaultOpen>
      <div className="halv-restore-body" aria-busy={loading || busy} ref={reviewPanel} tabIndex={-1}
        role="region" aria-label={zh ? '精度审阅' : 'Precision review'}>
        {retry}
        {summary}
        <PrecisionPositions sessionId={sessionId} review={review} zh={zh} disabled={busy || loading || failed}
          fallbackFocus={reviewPanel} />
        {content}
      </div>
    </CadDisclosure>
  </>
  if (!review || !jobId) return panel(!failed && <div className={fields.head} role="status">
    <span className={fields.hint}>{zh ? '暂无可审阅图纸' : 'No drawings to review'}</span>
    {refreshButton}
  </div>)
  const { revision, flangeScale } = review
  const format = sourceFormat(review.name)
  const confirmed = new Set(confirmedDecisions(review).map(item => item.id))
  const state = edits || confirmed.size < rows.length ? 'warning' : 'done'
  const hasViews = Boolean(review.viewMatches?.length)
  const viewHint = review.partEvidence
    ? (zh ? '可先对照装配明细和连接端候选。' : 'Review the parts list and connection candidates.')
    : (zh ? '可先核对连接端的圆径和孔位。' : 'Review the connection diameters and hole positions first.')
  return panel(
    <>
      {reviews.length > 1 && <RestoreSelect label={zh ? '选择图纸' : 'Drawing'} value={jobId}
        choices={drawingChoices(reviews)} disabled={busy} onChange={setSelection} />}
      <div className={fields.head} role="status">
        {hasRows && <StateDot state={busy || loading ? 'ongoing' : state} />}
        <span className={fields.label}>{reviews.length === 1 && review.name + ' · '}
          {flangeScale ? (zh ? '英寸标注' : 'Inch annotations') : review.units}
          {hasRows && <> · {zh ? '确认记录修订' : 'Review revision'} {revision}</>}</span>
        {hasRows && <span className={fields.hint}>{zh ? '已确认' : 'Confirmed'} {confirmed.size}/{rows.length}</span>}
        {refreshButton}
      </div>
    </>,
    <>
      {flangeScale && <PrecisionFlangeScale key={key} evidence={flangeScale} zh={zh} />}
      {review.connectionGeometry && <div className="halv-restore-toolbar" role="status">
        <StateDot state={hasViews ? 'done' : 'warning'} />
        <span className={fields.label}>{hasViews ? (zh ? '通用视图识别已建立' : 'General view recognition established')
          : (zh ? '通用视图识别未完成' : 'General view recognition incomplete')}</span>
        <span className={fields.hint}>{hasViews
          ? (zh ? '尺寸和视图审阅可继续。' : 'Dimension and view review can continue.') : viewHint}</span>
      </div>}
      <PrecisionTitles sessionId={sessionId} review={review} zh={zh} />
      <PrecisionTable key={'table-' + jobId} sessionId={sessionId} review={review} zh={zh} />
      {review.partEvidence && <PrecisionParts key={jobId + review.partEvidence.evidenceFingerprint}
        sessionId={sessionId} jobId={jobId} evidence={review.partEvidence} zh={zh} />}
      {review.connectionGeometry && <PrecisionConnectionGeometry key={'connection-' + jobId} evidence={review.connectionGeometry} zh={zh}
        sessionId={sessionId} jobId={jobId} revision={revision} canCreateRestore={connectionPdfMatches(review)}
        sectionBindingDecisions={review.sectionBindingDecisions} sectionRegionDecisions={review.sectionRegionDecisions}
        projectionDecisions={review.projectionDecisions} disabled={busy || loading} save={save} />}
      {review.connectionDraft && review.connectionGeometry && <PrecisionConnectionDraft key={JSON.stringify([jobId, revision])}
        sessionId={sessionId} jobId={jobId} revision={revision} geometry={review.connectionGeometry} zh={zh}
        disabled={busy || loading || !!reading || failed} />}
      {!flangeScale && review.rebuild && <PrecisionFlangeRebuild key={JSON.stringify([jobId, revision, review.rebuild])}
        sessionId={sessionId} jobId={jobId} revision={revision} rebuild={review.rebuild} zh={zh} format={format}
        disabled={busy || loading || !!reading || failed || state === 'warning'} />}
      <PrecisionMatches key={jobId} sessionId={sessionId} review={review} zh={zh} disabled={busy || loading} save={save} />
      {removed?.jobId === jobId && removed.revision === revision && <span className={fields.hint} role="status">
        {zh ? '核对依据已变更，以下特性已移出检验表，请重新确认。' : 'Evidence changed. Review and add these features again. '}{removed.names}
      </span>}
      {!flangeScale && <PrecisionInspection sessionId={sessionId} review={review} zh={zh} disabled={busy || loading || failed}
        dimensionsDirty={Boolean(edits)} run={save} />}
      {rows.map(row => <PrecisionRowEditor key={JSON.stringify([jobId, row.id])} sessionId={sessionId} jobId={jobId}
        row={row} saved={saved.get(row.id)} edit={edits?.get(row.id)} zh={zh} disabled={busy} format={format}
        pending={saved.has(row.id) && !confirmed.has(row.id)} update={update} />)}
      {hasRows && saveFailure === jobId && <p role="alert" className={fields.invalid}>
        {zh ? '保存失败，已保留输入。请刷新核对后重试。原 PDF 已移动或换版时，请重新读图。' :
          'Save failed. Your edits are kept. Refresh and retry. If the PDF moved or changed, reopen the drawings.'}
      </p>}
      {hasRows && <Button size="sm" variant="primary" disabled={busy || loading || invalid || !edits || !decisions.length}
        onClick={submit}>{saving === 'dimensions' ? copy.saving : copy.save}</Button>}
    </>,
  )
}

/** @param props.sessionId Active conversation. @returns Reviews with drafts isolated by conversation and drawing. */
export function CadPrecisionReview({ sessionId }: { sessionId: string }) {
  const [drafts, setDrafts] = useState<Drafts>(() => new Map())
  return <ReviewSession key={sessionId} sessionId={sessionId} drafts={drafts} setDrafts={setDrafts} />
}
