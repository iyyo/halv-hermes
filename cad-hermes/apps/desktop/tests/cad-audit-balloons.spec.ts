/** 卖鱼佬 CAD 的气泡与尺寸异常按同版原图证据关联。 */
import { expect, it } from 'vitest'
import { auditBalloonCandidates } from '../src/cad-audit-balloons.ts'

function dimension(balloonNo: number, raw: string, xy: number[]) {
  return { balloon_no: balloonNo, category: 'dimension', raw_callout: raw, layer: 'DIMENSIONS', xy, unit: 'mm' }
}

function report(balloons: unknown[], anomalies: unknown[] = []) {
  const pmi = { ok: true, layout: 'Model', degraded: false, balloons, balloon_count: balloons.length }
  return {
    ok: true, degraded: false, total_dims: balloons.length, mcad: { pmi },
    dim_anomalies: anomalies, dim_anomalies_total: anomalies.length, dim_anomalies_truncated: false,
  }
}

const edited = dimension(5, '250', [90, 30])
const mismatch = {
  handle: '6D', layer: 'DIMENSIONS', x: 90, y: 30, shown: '250', override_text: '250',
  parsed_shown: 250, measured_cad: 180, kind: 'manual_override_mismatch', severity: 'high',
}

it('keeps one eight-hole callout and the PCD in the five flange candidates', () => {
  const audit = report([
    dimension(1, 'Ø200', [0, 120]),
    { ...dimension(2, '8×Ø18', [75, 23]), nominal: 18, suggested_gauge: 'Vernier Caliper / Height Gauge',
      bbox: [71.87, 19.87, 78.13, 26.13] },
    dimension(3, 'Ø100', [22, 0]),
    dimension(4, 'PCD Ø150', [0, -114]),
    dimension(5, '22.5', [-123, -211.25]),
  ])
  const result = auditBalloonCandidates(audit)
  expect(result).toMatchObject({ conflictCount: 0, reviewCount: 0, duplicateCount: 0, issues: [] })
  expect(result.candidates).toHaveLength(5)
  expect(result.candidates[1]).toMatchObject({
    status: 'candidate', layout: 'Model', layer: 'DIMENSIONS', balloonNo: 2, rawCallout: '8×Ø18',
    nominal: 18, holeCount: 8, unit: 'mm', suggestedGauge: 'Vernier Caliper / Height Gauge',
    xy: [75, 23], bbox: [71.87, 19.87, 78.13, 26.13],
  })
  expect(result.candidates[3]).toMatchObject({ rawCallout: 'PCD Ø150', holeCount: null })
})

it('reports the seven-to-six stem gap without inventing a reference candidate or merging the two 40s', () => {
  const audit = report([
    dimension(1, 'Ø30', [22.95, 0]),
    { ...dimension(2, 'Ø40 k6', [92.95, 0]), category: 'iso286_fit', nominal: 40,
      upper_dev: 0.018, lower_dev: 0.002, min_limit: 40.002, max_limit: 40.018 },
    dimension(3, 'Ø24', [157.95, 0]),
    dimension(4, '50', [25, -27.95]),
    dimension(5, '90', [95, -27.95]),
    { ...dimension(6, '40', [160, -27.95]), nominal: 40 },
  ])
  const result = auditBalloonCandidates({ ...audit, total_dims: 7 })
  expect(result.candidates.map(item => item.rawCallout)).toEqual(['Ø30', 'Ø40 k6', 'Ø24', '50', '90', '40'])
  expect(result.candidates[1]).toMatchObject({ lowerDev: 0.002, upperDev: 0.018, minLimit: 40.002, maxLimit: 40.018 })
  expect(result.issues).toEqual([expect.stringMatching(/7.*6.*参考尺寸/u)])
})

