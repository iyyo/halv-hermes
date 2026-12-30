/** Limits and signed fits from one caller-selected table snapshot, in integer micrometres. */

/** Original table coordinates and review evidence. Unknown entries stay null on samples. */
export interface ToleranceReference {
  standard: string | null
  edition: string | null
  tableNumber: string | null
  sourcePage: string | null
  reviewer: string | null
  sizeUnit: 'mm' | 'μm'
  deviationUnit: 'mm' | 'μm'
}

/** All numeric fields are normalized to μm, including the open lower and closed upper bounds. */
export interface ToleranceBand {
  fromExclusive: number
  through: number
  designation: string
  lowerDeviation: number | null
  upperDeviation: number | null
  source: string
  status: 'sample' | 'approved'
  reference?: ToleranceReference
}

type Side = 'hole' | 'shaft'
type Pending = { state: 'review'; reason: 'missing' | 'conflict' | 'incomplete' | 'side' }
type Limits = {
  state: 'sample' | 'approved'
  lower: number
  upper: number
  width: number
  source: string
}

function hasText(value: unknown) {
  return typeof value === 'string' && value.trim().length > 0
}

function sourceUnit(unit: unknown) {
  return unit === 'mm' || unit === 'μm'
}

function hasEvidence({ source, status, reference }: { source: unknown; status: unknown; reference?: ToleranceReference }) {
  if (!hasText(source)) return false
  // Historical samples can carry only a source caption. Referenced rows already store normalized μm.
  if (reference == null) return status === 'sample'
  if (!sourceUnit(reference.sizeUnit) || !sourceUnit(reference.deviationUnit)) return false
  if (status === 'sample') return true
  return status === 'approved' && hasText(reference.standard) && hasText(reference.edition) &&
    hasText(reference.tableNumber) && hasText(reference.sourcePage) && hasText(reference.reviewer)
}

function resolveLimits(nominal: number, matches: readonly ToleranceBand[]): Pending | Limits {
  const band = matches[0]
  if (!band) return { state: 'review', reason: 'missing' }
  if (matches.length > 1) return { state: 'review', reason: 'conflict' }
  const { lowerDeviation, upperDeviation, source } = band
  if (lowerDeviation === null || upperDeviation === null || !hasEvidence(band) ||
      !Number.isSafeInteger(lowerDeviation) || !Number.isSafeInteger(upperDeviation) ||
      !Number.isSafeInteger(band.fromExclusive) || band.fromExclusive < 0 || !Number.isSafeInteger(band.through) ||
      !Number.isSafeInteger(nominal + lowerDeviation) || !Number.isSafeInteger(nominal + upperDeviation) ||
      nominal + lowerDeviation <= 0 || upperDeviation < lowerDeviation) return { state: 'review', reason: 'incomplete' }
  return {
    state: band.status, source, lower: nominal + lowerDeviation, upper: nominal + upperDeviation,
    width: upperDeviation - lowerDeviation,
  }
}

function gradeSide(grade: string): Side | undefined {
  if (/^[A-Z]+[0-9]+$/u.test(grade)) return 'hole'
  if (/^[a-z]+[0-9]+$/u.test(grade)) return 'shaft'
}

function matchingBands(nominal: number, grade: string, table: readonly ToleranceBand[]) {
  if (!Number.isSafeInteger(nominal) || nominal <= 0) throw new Error('基本尺寸必须为正整数微米。')
  if (!grade) return []
  return table.filter(row => typeof row.designation === 'string' && row.designation.trim() === grade &&
    row.fromExclusive < nominal && nominal <= row.through)
}

/**
 * Look up a single column with its original case.
 * @param nominal Positive basic size in μm.
 * @param designation Hole or shaft designation.
 * @param table Selected table snapshot.
 * @returns Size limits in μm or the reason for review.
 */
export function toleranceLimits(nominal: number, designation: string, table: readonly ToleranceBand[]): Pending | Limits {
  const grade = designation.trim()
  const matches = matchingBands(nominal, grade, table)
  if (matches.length && !gradeSide(grade)) return { state: 'review', reason: 'side' }
  return resolveLimits(nominal, matches)
}

/**
 * Retain the matching rows, including conflicting sources, for later inspection.
 * @param nominal Positive basic size in μm.
 * @param side Expected column family.
 * @param designation Case-sensitive grade.
 * @param table Normalized table snapshot.
 * @returns Side-specific limits and deviations in μm with the original source units.
 */
export function lookupTolerance(nominal: number, side: Side, designation: string, table: readonly ToleranceBand[]) {
  const grade = designation.trim()
  const matches = matchingBands(nominal, grade, table)
  const data = { nominal, side, designation: grade, unit: 'μm' as const }
  if (grade && gradeSide(grade) !== side) {
    return { ...data, state: 'review' as const, reason: 'side' as const, rules: [] }
  }
  const rules = matches.map(row => ({
    ...row, reference: row.reference ? { ...row.reference } : null,
    lowerInclusive: false, upperInclusive: true,
  }))
  const limits = resolveLimits(nominal, matches)
  if (limits.state === 'review') return { ...data, ...limits, rules }
  const lower = limits.lower - nominal
  const upper = limits.upper - nominal
  const deviations = side === 'hole' ? { EI: lower, ES: upper } : { ei: lower, es: upper }
  return { ...data, ...limits, rules, deviations }
}

function fitKind(minClearance: number, maxClearance: number) {
  if (minClearance >= 0) return 'clearance'
  if (maxClearance <= 0) return 'interference'
  return 'transition'
}

/**
 * Pair the two columns at the same basic size. Negative clearance denotes interference.
 * @param nominal Positive common basic size in μm.
 * @param holeDesignation Uppercase hole grade.
 * @param shaftDesignation Lowercase shaft grade.
 * @param table Selected hole and shaft rows.
 * @returns Signed minimum and maximum clearance in μm only when both columns resolve.
 */
export function fitLimits(nominal: number, holeDesignation: string, shaftDesignation: string, table: readonly ToleranceBand[]) {
  const hole = lookupTolerance(nominal, 'hole', holeDesignation, table)
  const shaft = lookupTolerance(nominal, 'shaft', shaftDesignation, table)
  const pair = { nominal, unit: 'μm' as const, hole, shaft }
  if (hole.state === 'review') return { ...pair, state: 'review' as const, reason: hole.reason }
  if (shaft.state === 'review') return { ...pair, state: 'review' as const, reason: shaft.reason }
  const holeRef = hole.rules[0]?.reference
  const shaftRef = shaft.rules[0]?.reference
  if (holeRef?.standard && shaftRef?.standard && (holeRef.standard !== shaftRef.standard ||
      holeRef.edition !== shaftRef.edition)) {
    return { ...pair, state: 'review' as const, reason: 'conflict' as const }
  }
  const minClearance = hole.lower - shaft.upper
  const maxClearance = hole.upper - shaft.lower
  const state = hole.state === 'approved' && shaft.state === 'approved' ? 'approved' : 'sample'
  return { ...pair, state, minClearance, maxClearance, kind: fitKind(minClearance, maxClearance) } as const
}
