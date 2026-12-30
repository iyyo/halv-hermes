import { expect, it } from 'vitest'
import { fitLimits, lookupTolerance, toleranceLimits, type ToleranceBand, type ToleranceReference } from '../src/cad-tolerance.ts'

// S01, V0.5 §4.3. Only the photographed 30–50 mm column has example values.
const sample: ToleranceBand = {
  fromExclusive: 30_000, through: 50_000, designation: 'k6',
  lowerDeviation: 2, upperDeviation: 18, status: 'sample',
  source: '用户手册照片 · 轴 k6 · (30, 50] mm 列，版次待审核',
}
const blank = { ...sample, lowerDeviation: null, upperDeviation: null }
const table = [
  { ...blank, fromExclusive: 29_999, through: 30_000 },
  sample,
  { ...blank, fromExclusive: 50_000, through: 50_001 },
]

it('S01 calculates Ø40 k6 with exact micrometres and preserves the unapproved source', () => {
  const limits = toleranceLimits(40_000, 'k6', table)
  expect(limits).toEqual({ state: 'sample', lower: 40_002, upper: 40_018, width: 16, source: sample.source })
  if (limits.state === 'sample') expect([limits.lower / 1000, limits.upper / 1000]).toEqual([40.002, 40.018])
})

it('S01 selects the band open on the left and closed on the right without filling empty cells', () => {
  expect(toleranceLimits(30_000, 'k6', table)).toEqual({ state: 'review', reason: 'incomplete' })
  expect(toleranceLimits(30_001, 'k6', table)).toMatchObject({ state: 'sample', lower: 30_003 })
  expect(toleranceLimits(50_000, 'k6', table)).toMatchObject({ state: 'sample', upper: 50_018 })
  expect(toleranceLimits(50_001, 'k6', table)).toEqual({ state: 'review', reason: 'incomplete' })
})

it('S01 keeps missing grades, mismatched case, blank rows and conflicting sources pending', () => {
  for (const grade of ['K6', 'k99', '']) {
    expect(toleranceLimits(40_000, grade, table)).toEqual({ state: 'review', reason: 'missing' })
  }
  expect(toleranceLimits(40_000, 'k6', [blank])).toEqual({ state: 'review', reason: 'incomplete' })
  expect(toleranceLimits(40_000, 'k6', [...table, sample])).toEqual({ state: 'review', reason: 'conflict' })
})

// Synthetic B101 pairs exercise the formula only. No production hole column is available.
const reference: ToleranceReference = {
  standard: 'fixture', edition: 'test-v1', tableNumber: 'hole-fixture', sourcePage: 'test-page',
  reviewer: null, sizeUnit: 'mm', deviationUnit: 'μm',
}
const hole: ToleranceBand = {
  ...sample, designation: 'K6', source: '合成孔测试列', lowerDeviation: 0, upperDeviation: 8, reference,
}
const reviewed = { ...reference, reviewer: 'test-only' }
const bore = { ...hole, reference: reviewed, status: 'approved' as const }
const shaft = { ...sample, source: '合成轴测试列', reference: { ...reviewed, tableNumber: 'shaft-fixture' },
  status: 'approved' as const }

it('B101 records each column, its units, boundaries and source independently', () => {
  const input = { ...hole, reference: { ...reference } }
  const fit = fitLimits(40_000, ' K6 ', 'k6', [input, sample])
  input.reference.edition = 'test-v2'
  input.lowerDeviation = -9
  expect(fit).toMatchObject({
    state: 'sample', nominal: 40_000, unit: 'μm', minClearance: -18, maxClearance: 6, kind: 'transition',
    hole: {
      side: 'hole', designation: 'K6', lower: 40_000, upper: 40_008, width: 8, deviations: { EI: 0, ES: 8 },
      rules: [{ ...hole, lowerInclusive: false, upperInclusive: true }],
    },
    shaft: {
      side: 'shaft', designation: 'k6', lower: 40_002, upper: 40_018, width: 16,
      deviations: { ei: 2, es: 18 }, rules: [{ reference: null, source: sample.source }],
    },
  })
})

