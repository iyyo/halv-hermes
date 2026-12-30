/** Current user's rating for one drawing revision, independent of local file actions. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { Pill } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Pill.tsx'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import modal from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.module.css'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { z } from 'zod'
import { flangeRegionCopy } from './cad-flange-region-copy.ts'
import type { FlangeRegionState } from './cad-flange-region-state.ts'
import type { LocalCadApi } from './cad-local-progress.tsx'

const receipt = z.object({ drawingId: z.string(), rating: z.enum(['PASS', 'ISSUE']).nullable() })
type Rating = z.infer<typeof receipt>['rating']
type Change = { requestId: string; rating: 'PASS' | 'WITHDRAW' }
type Status = {
  rating?: Rating | undefined
  pending?: 'read' | 'change'
  error?: string
  retry?: Change | undefined
}

function resultOf(change: Change) {
  return change.rating === 'WITHDRAW' ? null : change.rating
}

/**
 * @param api Desktop drawing channel.
 * @param sessionId Conversation owning the drawing.
 * @param jobId Revision to read or rate.
 * @returns Revision-scoped state and requests, retained across preview switches.
 */
export function useFlangeRating(api: LocalCadApi, sessionId: string, jobId: string) {
  const [states, setStates] = useState<Record<string, Status>>({})
  const pending = useRef(new Map<string, symbol | 'change'>())
  const status = states[jobId]
  const request = useCallback(async (change?: Change) => {
    if (pending.current.get(jobId) === 'change') return
    const token = change ? 'change' : Symbol()
    pending.current.set(jobId, token)
    setStates(all => ({ ...all, [jobId]: { ...all[jobId], pending: change ? 'change' : 'read' } }))
    const copy = flangeRegionCopy()
    function failed(error: string) {
      setStates((all) => {
        const previous = all[jobId]
        const next = { rating: previous?.rating, error, retry: change ?? previous?.retry }
        return { ...all, [jobId]: next }
      })
    }
    try {
      const action = change ? 'rating-change' : 'rating-read'
      const result = await api.cadDrawing({ action, sessionId, jobId, ...change })
      if (pending.current.get(jobId) !== token) return
      const parsed = receipt.safeParse(result)
      if (parsed.success && parsed.data.drawingId === jobId && (!change || parsed.data.rating === resultOf(change))) {
        const { rating } = parsed.data
        setStates((all) => {
          const retry = all[jobId]?.retry
          const keep = !change && retry && resultOf(retry) !== rating
          return { ...all, [jobId]: { rating, retry: keep ? retry : undefined } }
        })
        return
      }
      const error = result && typeof result === 'object' && 'error' in result && typeof result.error === 'string'
        ? result.error : copy.invalidRating
      failed(error)
    } catch {
      if (pending.current.get(jobId) === token) failed(copy.ratingUnavailable)
    } finally {
      if (pending.current.get(jobId) === token) pending.current.delete(jobId)
    }
  }, [api, sessionId, jobId])

  const attempt = status?.retry
  const change = useCallback((rating: Change['rating']) => {
    const requestId = attempt?.rating === rating ? attempt.requestId : randomUUID()
    void request({ rating, requestId })
  }, [attempt, request])
  function issueSubmitted() {
    // The IPC receipt already verified the atomic ISSUE update, even if the refresh fails.
    setStates(all => ({ ...all, [jobId]: { rating: 'ISSUE' } }))
    void request()
  }
  return { status, request, change, issueSubmitted }
}

type Props = {
  rating: ReturnType<typeof useFlangeRating>
  region: Pick<FlangeRegionState, 'open' | 'draft' | 'issuePending'>
  holeSelected: boolean
}

/**
 * @param props Rating and feedback actions for the visible drawing.
 * @returns Rating controls that fetch only while the workspace is open.
 */
export function FlangeRating({ rating, region, holeSelected }: Props) {
  const { request, status, change } = rating
  const { open } = region
  const retry = status?.retry
  const pass = useCallback(() => { change('PASS') }, [change])
  const reportIssue = useCallback(() => { open(true) }, [open])
  const giveFeedback = useCallback(() => { open(false) }, [open])
  const withdraw = useCallback(() => { change('WITHDRAW') }, [change])
  const retryRating = useCallback(() => { void request(retry) }, [request, retry])
  const refreshRating = useCallback(() => { void request() }, [request])
  const copy = flangeRegionCopy()
  useEffect(refreshRating, [refreshRating])
  const value = status?.rating
  const busy = Boolean(status?.pending || region.issuePending)
  const sending = Boolean(region.draft?.sending)
  return <div className={fields.field} role="group" aria-label={copy.rating} aria-busy={busy}>
    <div className={modal.footer}>
      <div className={fields.labelGroup}>
        <Pill active={value === 'PASS'} aria-pressed={value === 'PASS'} disabled={busy || value === 'PASS'}
          onClick={pass}>{copy.pass}</Pill>
        {holeSelected && <Pill active={value === 'ISSUE'} aria-pressed={value === 'ISSUE'} aria-haspopup="dialog"
          disabled={status?.pending === 'change' || region.issuePending || sending} onClick={reportIssue}>{copy.issue}</Pill>}
      </div>
      {status?.pending === 'change' && <span className={fields.head} role="status">
        <StateDot state="ongoing" />{copy.savingRating}
      </span>}
      {value && <Button size="sm" disabled={busy} onClick={withdraw}>{copy.withdraw}</Button>}
      {holeSelected && <Button size="sm" variant="outline" aria-haspopup="dialog" disabled={sending} onClick={giveFeedback}>
        {copy.feedback}
      </Button>}
    </div>
    {status?.error && !status.pending && <div className={modal.footer}>
      <span className={fields.invalid} role="alert">{status.error}</span>
      {retry && <Button size="sm" disabled={busy} onClick={retryRating}>{copy.retry}</Button>}
      <Button size="sm" disabled={busy} onClick={refreshRating}>{copy.refreshRating}</Button>
    </div>}
  </div>
}
