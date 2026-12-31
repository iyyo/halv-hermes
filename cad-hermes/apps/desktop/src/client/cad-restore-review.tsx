/** Review persisted drawing recognition beside the desktop conversation composer. */
import { useCallback, useEffect, useState } from 'react'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import detail from '@deepseek-ai/dsh-client-ui-primitives/src/client/DetailDocument.module.css'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import risk from '@deepseek-ai/dsh-client-ui-primitives/src/client/RiskConfirmation.module.css'
import { CadDisclosure, RestoreButton, RestoreSelect } from './cad-restore-review-controls.tsx'
import { restoreReviewCopy, type RestoreReviewCopy } from './cad-restore-review-copy.ts'
import { RestoreReviewForm } from './cad-restore-review-form.tsx'
import { useRestoreDraft, useRestoreDrafts } from './cad-restore-review-hooks.ts'
import type { RestoreDraftSummary } from './cad-restore-review-types.ts'
import './cad-restore-review.css'

const draftDots = {
  awaiting_review: 'warning', reviewed: 'done', generating: 'ongoing',
  completed: 'done', reconciling: 'warning', failed: 'error',
} as const

function DraftLoading({ copy }: { copy: RestoreReviewCopy }) {
  return <div className={fields.head} role="status">
    <StateDot state="ongoing" /><span className={fields.label}>{copy.loading}</span>
  </div>
}

function DraftReview({ sessionId, summary, copy, zh, refresh }: {
  sessionId: string
  summary: RestoreDraftSummary
  copy: RestoreReviewCopy
  zh: boolean
  refresh: () => void
}) {
  const { draft, loading, failure, busy, reload, submit } = useRestoreDraft(sessionId, summary.jobId, summary.state)
  const conflict = Boolean(draft && summary.revision > draft.revision) || Boolean(failure && /revision|stale|conflict/u.test(failure))
  let state = draft?.state ?? summary.state
  if (summary.revision > (draft?.revision ?? 0) ||
    summary.revision === draft?.revision && ['completed', 'reconciling', 'failed'].includes(summary.state)) state = summary.state
  const locked = state === 'generating' || state === 'completed' || state === 'reconciling'
  const failureText = conflict ? copy.conflict : copy.operationFailed
  const saveReview = useCallback(async (kind: 'save' | 'generate', payload: Record<string, unknown>) => {
    const accepted = await submit(kind, payload)
    if (accepted) refresh()
    return accepted
  }, [refresh, submit])
  return <div className={detail.section} aria-busy={loading || Boolean(busy)}>
    {loading && <DraftLoading copy={copy} />}
    {failure && <div className="halv-restore-notice" role="alert"><p className={fields.invalid}>{failureText}</p>
      <RestoreButton disabled={Boolean(busy) || loading} onClick={reload}>{conflict ? copy.reload : copy.retry}</RestoreButton>
      <CadDisclosure title={copy.operationFailed}><p className={fields.invalid}>{failure}</p></CadDisclosure>
    </div>}
    {conflict && !failure && <div className="halv-restore-notice" role="alert"><p className={fields.invalid}>{copy.conflict}</p>
      <RestoreButton disabled={Boolean(busy) || loading} onClick={reload}>{copy.reload}</RestoreButton>
    </div>}
    {draft && <>
      <div className={fields.head} role="status">
        <StateDot state={draftDots[state]} />
        <span className={state === 'failed' ? fields.invalid : fields.label}>{copy[state]} · {copy.revision} {draft.revision}</span>
      </div>
      {draft.error && <p className={fields.invalid} role="alert">{draft.error}</p>}
      {draft.calibrationMode === 'model_calibrated' && <p className={fields.hint}>{copy.calibrated}</p>}
      <RestoreReviewForm key={`${draft.jobId}:${draft.revision}`} sessionId={sessionId} draft={{ ...draft, state }} copy={copy} zh={zh} busy={busy}
        disabled={locked || loading || Boolean(busy) || conflict} submit={saveReview} />
    </>}
  </div>
}

function ReviewSession({ sessionId }: { sessionId: string }) {
  const [chinese, setChinese] = useState(() => document.documentElement.lang.startsWith('zh'))
  const [selectedId, setSelectedId] = useState<string>()
  const { drafts, failure, loading, refresh } = useRestoreDrafts(sessionId)
  const copy = restoreReviewCopy(chinese)
  useEffect(() => {
    const observer = new MutationObserver(() => { setChinese(document.documentElement.lang.startsWith('zh')) })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
    return () => { observer.disconnect() }
  }, [])
  const selected = drafts?.find(item => item.jobId === selectedId) ?? drafts?.[0]
  if (!selected && !failure) return null
  return <CadDisclosure title={copy.title} defaultOpen={selected?.state !== 'completed'}>
    <div className="halv-restore-body" aria-busy={loading}>
      <div className="halv-restore-toolbar">
        {drafts && drafts.length > 1 && <RestoreSelect label={copy.draft} value={selected?.jobId ?? null}
          choices={drafts.map(item => ({ value: item.jobId, label: item.name }))} disabled={loading} onChange={setSelectedId} />}
        {!failure && <RestoreButton disabled={loading} onClick={refresh}>{copy.refresh}</RestoreButton>}
      </div>
      {loading && !drafts && <DraftLoading copy={copy} />}
      {failure && <div className="halv-restore-notice" role="alert">
        <p className={fields.invalid}>{failure === 'restore_unavailable' ? copy.unavailable : copy.loadFailed}</p>
        <RestoreButton disabled={loading} onClick={refresh}>{copy.retry}</RestoreButton>
      </div>}
      {selected && <>
        <p className={risk.description}>
          {selected.name} · {selected.entityCount} {copy.entities} · {selected.dimensionCount} {copy.dimensionCount}
        </p>
        <DraftReview key={selected.jobId} sessionId={sessionId} summary={selected} copy={copy} zh={chinese} refresh={refresh} />
      </>}
    </div>
  </CadDisclosure>
}

/**
 * Mount the drawing review for one active conversation.
 * @param props.sessionId - Session owning every listed draft and IPC operation.
 * @returns Session-keyed controls that discard renderer edits when switching conversations.
 */
export function CadRestoreReview({ sessionId }: { sessionId: string }) {
  return <ReviewSession key={sessionId} sessionId={sessionId} />
}
