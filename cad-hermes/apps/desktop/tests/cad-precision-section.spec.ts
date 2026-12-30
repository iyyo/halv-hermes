import { expect, it } from 'vitest'
import { detailId, precisionReview, projectionId, sourceMatches, viewMatches } from '../src/cad-precision-contract.ts'
import { inspectionChoices, sheetData } from '../src/cad-precision-inspection.ts'

const section = {
  label: 'A-A', cutHandle: '31', markerHandles: ['32', '33'] as [string, string], titleHandle: '43', scale: 2,
}
const profile = {
  insertPath: ['20'], viewName: 'Profile', axis: 'x' as const, edgeHandles: ['41', '42'] as [string, string], section,
}
const side = { insertPath: ['21'], viewName: 'Side', axis: 'x', edgeHandles: ['51', '52'] }
const end = { insertPath: ['22'], viewName: 'End', axis: 'y', edgeHandles: ['61', '62'] }
const face = { insertPath: ['10'], viewName: 'Face', circleHandle: '30', diameter: 8 }
const detail = {
  insertPath: ['23'], viewName: 'Detail', scale: 3, circleHandle: '71', label: 'B',
  leaderHandle: '72', sourceTextHandle: '73', detailTextHandle: '74',
}
const match = viewMatches.element.parse({ ...face, projections: [side, end, profile], detail })
const review = precisionReview.parse({
  jobId: 'section', name: 'part.dxf', revision: 1, units: 'mm', rows: [], decisions: [], viewMatches: [match],
  titleEvidence: { pdf: [], dwg: [
    { field: 'number', value: 'F04', handle: '81' }, { field: 'revision', value: 'A', handle: '82' },
  ] },
  inspectionItems: [{ id: '10/30', name: '孔径', lower: 0, upper: 0.03, basis: '原图' }],
  inspectionEvidence: { paired: false, incomplete: false, links: [] },
  viewDecisions: [
    ...match.projections.map(view => ({ id: projectionId(match, view), status: view.section ? 'same' : 'different' })),
    { id: detailId(match, detail), status: 'different' },
  ],
})

it('两普通投影和独立剖面可与详图共存，拒绝超额投影和残缺剖切依据', () => {
  expect(sourceMatches.parse([match])).toEqual([match])
  const accepts = (projections: unknown[]) => sourceMatches.safeParse([{ ...face, projections }]).success
  expect(accepts([profile])).toBe(true)
  expect(accepts([side, end, side])).toBe(false)
  expect(accepts([profile, { ...profile, insertPath: ['24'] }])).toBe(false)
  for (const change of [{ label: 'A-B' }, { scale: 0 }, { markerHandles: ['32'] },
    { markerHandles: ['32', '32'] }, { titleHandle: undefined }, { cutHandle: 'invalid' }]) {
    expect(accepts([{ ...profile, section: { ...section, ...change } }])).toBe(false)
  }
})

it('更换任一剖切依据后原核对决定失效', () => {
  const changes = [{ label: 'B-B' }, { scale: 3 }, { cutHandle: '91' }, { titleHandle: '92' },
    { markerHandles: ['93', '33'] }, { markerHandles: ['32', '94'] }]
  for (const change of changes) {
    const replacement = { ...profile, section: { ...section, ...change } }
    const matches = viewMatches.parse([{ ...match, projections: [side, end, replacement] }])
    expect(inspectionChoices({ ...review, viewMatches: matches })[0]?.blocked).toContain('请先核对')
  }
})

it('阶梯剖面只接受从 1 开始的奇数段，直线剖面沿用历史标识', () => {
  expect(projectionId(match, profile)).toBe(
    '[["10"],"30",8,["20"],"x",["41","42"],null,"section","A-A","31",["32","33"],"43",2]',
  )
  for (const cutSegment of [0, -1, 2, 3.5, '3', null]) {
    const projection = { ...profile, section: { ...section, cutSegment } }
    expect(sourceMatches.safeParse([{ ...face, projections: [projection] }]).success).toBe(false)
  }
})

it('偏移孔随原始顶点反向从第 3 段变为第 1 段，须重新核对后才能导出', () => {
  const stepped = (cutSegment: number) => ({ ...profile, section: { ...section, cutSegment } })
  const candidate = (cutSegment: number) => sourceMatches.parse([{ ...face, projections: [stepped(cutSegment)] }])
  const accepted = {
    ...review, viewMatches: candidate(3),
    viewDecisions: [{ id: projectionId(match, stepped(3)), status: 'same' as const }],
  }
  expect(sheetData(accepted).items[0]).toMatchObject({
    nominal: 8, views: ['Face', '阶梯剖面 A-A · Profile'], match: { projections: [stepped(3)] },
  })
  expect(inspectionChoices(accepted, false)[0]?.views).toEqual(['Face', 'Stepped section A-A · Profile'])
  const reversed = { ...accepted, viewMatches: candidate(1) }
  expect(() => sheetData(reversed)).toThrow('请先核对')
  const viewDecisions = [{ id: projectionId(match, stepped(1)), status: 'same' as const }]
  expect(sheetData({ ...reversed, viewDecisions }).items[0]?.match.projections[0]?.section?.cutSegment).toBe(1)
})

it('仅剖面确认同一特性时按块内直径准入，导出保留剖面标识和块名', () => {
  expect(sheetData(review).items[0]).toMatchObject({ nominal: 8, views: ['Face', '剖面 A-A · Profile'], match })
  const viewDecisions = review.viewDecisions?.map(item => ({ ...item, status: 'same' as const }))
  expect(sheetData({ ...review, viewDecisions }).items[0]?.views)
    .toEqual(['Face', 'Side', 'End', '剖面 A-A · Profile', 'Detail'])
  const links = [{ id: 'D1', insertPath: ['20'], edges: ['42', '41'], circles: [] }]
  const linked = { ...review, inspectionEvidence: { paired: false, incomplete: false, links } }
  expect(() => sheetData(linked)).toThrow('请先确认关联尺寸')
  const decision = { id: 'D1', source: 'manual', value: 8, reason: '按块内孔径' }
  expect(sheetData({ ...linked, decisions: [decision] }).items[0]?.nominal).toBe(8)
  expect(() => sheetData({ ...linked, decisions: [{ ...decision, value: 16 }] })).toThrow('请先确认关联尺寸')
})