it('flags the 180 to 250 manual override and keeps the original candidate evidence', () => {
  const rows = [100, 120, 140, 160].map((value, index) => dimension(index + 1, String(value), [value / 2, index]))
  const result = auditBalloonCandidates(report([...rows, edited], [mismatch]))
  expect(result).toMatchObject({ conflictCount: 1, reviewCount: 0, unmatchedAnomalies: [] })
  expect(result.candidates[4]).toMatchObject({
    status: 'conflict', match: 'position', rawCallout: '250', sourceIndexes: [4],
    anomaly: { index: 0, handle: '6D', measuredCad: 180, shown: '250', severity: 'high' },
  })
})

it('uses the original handle before coincident positions and never uses a local balloon number as a handle', () => {
  const result = auditBalloonCandidates(report([
    edited, { ...edited, handle: 'AB' }, { raw_callout: '250', source_handle: '0x006d' },
  ], [mismatch]))
  expect(result.candidates.map(item => item.status)).toEqual(['candidate', 'candidate', 'conflict'])
  expect(result.candidates[2]).toMatchObject({ sourceHandle: '6D', match: 'handle' })
  const different = auditBalloonCandidates(report([{ ...edited, handle: 'AB' }], [{ ...mismatch, handle: '5' }]))
  expect(different.conflictCount).toBe(0)
  expect(different.unmatchedAnomalies[0]).toMatchObject({ handle: '5', reason: expect.stringContaining('未找到') })
})

it('uses a dimension attribution at the original text and keeps ambiguous sources for review', () => {
  const annotation = { text: '250', text_xy: [90, 30], target_etype: 'DIMENSION', points_to_handle: '6D' }
  const audit = report([edited], [mismatch])
  const resolve = (annotations: unknown[]) => auditBalloonCandidates({
    ...audit, mcad: { pmi: { ...audit.mcad.pmi, annotation_attributions: annotations } },
  })
  const unique = resolve([annotation, { ...annotation, target_etype: 'LINE', points_to_handle: 'AB' }])
  expect(unique.candidates[0]).toMatchObject({ status: 'conflict', match: 'handle', sourceHandle: '6D' })
  const ambiguous = resolve([annotation, { ...annotation, points_to_handle: 'AB' }])
  expect(ambiguous.candidates[0]).toMatchObject({ status: 'review', anomaly: null })
  expect(ambiguous.unmatchedAnomalies).toHaveLength(1)
})

it('matches the two PL10 callouts by rounded x and y without treating a shared value as evidence', () => {
  const first = { ...mismatch, handle: 'C2FA', x: 6.58, y: 13.81, shown: '8"', override_text: '8"', measured_cad: 3.35 }
  const second = { ...first, handle: 'C468', x: 10.67, y: 13.45, measured_cad: 3.76 }
  const result = auditBalloonCandidates(report([
    dimension(1, '8"', [6.583427406801093, 13.807245987966702]),
    dimension(2, '8"', [10.670881498942839, 13.446554825679122]),
    dimension(3, '8"', [6.586, 13.81]),
    { ...dimension(4, '8"', [6.58, 13.81]), layer: 'OTHER' },
    { ...dimension(5, '8"', [6.58, 13.81]), layout: 'Layout1' },
  ], [second, first]))
  expect(result.candidates.map(item => item.anomaly?.handle)).toEqual(['C2FA', 'C468', undefined, undefined, undefined])
  expect(result).toMatchObject({ conflictCount: 2, reviewCount: 0 })
})

it('collapses repeated observations while preserving source indexes, distinct handles, locations and callouts', () => {
  const first = { ...edited, handle: '6D' }
  const audit = report([
    first, { ...first, handle: '006d', balloon_no: 27 }, { ...first, handle: '6E' },
    dimension(5, '8×Ø18', [0, 0]), dimension(6, '8×%%c18', [0, 0]),
    dimension(5, 'Ø18', [0, 0]), dimension(5, '8×Ø18', [0, 10]),
  ], [mismatch, { ...mismatch }])
  const before = structuredClone(audit)
  const result = auditBalloonCandidates(audit)
  expect(result).toMatchObject({ duplicateCount: 2, conflictCount: 1, unmatchedAnomalies: [] })
  expect(result.candidates.map(item => item.sourceIndexes)).toEqual([[0, 1], [2], [3, 4], [5], [6]])
  expect(audit).toEqual(before)
  expect(auditBalloonCandidates(audit)).toEqual(result)
})

