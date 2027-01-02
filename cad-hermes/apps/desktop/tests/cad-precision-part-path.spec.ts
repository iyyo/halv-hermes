import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { partEvidence } from '../src/cad-precision-connection-contract.ts'

type Evidence = z.infer<typeof partEvidence>
type Leader = Evidence['leaderCandidates'][number]
type Branch = NonNullable<Evidence['sharedLeaderCandidates']>[number]
type Ratio = Leader['arrowOriginRatio']

const candidate = { page: 1, status: 'candidate', needsConfirmation: true } as const

function token(text: string, y: number): Leader['token'] {
  return { page: 1, text, x: 85, y, originRatio: [0.85, (100 - y) / 100] }
}

const leader: Leader = {
  ...candidate, serial: '7', token: token('7', 61), evidenceFingerprint: 'a'.repeat(64),
  textEnd: [80, 60], bend: [70, 60], arrowEnd: [20, 50], arrowOriginRatio: [0.2, 0.5],
}
const branch: Branch = {
  ...candidate, serial: '2', token: token('2', 81), evidenceFingerprint: 'b'.repeat(64),
  textEnd: [80, 80], bend: [70, 80], joinPoint: [70, 60],
  sharedWithSerial: leader.serial, leaderFingerprint: leader.evidenceFingerprint,
}
const legacy: Evidence = {
  ...candidate, evidenceFingerprint: 'c'.repeat(64), closedContours: [], leaderCandidates: [leader],
  partRows: [
    { ...candidate, serial: '7', name: '螺栓', material: null, quantity: 8, tokens: [token('7', 10)],
      evidenceFingerprint: 'd'.repeat(64) },
    { ...candidate, serial: '2', name: '螺母', material: null, quantity: 8, tokens: [token('2', 20)],
      evidenceFingerprint: 'e'.repeat(64) },
  ],
}

const leaderStart: Ratio = [0.8, 0.4]
const leaderBend: Ratio = [0.7, 0.4]
const intermediate: Ratio = [0.5, 0.45]
const leaderPath = [leaderStart, leaderBend, intermediate, leader.arrowOriginRatio]
const branchStart: Ratio = [0.8, 0.2]
const branchBend: Ratio = [0.7, 0.2]

function withLeaderPath(pathOriginRatios: unknown) {
  return { ...legacy, leaderCandidates: [{ ...leader, pathOriginRatios }] }
}

function withBranchPath(pathOriginRatios: unknown) {
  return { ...withLeaderPath(leaderPath), sharedLeaderCandidates: [{ ...branch, pathOriginRatios }] }
}

it('旧直引线和旧共用分支可省略路径，主线也可单独提供路径', () => {
  for (const input of [legacy, { ...legacy, sharedLeaderCandidates: [branch] },
    { ...withLeaderPath(leaderPath), sharedLeaderCandidates: [branch] }]) {
    expect(partEvidence.parse(input)).toStrictEqual(input)
  }
})

describe.each([
  { kind: '直引线', start: leaderStart, bend: leaderBend, end: leader.arrowOriginRatio, input: withLeaderPath },
  { kind: '共用分支', start: branchStart, bend: branchBend, end: leaderBend, input: withBranchPath },
])('$kind 归一化路径', ({ start, bend, end, input }) => {
  function path(count: number) {
    const middle = Array.from({ length: count - 2 }, (_, i) => {
      const t = i / (count - 2)
      return [bend[0] + t * (end[0] - bend[0]), bend[1] + t * (end[1] - bend[1])]
    })
    return [start, ...middle, end]
  }

  it.each([3, 128])('保留 %i 个点及顺序', (count) => {
    const evidence = input(path(count))
    expect(partEvidence.parse(evidence)).toStrictEqual(evidence)
  })

  it.each([2, 129])('拒绝 %i 个点，即使末点匹配', (count) => {
    expect(partEvidence.safeParse(input(path(count))).success).toBe(false)
  })

  it('允许图页边界上的坐标', () => {
    const evidence = input([start, bend, [0, 1], [1, 0], end])
    expect(partEvidence.parse(evidence)).toStrictEqual(evidence)
  })

  it.each([
    { point: [-0.001, 0.4] }, { point: [1.001, 0.4] },
    { point: [0.7, -0.001] }, { point: [0.7, 1.001] },
    { point: [0.7] }, { point: [0.7, 0.4, 0] }, { point: ['0.7', 0.4] },
  ])('拒绝无效的中间坐标 $point', ({ point }) => {
    expect(partEvidence.safeParse(input([start, bend, point, end])).success).toBe(false)
  })
})

it.each([[0.21, 0.5], [0.2, 0.51]])('拒绝直引线末点 (%f, %f) 偏离箭头', (x, y) => {
  expect(partEvidence.safeParse(withLeaderPath([leaderStart, leaderBend, [x, y]])).success).toBe(false)
})

it.each([
  ['主线起点', leaderStart], ['主线第三点', intermediate], ['箭头末端', leader.arrowOriginRatio],
  ['横向偏移', [0.71, 0.4]], ['纵向偏移', [0.7, 0.41]],
] as const)('拒绝共用分支错接到%s，即使原始汇合点匹配', (_reason, end) => {
  expect(partEvidence.safeParse(withBranchPath([branchStart, branchBend, end])).success).toBe(false)
})

it('主线缺少路径时拒绝分支独有路径', () => {
  const input = { ...legacy, sharedLeaderCandidates: [
    { ...branch, pathOriginRatios: [branchStart, branchBend, leaderBend] },
  ] }
  expect(partEvidence.safeParse(input).success).toBe(false)
})

it('同页多条主线时分支只能接到编号和指纹所指主线的第二点', () => {
  const otherBend: Ratio = [0.7, 0.7]
  const other: Leader = {
    ...candidate, serial: '3', token: token('3', 31), evidenceFingerprint: 'f'.repeat(64),
    textEnd: [80, 30], bend: [70, 30], arrowEnd: [30, 20], arrowOriginRatio: [0.3, 0.8],
    pathOriginRatios: [[0.8, 0.7], otherBend, [0.3, 0.8]],
  }
  const row = { ...candidate, serial: '3', name: '阀体', material: null, quantity: 1,
    tokens: [token('3', 5)], evidenceFingerprint: '3'.repeat(64) }
  const input = {
    ...withBranchPath([branchStart, branchBend, leaderBend]),
    partRows: [...legacy.partRows, row],
    leaderCandidates: [other, { ...leader, pathOriginRatios: leaderPath }],
  }
  expect(partEvidence.parse(input)).toStrictEqual(input)
  const wrong = { ...branch, pathOriginRatios: [branchStart, branchBend, otherBend] }
  expect(partEvidence.safeParse({ ...input, sharedLeaderCandidates: [wrong] }).success).toBe(false)
})
