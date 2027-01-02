import { isDeepStrictEqual } from 'node:util'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { projectionCandidateId, sourcePathOf } from './cad-precision-contract.ts'
import type { PrecisionRequest } from './cad-precision-store.ts'
import { inspectionNumbers, projectionIds, retainItems, retainPlacements, sheetData, updateItem } from './cad-precision-inspection.ts'
import { verifyInputs } from './cad-precision-output.ts'
import { canAcceptSectionCandidate, originalPdf, type RecordData, verify, verifyProjectionDecisions, verifySectionBindings,
  verifySectionRegions, write } from './cad-precision-record.ts'

type SaveAction = Extract<PrecisionRequest, {
  action: 'precision-save' | 'precision-viewport-save' | 'precision-position-save' | 'precision-item-save' |
    'precision-view-save' | 'precision-section-binding-save' | 'precision-section-region-save' | 'precision-projection-save'
}>

type SaveContext = {
  action: SaveAction
  path: string
  scope: string
  load: () => Promise<RecordData>
  currentScope: (session: string) => string
}

export async function savePrecisionReview({ action, path, scope, load, currentScope }: SaveContext) {
  return withFileLock(path, async () => {
    const data = await load()
    const review = data.review
    if (action.action === 'precision-save') {
      verify(review, action.decisions, true)
      if (isDeepStrictEqual(action.decisions, review.decisions)) return review
    }
    if (action.revision !== review.revision) throw new Error('尺寸依据已有更新，请重新载入。')
    const next = { ...review, revision: review.revision + 1 }
    const hasPdfSource = data.pdf !== undefined || data.pdfPath !== undefined
    if (action.action === 'precision-viewport-save') {
      if (!review.inspectionItems?.some(item => item.id === action.id)) throw new Error('找不到该检验特性。')
      const key = sourcePathOf(action.id)
      const selections = review.inspectionViewports ?? {}
      await verifyInputs(data)
      if ((selections[key] ?? null) === action.viewport) return review
      next.inspectionViewports = action.viewport === null
        ? Object.fromEntries(Object.entries(selections).filter(([source]) => source !== key))
        : { ...selections, [key]: action.viewport }
    } else if (action.action === 'precision-position-save') {
      if (!review.inspectionItems?.some(item => item.id === action.id)) throw new Error('找不到该检验特性。')
      const positions = review.inspectionPositions ?? {}
      if (isDeepStrictEqual(positions[action.id], action.position ?? undefined)) return review
      next.inspectionPositions = action.position
        ? { ...positions, [action.id]: action.position }
        : Object.fromEntries(Object.entries(positions).filter(([id]) => id !== action.id))
      sheetData(next)
      await verifyInputs(data)
    } else if (action.action === 'precision-item-save') {
      next.inspectionItems = updateItem(review, action.id, action.item, action.additionalIds)
      next.inspectionNumbers = inspectionNumbers(review, next.inspectionItems)
      if (action.item) await verifyInputs(data)
      if (isDeepStrictEqual(next.inspectionItems, review.inspectionItems)) return review
    } else if (action.action === 'precision-view-save') {
      const { id, status } = action
      if (!projectionIds(review.viewMatches).has(id)) throw new Error('未知的投影，请重新核对。')
      const decisions = review.viewDecisions ?? []
      if ((decisions.find(item => item.id === id)?.status ?? 'pending') === status) return review
      next.viewDecisions = decisions.filter(item => item.id !== id)
      if (status !== 'pending') next.viewDecisions.push({ id, status })
    } else if (action.action === 'precision-section-binding-save') {
      const binding = review.connectionGeometry?.pdfSectionEvidence?.bindings.find(item => item.handle === action.handle)
      if (!binding || binding.evidenceFingerprint !== action.evidenceFingerprint) {
        throw new Error('剖视绑定依据已变化，请刷新后重试。')
      }
      if (action.candidateIndex !== undefined && !binding.candidateIndices.includes(action.candidateIndex)) {
        throw new Error('剖视候选编号已变化，请刷新后重试。')
      }
      if (action.status === 'accepted' && !canAcceptSectionCandidate(binding, action.candidateIndex)) {
        throw new Error('歧义或未匹配的剖视候选不能直接确认。')
      }
      if (action.status === 'accepted' && hasPdfSource) await originalPdf(data)
      const current = review.sectionBindingDecisions?.find(item => item.handle === action.handle)
      const unchanged = action.status === 'pending'
        ? current === undefined
        : current?.status === action.status && current.evidenceFingerprint === action.evidenceFingerprint
      if (unchanged && current?.candidateIndex === action.candidateIndex) return review
      const decisions = (review.sectionBindingDecisions ?? []).filter(item => item.handle !== action.handle)
      if (action.status !== 'pending') decisions.push({ handle: action.handle,
        evidenceFingerprint: action.evidenceFingerprint, status: action.status,
        ...(action.candidateIndex === undefined ? {} : { candidateIndex: action.candidateIndex }) })
      next.sectionBindingDecisions = decisions.length ? decisions : undefined
    } else if (action.action === 'precision-section-region-save') {
      const binding = review.connectionGeometry?.pdfSectionEvidence?.regionBindings?.find(item => item.regionId === action.regionId)
      if (!binding || binding.evidenceFingerprint !== action.evidenceFingerprint) {
        throw new Error('剖面区域依据已变化，请刷新后重试。')
      }
      if (action.candidateIndex !== undefined && !binding.candidateIndices.includes(action.candidateIndex)) {
        throw new Error('剖面区域候选编号已变化，请刷新后重试。')
      }
      if (action.status === 'accepted' && !canAcceptSectionCandidate(binding, action.candidateIndex)) {
        throw new Error('歧义或未匹配的剖面区域不能直接确认。')
      }
      if (action.status === 'accepted' && hasPdfSource) await originalPdf(data)
      const current = review.sectionRegionDecisions?.find(item => item.regionId === action.regionId)
      const unchanged = action.status === 'pending'
        ? current === undefined
        : current?.status === action.status && current.evidenceFingerprint === action.evidenceFingerprint &&
          current.category === action.category && current.candidateIndex === action.candidateIndex
      if (unchanged) return review
      const decisions = (review.sectionRegionDecisions ?? []).filter(item => item.regionId !== action.regionId)
      if (action.status !== 'pending') decisions.push({ regionId: action.regionId,
        evidenceFingerprint: action.evidenceFingerprint, status: action.status,
        ...(action.category ? { category: action.category } : {}),
        ...(action.candidateIndex === undefined ? {} : { candidateIndex: action.candidateIndex }) })
      next.sectionRegionDecisions = decisions.length ? decisions : undefined
    } else if (action.action === 'precision-projection-save') {
      const candidate = review.connectionGeometry?.projectionCandidates.find(item =>
        projectionCandidateId(item) === action.id)
      if (!candidate || candidate.evidenceFingerprint !== action.evidenceFingerprint) {
        throw new Error('投影依据已变化，请刷新后重试。')
      }
      const current = review.projectionDecisions?.find(item => item.id === action.id)
      const unchanged = action.status === 'pending'
        ? current === undefined
        : current?.status === action.status && current.evidenceFingerprint === action.evidenceFingerprint
      if (unchanged) return review
      const decisions = (review.projectionDecisions ?? []).filter(item => item.id !== action.id)
      if (action.status !== 'pending') decisions.push({ id: action.id,
        evidenceFingerprint: action.evidenceFingerprint, status: action.status })
      next.projectionDecisions = decisions.length ? decisions : undefined
    } else {
      const previous = new Map(review.decisions.map(item => [item.id, item]))
      if (action.decisions.some(item => item.source.startsWith('pdf-') && !isDeepStrictEqual(previous.get(item.id), item))) {
        await originalPdf(data)
      }
      next.decisions = action.decisions
    }
    if (action.action === 'precision-view-save' || action.action === 'precision-save') retainItems(review, next)
    retainPlacements(next, action.action === 'precision-viewport-save' ? sourcePathOf(action.id) : undefined)
    verifyProjectionDecisions(next, next.projectionDecisions ?? [])
    verifySectionBindings(next, next.sectionBindingDecisions ?? [])
    verifySectionRegions(next, next.sectionRegionDecisions ?? [])
    if (currentScope(action.sessionId) !== scope) throw new Error('账号已变化，请重新打开会话。')
    await write(path, { ...data, review: next })
    return next
  })
}