it('holds both sides of non-unique matches for human review', () => {
  const manyBalloons = auditBalloonCandidates(report([edited, dimension(8, '250', [90.004, 30])], [mismatch]))
  expect(manyBalloons).toMatchObject({ conflictCount: 0, reviewCount: 2 })
  expect(manyBalloons.unmatchedAnomalies[0]?.reason).toContain('多个气泡')
  const manyAnomalies = auditBalloonCandidates(report([edited], [mismatch, { ...mismatch, handle: 'AB' }]))
  expect(manyAnomalies).toMatchObject({ conflictCount: 0, reviewCount: 1 })
  expect(manyAnomalies.unmatchedAnomalies).toHaveLength(2)
  expect(manyAnomalies.candidates[0]?.reason).toContain('多条尺寸异常')
  expect(manyAnomalies.issues).toEqual(['同一气泡候选对应多条尺寸异常。'])
})

it('keeps the coordinate match even when a text-only finding appears before it', () => {
  const weak = { kind: mismatch.kind, shown: '250' }
  for (const anomalies of [[weak, mismatch], [mismatch, weak]]) {
    const result = auditBalloonCandidates(report([edited], anomalies))
    expect(result.candidates[0]).toMatchObject({ status: 'conflict', match: 'position', anomaly: { handle: '6D' } })
    expect(result.unmatchedAnomalies).toHaveLength(1)
    expect(result.issues).toContain(result.unmatchedAnomalies[0]?.reason)
  }
})

it('keeps mixed fractions and distinct tolerances apart and preserves the original group text', () => {
  const group = ' 8 × Φ 18\n通孔 '
  const result = auditBalloonCandidates(report([
    dimension(1, '1 1/2"', [1, 2]), dimension(2, '11/2"', [1, 2]),
    { ...edited, upper_dev: 0.1 }, { ...edited, upper_dev: 0.2 },
    dimension(3, group, [3, 4]),
  ]))
  expect(result.duplicateCount).toBe(0)
  expect(result.candidates[4]).toMatchObject({ holeCount: 8, rawCallout: group })
})

it('holds weak matches, non-mismatch findings and malformed rows without losing the other candidates', () => {
  const missing = auditBalloonCandidates(report([
    { raw_callout: '250' }, { raw_callout: '250' }, null, { ...edited, xy: [Infinity, 30] },
    dimension(2, 'Ø30', [2, 4]),
  ], [mismatch]))
  expect(missing).toMatchObject({ conflictCount: 0, reviewCount: 4, duplicateCount: 0 })
  expect(missing.candidates[4]?.status).toBe('candidate')
  expect(missing.unmatchedAnomalies).toHaveLength(1)
  const weak = auditBalloonCandidates(report([edited], [{ shown: '250', kind: mismatch.kind }]))
  expect(weak.candidates[0]).toMatchObject({ status: 'review', anomaly: null })
  const other = auditBalloonCandidates(report([edited], [{ ...mismatch, kind: 'manual_text_override' }]))
  expect(other.candidates[0]).toMatchObject({ status: 'review', match: 'position' })
})

it('surfaces missing or partial reports and keeps known conflicts when findings are truncated', () => {
  expect(auditBalloonCandidates(null)).toMatchObject({ candidates: [], issues: expect.arrayContaining([expect.any(String)]) })
  const audit = report([edited, dimension(2, '18', [10, 10])], [mismatch])
  const partial = auditBalloonCandidates({ ...audit, dim_anomalies_total: 2, dim_anomalies_truncated: true })
  expect(partial).toMatchObject({ conflictCount: 1, reviewCount: 1 })
  expect(partial.candidates[1]?.reason).toContain('不完整')
  const degraded = auditBalloonCandidates({ ...audit, mcad: { pmi: { ...audit.mcad.pmi, degraded: true } } })
  expect(degraded.candidates[1]?.reason).toContain('降级')
})
