import { useCallback, useSyncExternalStore } from 'react'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type { StemDatums, StemRecipe } from '../cad-stem-model.ts'
import { drawingFailure } from './cad-drawing-failure.ts'
import type { LocalCadApi } from './cad-local-progress.tsx'
import { segmentValues, type SegmentValues, type previewSegment, type previewSegments } from './cad-stem-edit-values.ts'

type SegmentEdit = SegmentValues & {
  attempt?: { key: string; requestId: string }
  error?: string | undefined
}

type Revision = {
  index: number
  editing: boolean
  datums?: StemDatums | null
  edits: Record<number, SegmentEdit | undefined>
  combined?: boolean
  batchAttempt?: SegmentEdit['attempt']
  batchError?: string | undefined
  sending?: boolean
}

// The conversation keys StemEdit by jobId. A drawing switch unmounts the editor, including while IPC is pending.
const drafts = new Map<string, Revision>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function replace(key: string, expected: Revision | undefined, next: Revision | undefined) {
  if (drafts.get(key) !== expected) return false
  if (next) drafts.set(key, next)
  else drafts.delete(key)
  for (const notify of listeners) notify()
  return true
}

function finish(key: string, revision: Revision) {
  const { [revision.index]: _submitted, ...edits } = revision.edits
  const next = Object.keys(edits)[0]
  replace(key, revision, next === undefined ? undefined : { editing: false, index: Number(next), edits })
}

type Changes = NonNullable<ReturnType<typeof previewSegment | typeof previewSegments>['changes']>

/** Restore edits by drawing and segment. A late receipt can only finish its own submission. */
export function useStemDraft(api: LocalCadApi, sessionId: string, jobId: string, recipe: StemRecipe, busy: boolean) {
  const key = JSON.stringify([sessionId, jobId])
  const revision = useSyncExternalStore(subscribe, () => drafts.get(key))
  const index = revision?.index ?? Math.max(0, recipe.segments.findIndex(item => item.designation))
  const current = recipe.segments[index]
  if (!current) throw new Error('轴段不可用，请重新选择图纸。')
  const values: SegmentEdit = revision?.edits[index] ?? segmentValues(current)
  const pending = busy || Boolean(revision?.sending)
  const open = useCallback(() => {
    if (!pending) replace(key, revision, { ...revision, editing: true, index, edits: revision?.edits ?? {} })
  }, [key, index, pending, revision])
  const select = useCallback((value: string) => {
    if (revision && !pending) replace(key, revision, { ...revision, index: Number(value) })
  }, [key, revision, pending])
  const combine = useCallback((combined: boolean) => {
    if (revision && !pending) replace(key, revision, { ...revision, combined, batchError: undefined })
  }, [key, revision, pending])
  const change = useCallback((patch: Partial<SegmentValues>) => {
    if (!revision || pending) return
    const edit = { ...values, ...patch, error: undefined }
    replace(key, revision, { ...revision, batchError: undefined, edits: { ...revision.edits, [index]: edit } })
  }, [key, index, revision, pending, values])
  const changeDatums = useCallback((datums: StemDatums | null) => {
    if (!revision || pending) return
    const edits = values.error ? { ...revision.edits, [index]: { ...values, error: undefined } } : revision.edits
    replace(key, revision, { ...revision, batchError: undefined, datums, edits })
  }, [key, index, revision, pending, values])
  const cancel = useCallback(() => {
    if (!revision || pending) return
    if (revision.combined) replace(key, revision, undefined)
    else finish(key, revision)
  }, [key, revision, pending])
  const dismiss = useCallback(() => {
    if (!revision || pending) return
    const keep = revision.datums !== undefined || Object.keys(revision.edits).length > 0
    const draft = keep ? { ...revision, editing: false } : undefined
    replace(key, revision, draft)
  }, [key, revision, pending])
  const submit = async (changes: Changes) => {
    if (!revision || pending) return
    const payload = JSON.stringify(changes)
    const batch = 'edits' in changes
    const previous = batch ? revision.batchAttempt : values.attempt
    const attempt = previous?.key === payload ? previous : { key: payload, requestId: randomUUID() }
    const sending = { ...revision, sending: true, batchError: undefined }
    if (!replace(key, revision, sending)) return
    try {
      await api.cadDrawing({ action: 'stem-revise', sessionId, jobId, requestId: attempt.requestId, ...changes })
      if (batch) replace(key, sending, undefined)
      else finish(key, sending)
    } catch (cause) {
      const error = drawingFailure(cause, '新版生成失败，已保留输入。请核对图纸和制图权限后重试。')
      const failed = batch ? { ...revision, batchAttempt: attempt, batchError: error }
        : { ...revision, edits: { ...revision.edits, [index]: { ...values, attempt, error } } }
      replace(key, sending, failed)
    }
  }
  return {
    index, current, values, pending, editing: revision?.editing, sending: revision?.sending,
    edits: revision?.edits ?? {}, combined: revision?.combined ?? false, combine,
    error: revision?.combined ? revision.batchError : values.error,
    datums: revision?.datums === undefined ? recipe.datums : revision.datums,
    open, select, change, changeDatums, cancel, dismiss, submit,
  }
}