it.each([
  [20, 30, 2, 28, 'clearance'],
  [18, 30, 0, 28, 'clearance'],
  [-12, -3, -30, -5, 'interference'],
  [-12, 2, -30, 0, 'interference'],
  [-12, 12, -30, 10, 'transition'],
] as const)('B101 keeps the signed fit for hole deviations %i to %i μm', (lowerDeviation, upperDeviation, min, max, kind) => {
  const pair = [{ ...hole, lowerDeviation, upperDeviation }, sample]
  expect(fitLimits(40_000, 'K6', 'k6', pair)).toMatchObject({
    state: 'sample', minClearance: min, maxClearance: max, kind,
  })
})

it('B101 retains the known side and withholds fit limits for missing, conflicting or inverted columns', () => {
  for (const rows of [[hole], [sample], [hole, blank], [hole, hole, sample], [hole, sample, sample]]) {
    const fit = fitLimits(40_000, 'K6', 'k6', rows)
    expect(fit.state).toBe('review')
    expect(fit).not.toHaveProperty('minClearance')
    expect(fit).not.toHaveProperty('maxClearance')
    expect(fit).not.toHaveProperty('kind')
  }
  expect(fitLimits(40_000, 'K6', 'k6', [sample])).toMatchObject({
    hole: { state: 'review', reason: 'missing' }, shaft: { lower: 40_002 },
  })
  expect(fitLimits(40_000, 'k6', 'K6', [sample, hole])).toMatchObject({
    hole: { state: 'review', reason: 'side' }, shaft: { state: 'review', reason: 'side' },
  })
  expect(lookupTolerance(40_000, 'hole', 'K6', [hole, { ...hole, source: '另一测试列' }])).toMatchObject({
    state: 'review', reason: 'conflict', rules: [{ source: hole.source }, { source: '另一测试列' }],
  })
})

it('B101 blocks untraceable approval and cross-edition fits', () => {
  for (const field of ['standard', 'edition', 'tableNumber', 'sourcePage', 'reviewer']) {
    const row = { ...bore, reference: { ...reviewed, [field]: ' ' } }
    expect(lookupTolerance(40_000, 'hole', 'K6', [row])).toMatchObject({ state: 'review', reason: 'incomplete' })
  }
  expect(toleranceLimits(40_000, 'k6', [{ ...sample, status: 'approved' }])).toEqual({
    state: 'review', reason: 'incomplete',
  })
  expect(fitLimits(40_000, 'K6', 'k6', [bore, sample]).state).toBe('sample')
  expect(fitLimits(40_000, 'K6', 'k6', [bore, shaft]).state).toBe('approved')
  const otherEdition = { ...shaft, reference: { ...shaft.reference, edition: 'test-v2' } }
  expect(fitLimits(40_000, 'K6', 'k6', [bore, otherEdition])).toMatchObject({ state: 'review', reason: 'conflict' })
})

it('B101 selects each fit column at its own open and closed boundaries', () => {
  const rows = [{ ...hole, through: 40_000 }, { ...hole, fromExclusive: 40_000, upperDeviation: null }, sample]
  expect(fitLimits(30_000, 'K6', 'k6', rows)).toMatchObject({
    state: 'review', hole: { reason: 'missing' }, shaft: { reason: 'missing' },
  })
  for (const nominal of [30_001, 40_000]) {
    expect(fitLimits(nominal, 'K6', 'k6', rows)).toMatchObject({
      state: 'sample', hole: { lower: nominal, upper: nominal + 8 }, shaft: { lower: nominal + 2, upper: nominal + 18 },
    })
  }
  for (const nominal of [40_001, 50_000]) {
    const fit = fitLimits(nominal, 'K6', 'k6', rows)
    expect(fit).toMatchObject({
      state: 'review', hole: { reason: 'incomplete', rules: [{ fromExclusive: 40_000 }] },
      shaft: { state: 'sample', upper: nominal + 18 },
    })
    expect(fit).not.toHaveProperty('minClearance')
  }
  expect(fitLimits(50_001, 'K6', 'k6', rows)).toMatchObject({
    state: 'review', hole: { reason: 'missing' }, shaft: { reason: 'missing' },
  })
})

