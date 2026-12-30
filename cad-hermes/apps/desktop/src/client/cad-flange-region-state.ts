/** Workspace-local feedback drafts and the transient view of one drawing instance. */
import { useCallback, useMemo, useState } from 'react'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type { FeedbackRegion } from '../cad-feedback-contract.ts'
import { clearFlangeDraft, readFlangeDraft, saveFlangeDraft, type FlangeDraft as Draft } from './cad-flange-drafts.ts'

type Target = { jobId: string; featureId: string; version: number; hole: number; label?: string }
type StorageError = 'read' | 'save' | 'clear'

type View =
  | { kind: 'form'; target: Target }
  | { kind: 'history'; target: Pick<Target, 'jobId' | 'featureId'>; region: FeedbackRegion | undefined }
  | { kind: 'select'; target: Target; returnToForm: boolean; boxes: FeedbackRegion[] }

function emptyDraft(issue = false): Draft {
  return { description: '', category: '孔位', expected: '', issue, requestId: randomUUID() }
}

/**
 * Keep historical marks read-only and commit a new box only on confirmation.
 * @param target Currently displayed revision and stable hole instance.
 * @param sessionId Owning conversation.
 * @param ownerId Local desktop activation namespace supplied by Main.
 * @returns Actions scoped to this target, including the save used by late receipts.
 */
export function useFlangeRegion(target: Target, sessionId = '', ownerId?: string) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [storageErrors, setStorageErrors] = useState<Record<string, StorageError | undefined>>({})
  const [view, setView] = useState<View>()
  const { jobId, featureId } = target
  const scope = useMemo(() => ({ sessionId, ownerId, jobId, featureId }), [sessionId, ownerId, jobId, featureId])
  const context = JSON.stringify([sessionId, ownerId])
  const [viewContext, setViewContext] = useState(context)
  const revision = context + '/' + jobId + '/'
  const key = revision + featureId
  const saved = useMemo(() => {
    let failed = false
    const draft = readFlangeDraft(scope, () => { failed = true })
    return { draft, failed }
  }, [scope])
  const draft = drafts[key] ?? saved.draft
  const storageError = key in storageErrors ? storageErrors[key] : saved.failed ? 'read' : undefined
  const reportStorage = (success: boolean, action: StorageError) => {
    setStorageErrors(previous => ({ ...previous, [key]: success ? undefined : action }))
  }
  const save = (next: Draft) => {
    if (next.ticket) reportStorage(!ownerId || clearFlangeDraft(scope, next.requestId), 'clear')
    else if (next.sending || next.error) {
      reportStorage(saveFlangeDraft(scope, { ...next, sending: false }, 'pending'), 'save')
    }
    setDrafts(previous => ({ ...previous, [key]: next }))
  }
  const persist = () => {
    if (!draft || draft.sending || draft.ticket) return
    if (draft.description.trim() || draft.expected.trim() || draft.region || draft.attachment) {
      reportStorage(saveFlangeDraft(scope, draft, 'manual'), 'save')
    } else if (ownerId && storageError !== 'read') reportStorage(clearFlangeDraft(scope), 'clear')
  }
  const discard = () => {
    if (draft?.sending) return
    const cleared = !ownerId || clearFlangeDraft(scope)
    reportStorage(cleared, 'clear')
    if (!cleared) return
    reset()
    dismiss()
  }
  const reset = () => { save(emptyDraft()) }
  const edit = useCallback((changes: Partial<Pick<Draft, 'category' | 'description' | 'expected' | 'region' | 'issue' | 'attachment'>>) => {
    const requestId = randomUUID()
    // A file can finish decoding after the user has edited the description.
    setDrafts((previous) => {
      const current = previous[key] ?? saved.draft
      if (!current || current.ticket || current.sending) return previous
      return { ...previous, [key]: { ...current, ...changes, error: undefined, requestId } }
    })
  }, [key, saved.draft])

  // A completed revision can replace the preview even while a dialog is open.
  if (viewContext !== context) {
    setViewContext(context)
    setView(undefined)
  } else if (view && (view.target.jobId !== target.jobId || view.target.featureId !== target.featureId)) {
    setView(undefined)
  }
  const selection = view?.kind === 'select' ? view : undefined
  const locked = view?.kind === 'form' ? view.target : undefined
  const box = selection?.boxes.at(-1)
  let marker = draft?.region
  if (view?.kind === 'history') marker = view.region
  if (selection) marker = box

  // An explicit entry chooses the rating intent. Resume keeps the original retry payload.
  function open(issue?: boolean) {
    if (draft?.sending) return
    if (!draft || (draft.ticket && issue !== undefined)) save(emptyDraft(issue))
    else if (issue !== undefined && draft.issue !== issue) edit({ issue })
    setView({ kind: 'form', target })
  }
  function select() {
    if (draft?.ticket || draft?.sending) return
    setView({ kind: 'select', target: locked ?? target, returnToForm: Boolean(locked), boxes: [] })
  }
  function confirm() {
    if (!selection || !box) return
    if (draft) edit({ region: box, issue: selection.returnToForm && draft.issue })
    else save({ ...emptyDraft(), region: box })
    setView({ kind: 'form', target: selection.target })
  }
  function dismiss() {
    setView(undefined)
  }
  function cancel() {
    if (selection?.returnToForm) setView({ kind: 'form', target: selection.target })
    else dismiss()
  }
  function locate(featureId: string, region?: FeedbackRegion, jobId = target.jobId) {
    setView({ kind: 'history', target: { jobId, featureId }, region })
  }
  function draw(region: FeedbackRegion) {
    if (selection) setView({ ...selection, boxes: [...selection.boxes, region] })
  }
  function undo() {
    if (selection) setView({ ...selection, boxes: selection.boxes.slice(0, -1) })
  }

  const issuePending = Object.entries(drafts).some(([id, item]) =>
    item.issue && item.sending && id.startsWith(revision))
  return { target, locked, draft, storageError, marker, selection, issuePending, open, dismiss, cancel, select, confirm,
    draw, undo, locate, edit, reset, save, persist, discard }
}

/** Shared controller for the preview, toolbar and original feedback dialog. */
export type FlangeRegionState = ReturnType<typeof useFlangeRegion>
