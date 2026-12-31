import type { Dispatch, SetStateAction } from 'react'
import { precisionReview, type PrecisionDecision, type PrecisionReview } from '../cad-precision-contract.ts'
import { restoreReviewApi } from './cad-restore-review-types.ts'
import type { ProjectionEdit } from './cad-precision-matches.tsx'
import type { InspectionOperation } from './cad-precision-inspection.tsx'
import type { ProjectionEdit as ConnectionProjectionEdit, SectionBindingEdit, SectionRegionEdit } from './cad-precision-connection-candidates.tsx'
import type { PrecisionEdit } from './cad-precision-row.tsx'

type Drafts = Map<string, Map<string, PrecisionEdit>>
type ConnectionEdit = ProjectionEdit | SectionBindingEdit | SectionRegionEdit | ConnectionProjectionEdit | InspectionOperation
export type ReviewSaving = 'dimensions' | 'projection' | 'section' | 'inspection'
type Removed = { jobId: string; revision: number; names: string }
type BooleanRef = { current: boolean }

function isSectionBindingEdit(change: ConnectionEdit): change is SectionBindingEdit {
  return typeof change === 'object' && 'handle' in change
}

function isSectionRegionEdit(change: ConnectionEdit): change is SectionRegionEdit {
  return typeof change === 'object' && 'regionId' in change
}

function isConnectionProjectionEdit(change: ConnectionEdit): change is ConnectionProjectionEdit {
  return typeof change === 'object' && 'evidenceFingerprint' in change && 'id' in change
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
  review?: PrecisionReview
  loading: boolean
  invalid: boolean
  edits?: Map<string, PrecisionEdit>
  decisions: PrecisionDecision[]
  sessionId: string
  key: string
  jobId?: string
  setReviews: Dispatch<SetStateAction<PrecisionReview[]>>
  setDrafts: Dispatch<SetStateAction<Drafts>>
  setSaving: Dispatch<SetStateAction<ReviewSaving | undefined>>
  setSaveFailure: Dispatch<SetStateAction<string | undefined>>
  setRemoved: Dispatch<SetStateAction<Removed | undefined>>
  writing: BooleanRef
}

export async function savePrecisionReview(args: SaveArgs, change?: ConnectionEdit) {
  const { review, loading, invalid, edits, decisions, sessionId, key, jobId, setReviews, setDrafts,
    setSaving, setSaveFailure, setRemoved, writing } = args
  if (!review || writing.current || loading || !jobId) return false
  if (!change && (invalid || !edits || !decisions.length)) return false
  const { revision } = review
  writing.current = true
  const sectionBinding = change && isSectionBindingEdit(change) ? change : undefined
  const sectionRegion = change && isSectionRegionEdit(change) ? change : undefined
  const connectionProjection = change && isConnectionProjectionEdit(change) ? change : undefined
  const projection = change && typeof change === 'object' && !sectionBinding && !sectionRegion && !connectionProjection ? change : undefined
  setSaving(typeof change === 'function' ? 'inspection' : sectionBinding ? 'section' : projection ? 'projection' : 'dimensions')
  if (!change) setSaveFailure(undefined)
  try {
    let next: PrecisionReview
    if (typeof change === 'function') {
      const result = await change()
      if (!result) return true
      next = result
    } else {
      const request = sectionBinding
        ? { action: 'precision-section-binding-save', sessionId, jobId, revision, ...sectionBinding }
        : sectionRegion
          ? { action: 'precision-section-region-save', sessionId, jobId, revision, ...sectionRegion }
          : connectionProjection
            ? { action: 'precision-projection-save', sessionId, jobId, revision, ...connectionProjection }
            : projection
              ? { action: 'precision-view-save', sessionId, jobId, revision, ...projection }
              : { action: 'precision-save', sessionId, jobId, revision, decisions }
      next = precisionReview.parse(await restoreReviewApi()?.cadDrawing(request))
    }
    const expected = change ? review.decisions : decisions
    if (next.jobId !== jobId || next.revision < revision || !sameDecisions(next.decisions, expected)) {
      throw new Error('invalid_precision_save')
    }
    if (projection) {
      const actual = next.viewDecisions?.filter(item => item.id === projection.id) ?? []
      const cleared = projection.status === 'pending'
      if (cleared ? actual.length !== 0 : actual.length !== 1 || actual[0]?.status !== projection.status) {
        throw new Error('invalid_projection_save')
      }
    }
    if (sectionBinding) {
      const actual = next.sectionBindingDecisions?.find(item => item.handle === sectionBinding.handle)
      const cleared = sectionBinding.status === 'pending'
      if (cleared ? actual !== undefined : actual?.status !== sectionBinding.status ||
          actual.evidenceFingerprint !== sectionBinding.evidenceFingerprint ||
          actual.candidateIndex !== sectionBinding.candidateIndex) throw new Error('invalid_section_binding_save')
    }
    if (sectionRegion) {
      const actual = next.sectionRegionDecisions?.find(item => item.regionId === sectionRegion.regionId)
      const cleared = sectionRegion.status === 'pending'
      if (cleared ? actual !== undefined : actual?.status !== sectionRegion.status ||
          actual.evidenceFingerprint !== sectionRegion.evidenceFingerprint ||
          actual.category !== sectionRegion.category || actual.candidateIndex !== sectionRegion.candidateIndex) {
        throw new Error('invalid_section_region_save')
      }
    }
    if (connectionProjection) {
      const actual = next.projectionDecisions?.find(item => item.id === connectionProjection.id)
      const cleared = connectionProjection.status === 'pending'
      if (cleared ? actual !== undefined : actual?.status !== connectionProjection.status ||
          actual.evidenceFingerprint !== connectionProjection.evidenceFingerprint) throw new Error('invalid_connection_projection_save')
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