it('B101 preserves distinct source units without rescaling normalized values or promoting samples', () => {
  const column: ToleranceBand = { ...bore, reference: { ...reviewed, sizeUnit: 'μm', deviationUnit: 'mm' } }
  expect(fitLimits(40_000, 'K6', 'k6', [column, shaft])).toMatchObject({
    state: 'approved', unit: 'μm', minClearance: -18, maxClearance: 6,
    hole: { rules: [{ reference: column.reference }] }, shaft: { rules: [{ reference: shaft.reference }] },
  })
  expect(fitLimits(40_000, 'K6', 'k6', [{ ...column, status: 'sample' }, shaft]).state).toBe('sample')
})

it('B101 withholds limits for missing or invalid source units and retains the other side', () => {
  for (const field of ['sizeUnit', 'deviationUnit']) {
    for (const value of [undefined, null, '', 'inch']) {
      const row = { ...shaft, reference: { ...shaft.reference, [field]: value } }
      expect(toleranceLimits(40_000, 'k6', [row])).toEqual({ state: 'review', reason: 'incomplete' })
      const fit = fitLimits(40_000, 'K6', 'k6', [bore, row])
      expect(fit).toMatchObject({
        state: 'review', reason: 'incomplete', hole: { state: 'approved', upper: 40_008 },
        shaft: { state: 'review', rules: [{ reference: row.reference }] },
      })
      expect(fit).not.toHaveProperty('maxClearance')
      expect(fit).not.toHaveProperty('kind')
    }
  }
})

it('B101 keeps damaged source or review fields pending without computing a sample fit', () => {
  for (const field of ['source', 'status']) {
    for (const value of [undefined, null, 1]) {
      const fit = fitLimits(40_000, 'K6', 'k6', [{ ...bore, [field]: value }, shaft])
      expect(fit).toMatchObject({ state: 'review', hole: { reason: 'incomplete' } })
      expect(fit).not.toHaveProperty('minClearance')
    }
  }
  for (const field of ['standard', 'edition', 'tableNumber', 'sourcePage', 'reviewer']) {
    const row = { ...bore, reference: { ...reviewed, [field]: 1 } }
    expect(toleranceLimits(40_000, 'K6', [row])).toEqual({ state: 'review', reason: 'incomplete' })
  }
})

it('B101 detects padded duplicate columns and preserves original case and source rows', () => {
  const duplicate = { ...hole, designation: ' K6 ', source: '另一测试列' }
  const fit = fitLimits(40_000, ' K6 ', 'k6', [bore, duplicate, shaft])
  expect(fit).toMatchObject({
    state: 'review', reason: 'conflict', hole: { rules: [bore, duplicate] }, shaft: { state: 'approved' },
  })
  expect(fit).not.toHaveProperty('minClearance')
  expect(toleranceLimits(40_000, 'Kk6', [{ ...bore, designation: 'Kk6' }])).toEqual({
    state: 'review', reason: 'side',
  })
})

it('B101 keeps incomplete cells pending and rejects inexact nominal inputs', () => {
  for (const change of [
    { source: ' ' }, { upperDeviation: null }, { lowerDeviation: null }, { lowerDeviation: 19 },
    { lowerDeviation: -40_000 }, { upperDeviation: Number.MAX_SAFE_INTEGER }, { upperDeviation: 3.5 },
    { through: 50_000.2 }, { fromExclusive: -1 },
  ]) {
    expect(toleranceLimits(40_000, 'k6', [{ ...sample, ...change }])).toEqual({ state: 'review', reason: 'incomplete' })
  }
  for (const size of [0, -1, NaN, 30_000.1, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => fitLimits(size, 'K6', 'k6', [])).toThrow('正整数微米')
  }
})
