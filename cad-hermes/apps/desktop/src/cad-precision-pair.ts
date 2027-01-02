/** Compare a DWG with the selected page only. Equal dimensions cannot establish identity. */
import type { PrecisionDecision, PrecisionReview, PrecisionRow } from './cad-precision-contract.ts'

type Titles = PrecisionReview['titleEvidence']
type Field = 'number' | 'revision'
type Label = { field: Field; value: string }

function values(source: Label[], field: Field) {
  return [...new Set(source.filter(item => item.field === field).map(item => item.value))]
}

function compare(dwg: Label[], pdf: Label[], field: Field) {
  const left = values(dwg, field)
  const right = values(pdf, field)
  if (left.length > 1 || right.length > 1) return 'ambiguous'
  if (!left.length || !right.length) return 'missing'
  return left[0] === right[0] ? 'match' : 'mismatch'
}

/** @returns Comparison for the selected page. Preserve leading zeros and case. */
export function comparePage(titles: Titles, page: number) {
  const dwg = titles?.dwg ?? []
  if (titles?.incomplete || dwg.length >= 64 || (titles?.pdf.length ?? 0) >= 64) return 'incomplete'
  const pdf = titles?.pdf.filter(item => item.page === page) ?? []
  const fields = [compare(dwg, pdf, 'number'), compare(dwg, pdf, 'revision')]
  if (fields.includes('mismatch')) return 'mismatch'
  if (fields.includes('ambiguous')) return 'ambiguous'
  return fields.includes('missing') ? 'missing' : 'match'
}

/** @returns True for known conflicts or multiple plausible title blocks. */
export function blockedPage(titles: Titles, page: number) {
  const status = comparePage(titles, page)
  return status === 'ambiguous' || status === 'mismatch' || status === 'incomplete'
}

/** Prefer the connection-end anchor when the table and connection use different PDF pages. */
export function connectionPdfPage(review: Pick<PrecisionReview, 'connectionGeometry' | 'tableEvidence'>) {
  return review.connectionGeometry?.pageAnchor?.page ?? review.tableEvidence?.page ?? 1
}

/** A connection recognition draft requires an identifiable same-revision PDF page. */
export function connectionPdfMatches(review: PrecisionReview) {
  if (review.tableAmbiguous) return false
  const page = connectionPdfPage(review)
  // Legacy unanchored reviews only carry decisions on DWG handles. The table page
  // is a fallback preview, not a source coordinate system for PDF section paths.
  const section = review.connectionGeometry?.pdfSectionEvidence
  if (section && section.page !== page && (review.connectionGeometry?.pageAnchor || section.viewPartitions?.length)) return false
  if (!review.titleEvidence?.pdfPageText?.[page - 1]) return false
  return comparePage(review.titleEvidence, page) === 'match'
}

/** Compute presentation flags without changing the immutable evidence used to identify stored jobs. */
export function reviewRow(row: PrecisionRow, titles: Titles): PrecisionRow {
  const options = row.options.map(option => option.outline || (option.page && blockedPage(titles, option.page))
    ? { ...option, pdfBlocked: true } : option)
  const candidates = options.filter(option => option.page)
  return { ...row, options, pdfBlocked: candidates.length > 0 && candidates.every(option => option.pdfBlocked) }
}

/** Keep historical PDF choices visible, but require matching titles and a view before reuse. */
export function confirmedDecisions(review: PrecisionReview): PrecisionDecision[] {
  const rows = new Map(review.rows.map(row => [row.id, row]))
  return review.decisions.filter((decision) => {
    const option = rows.get(decision.id)?.options.find(item => item.id === decision.source)
    if (decision.source === 'manual') return true
    if (!option || option.outline || option.value !== decision.value) return false
    if (!option.page) return true
    return !!decision.pdfView && comparePage(review.titleEvidence, option.page) === 'match'
  })
}
