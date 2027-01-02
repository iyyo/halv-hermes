import type { Dispatch, SetStateAction } from 'react'
import { precisionReview, type PrecisionDecision, type PrecisionReview } from '../cad-precision-contract.ts'
import { restoreReviewApi } from './cad-restore-review-types.ts'
import type { ProjectionEdit } from './cad-precision-matches.tsx'
import type { InspectionOperation } from './cad-precision-inspection.tsx'
import type { ProjectionEdit as ConnectionProjectionEdit, SectionBindingEdit, SectionRegionEdit } from './cad-precision-connection-candidates.tsx'
import type { PrecisionEdit } from './cad-precision-row.tsx'

type Drafts = Map<string, Map<string, PrecisionEdit>>
type ReviewEdit = ProjectionEdit | SectionBindingEdit | SectionRegionEdit | ConnectionProjectionEdit
export type ReviewSaving = 'dimensions' | 'projection' | 'section' | 'inspection'
type Removed = { jobId: string; revision: number; names: string }
type BooleanRef = { current: boolean }

function decisionRequest(edit: ReviewEdit) {
  if ('handle' in edit) return { action: 'precision-section-binding-save', ...edit } as const
  if ('regionId' in edit) return { action: 'precision-section-region-save', ...edit } as const
  if ('evidenceFingerprint' in edit) return { action: 'precision-projection-save', ...edit } as const
  return { action: 'precision-view-save', ...edit } as const
}

function matchesReceipt(next: PrecisionReview, request: ReturnType<typeof decisionRequest>) {
  const cleared = request.status === 'pending'
  switch (request.action) {
    case 'precision-section-binding-save': {
      const rows = next.sectionBindingDecisions?.filter(item => item.handle === request.handle) ?? []
      if (cleared) return rows.length === 0
      const [saved] = rows
      return rows.length === 1 && saved?.status === request.status &&
        saved.evidenceFingerprint === request.evidenceFingerprint && saved.candidateIndex === request.candidateIndex
    }
    case 'precision-section-region-save': {
      const rows = next.sectionRegionDecisions?.filter(item => item.regionId === request.regionId) ?? []
      if (cleared) return rows.length === 0
      const [saved] = rows
      return rows.length === 1 && saved?.status === request.status &&
        saved.evidenceFingerprint === request.evidenceFingerprint && saved.candidateIndex === request.candidateIndex &&
        saved.category === request.category
    }
    case 'precision-projection-save': {
      const rows = next.projectionDecisions?.filter(item => item.id === request.id) ?? []
      if (cleared) return rows.length === 0
      const [saved] = rows
      return rows.length === 1 && saved?.status === request.status && saved.evidenceFingerprint === request.evidenceFingerprint
    }
    case 'precision-view-save': {
      const rows = next.viewDecisions?.filter(item => item.id === request.id) ?? []
      if (cleared) return rows.length === 0
      return rows.length === 1 && rows[0]?.status === request.status
    }
  }
}

function sameDecisions(actual: PrecisionDecision[], expected: PrecisionDecision[]) {
  const byId = new Map(actual.map(item => [item.id, item]))
  return actual.length === expected.length && expected.every((item) => {
    const saved = byId.get(item.id)
    return saved?.source === item.source && saved.value === item.value && saved.reason === item.reason
      && saved.pdfView === item.pdfView
  })
}

type SaveArgs = {
  review?: PrecisionReview | undefined
  loading: boolean
  invalid: boolean
  edits?: Map<string, PrecisionEdit> | undefined
  decisions: PrecisionDecision[]
  sessionId: string
  key: string
  jobId?: string | undefined
  setReviews: Dispatch<SetStateAction<PrecisionReview[]>>
  setDrafts: Dispatch<SetStateAction<Drafts>>
  setSaving: Dispatch<SetStateAction<ReviewSaving | undefined>>
  setSaveFailure: Dispatch<SetStateAction<string | undefined>>
  setRemoved: Dispatch<SetStateAction<Removed | undefined>>
  writing: BooleanRef
}

export async function savePrecisionReview(args: SaveArgs, change?: ReviewEdit | InspectionOperation) {
  const { review, loading, invalid, edits, decisions, sessionId, key, jobId, setReviews, setDrafts,
    setSaving, setSaveFailure, setRemoved, writing } = args
  if (!review || writing.current || loading || !jobId || review.jobId !== jobId) return false
  if (!change && (invalid || !edits || !decisions.length)) return false
  const { revision } = review
  writing.current = true
  try {
    let next: PrecisionReview
    if (typeof change === 'function') {
      setSaving('inspection')
      const result = await change()
      if (!result) return true
      next = result
    } else if (change) {
      const request = decisionRequest(change)
      const section = request.action === 'precision-section-binding-save' || request.action === 'precision-section-region-save'
      setSaving(section ? 'section' : 'projection')
      next = precisionReview.parse(await restoreReviewApi()?.cadDrawing({ sessionId, jobId, revision, ...request }))
      if (!matchesReceipt(next, request)) return false
    } else {
      setSaving('dimensions')
      setSaveFailure(undefined)
      next = precisionReview.parse(await restoreReviewApi()?.cadDrawing({
        action: 'precision-save', sessionId, jobId, revision, decisions,
      }))
    }
    const expected = change ? review.decisions : decisions
    if (next.jobId !== jobId || next.revision < revision || !sameDecisions(next.decisions, expected)) {
      throw new Error('invalid_precision_save')
    }
    setReviews(items => items.map(item => item.jobId === jobId && item.revision <= next.revision ? next : item))
    if (typeof change !== 'function' && review.inspectionItems?.length) {
      const retained = new Set(next.inspectionItems?.map(item => item.id))
      const names = review.inspectionItems.filter(item => !retained.has(item.id)).map(item => item.name).join('、')
      if (names) setRemoved({ jobId: next.jobId, revision: next.revision, names })
    }
    if (change) return true
    setDrafts((previous) => {
      if (previous.get(key) !== edits) return previous
      const remaining = new Map(previous)
      remaining.delete(key)
      return remaining
    })
    return true
  } catch {
    if (!change) setSaveFailure(jobId)
    return false
  } finally {
    writing.current = false
    setSaving(undefined)
  }
}
