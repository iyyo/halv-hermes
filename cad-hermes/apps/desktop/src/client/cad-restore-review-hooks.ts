/** Session-scoped IPC ownership for the drawing review panel. */
import { useEffect, useRef, useState } from 'react'
import { useCadWorkbench } from './cad-workbench.tsx'
import {
  readRestoreDraft, readRestoreDrafts, readRestoreGeneration, restoreReviewApi,
  type RestoreDraft, type RestoreDraftSummary,
} from './cad-restore-review-types.ts'

function failureMessage(error: unknown): string { return error instanceof Error ? error.message : String(error) }

/** Load current-session summaries and refresh only on owned drawing notifications. */
export function useRestoreDrafts(sessionId: string) {
  const activate = useCadWorkbench()?.activate
  const [drafts, setDrafts] = useState<RestoreDraftSummary[]>()
  const [failure, setFailure] = useState<string>()
  const [loading, setLoading] = useState(false)
  const [version, setVersion] = useState(0)
  const refresh = () => setVersion(value => value + 1)
  useEffect(() => {
    let active = true
    setLoading(true)
    const api = restoreReviewApi()
    const request = api ? api.cadDrawing({ action: 'restore-drafts', sessionId }) : Promise.reject(new Error('restore_unavailable'))
    void request.then(readRestoreDrafts).then(value => {
      if (!active) return
      if (value.length) activate?.()
      setDrafts(value)
      setFailure(undefined)
    }).catch(error => { if (active) setFailure(failureMessage(error)) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [sessionId, version, activate])
  useEffect(() => restoreReviewApi()?.cadDrawingSubscribe?.(event => {
    if (event.sessionId === sessionId && (event.type === 'restore-updated' || event.type === 'local-completed')) refresh()
  }), [sessionId])
  return { drafts, failure, loading, refresh }
}

/** Keep draft reads and writes attached to one selected task and renderer lifetime. */
export function useRestoreDraft(sessionId: string, jobId: string, observedState?: RestoreDraftSummary['state']) {
  const [draft, setDraft] = useState<RestoreDraft>()
  const [failure, setFailure] = useState<string>()
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<'save' | 'generate'>()
  const [version, setVersion] = useState(0)
  const mounted = useRef(false)
  const operation = useRef(false)
  const priorState = useRef(observedState)
  useEffect(() => {
    const changed = priorState.current !== observedState
    priorState.current = observedState
    if (changed && observedState && ['completed', 'failed', 'reconciling'].includes(observedState)) setVersion(value => value + 1)
  }, [observedState])
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    let active = true
    setLoading(true)
    setFailure(undefined)
    const api = restoreReviewApi()
    const request = api ? api.cadDrawing({ action: 'restore-draft', sessionId, jobId }) : Promise.reject(new Error('restore_unavailable'))
    void request.then(value => readRestoreDraft(value, jobId)).then(value => {
      if (active) setDraft(value)
    }).catch(error => { if (active) setFailure(failureMessage(error)) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [sessionId, jobId, version])
  const reload = () => setVersion(value => value + 1)
  const submit = async (kind: 'save' | 'generate', payload: Record<string, unknown>): Promise<boolean> => {
    if (!draft || operation.current) return false
    const api = restoreReviewApi()
    if (!api) { setFailure('restore_unavailable'); return false }
    operation.current = true
    setBusy(kind)
    setFailure(undefined)
    try {
      const result = await api.cadDrawing({ ...payload, action: kind === 'save' ? 'restore-review' : 'restore-generate',
        sessionId, jobId, revision: draft.revision })
      const next = kind === 'save' ? readRestoreDraft(result, jobId) : { ...draft, ...readRestoreGeneration(result, jobId) }
      if (mounted.current) setDraft(next)
      return true
    } catch (error) {
      if (mounted.current) setFailure(failureMessage(error))
      return false
    } finally {
      operation.current = false
      if (mounted.current) setBusy(undefined)
    }
  }
  return { draft, loading, failure, busy, reload, submit }
}
