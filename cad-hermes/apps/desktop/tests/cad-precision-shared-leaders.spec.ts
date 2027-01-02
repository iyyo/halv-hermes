import { expect, it } from 'vitest'
import type { z } from 'zod'
import { partEvidence } from '../src/cad-precision-connection-contract.ts'

type Evidence = z.infer<typeof partEvidence>
type Leader = Evidence['leaderCandidates'][number]
type Shared = NonNullable<Evidence['sharedLeaderCandidates']>[number]
const candidate = { page: 1, status: 'candidate', needsConfirmation: true } as const

function token(text: string, y: number): Leader['token'] {
  return { page: 1, text, x: 172, y, originRatio: [0.6, 0.2] }
}

function row(serial: string, name: string): Evidence['partRows'][number] {
  return { ...candidate, serial, name, material: null, quantity: 8, tokens: [token(serial, 60)],
    evidenceFingerprint: serial.repeat(64) }
}

const owner: Leader = {
  ...candidate, serial: '7', token: token('7', 181), evidenceFingerprint: 'a'.repeat(64),
  textEnd: [180, 180], bend: [170, 180], arrowEnd: [76, 180], arrowOriginRatio: [0.24, 0.25],
}
const shared: Shared = {
  ...candidate, serial: '2', token: token('2', 193), evidenceFingerprint: 'b'.repeat(64),
  textEnd: [180, 192], bend: [170, 192], joinPoint: [170, 180],
  sharedWithSerial: '7', leaderFingerprint: owner.evidenceFingerprint,
}
const other: Leader = {
  ...candidate, serial: '3', token: token('3', 121), evidenceFingerprint: 'c'.repeat(64),
  textEnd: [180, 120], bend: [170, 120], arrowEnd: [76, 120], arrowOriginRatio: [0.24, 0.5],
}
const second: Shared = {
  ...candidate, serial: '4', token: token('4', 133), evidenceFingerprint: 'd'.repeat(64),
  textEnd: [180, 132], bend: [170, 132], joinPoint: [170, 120],
  sharedWithSerial: '3', leaderFingerprint: other.evidenceFingerprint,
}
const legacy: Evidence = {
  ...candidate, evidenceFingerprint: 'e'.repeat(64), closedContours: [],
  partRows: [row('2', '螺母'), row('3', '阀体'), row('4', '阀盖'), row('7', '螺栓')],
  leaderCandidates: [other, owner],
}
const evidence = { ...legacy, sharedLeaderCandidates: [shared] }

it('按原箭头指纹和编号关联两处共用引线，保留各自的折点及汇合点', () => {
  const input = { ...legacy, sharedLeaderCandidates: [shared, second] }
  expect(partEvidence.parse(input)).toStrictEqual(input)
})

it('旧数据可缺省共用数组，独立箭头仍允许同编号多位置', () => {
  const input = { ...legacy, leaderCandidates: [owner, { ...other, serial: '7', token: token('7', 121) }] }
  expect(partEvidence.parse(input)).toStrictEqual(input)
  const empty = { ...input, sharedLeaderCandidates: [] }
  expect(partEvidence.parse(empty)).toStrictEqual(empty)
})

it.each([
  ['共用编号跨页', { page: 2, token: { ...shared.token, page: 2 } }],
  ['共用文字跨页', { token: { ...shared.token, page: 2 } }],
  ['共用文字与编号不符', { token: token('4', 193) }],
  ['共用编号缺少明细', { serial: '8', token: token('8', 193) }],
  ['共用编号已有独立箭头', { serial: '3', token: token('3', 193) }],
  ['引用自己', { sharedWithSerial: shared.serial }],
  ['共用候选冒用独立箭头指纹', { evidenceFingerprint: owner.evidenceFingerprint }],
  ['共用候选携带箭头端点', { arrowEnd: owner.arrowEnd }],
  ['共用候选携带箭头定位比例', { arrowOriginRatio: owner.arrowOriginRatio }],
  ['共用候选冒充确认结果', { needsConfirmation: false }],
  ['主箭头编号和指纹指向不同候选', { sharedWithSerial: other.serial }],
  ['主箭头指纹缺失', { leaderFingerprint: undefined }],
  ['主箭头指纹失效', { leaderFingerprint: 'f'.repeat(64) }],
  ['汇合点横坐标偏移', { joinPoint: [170.01, 180] }],
  ['汇合点纵坐标偏移', { joinPoint: [170, 180.01] }],
] as const)('拒绝%s', (_reason, overrides) => {
  expect(partEvidence.safeParse({ ...legacy, sharedLeaderCandidates: [{ ...shared, ...overrides }] }).success).toBe(false)
})

it.each([
  ['缺少主箭头', { leaderCandidates: [] }],
  ['主箭头跨页', { leaderCandidates: [{ ...owner, page: 2, token: { ...owner.token, page: 2 } }] }],
  ['主箭头编号重复', { leaderCandidates: [owner, { ...other, serial: '7', token: token('7', 121) }] }],
  ['主箭头指纹重复', { leaderCandidates: [owner, { ...other, evidenceFingerprint: owner.evidenceFingerprint }] }],
  ['汇合点对应多个主箭头', { leaderCandidates: [owner, { ...other, bend: owner.bend }] }],
  ['共用编号的明细重复', { partRows: [...legacy.partRows, row('2', '垫片')] }],
  ['同一编号共用两处箭头', { sharedLeaderCandidates: [shared, { ...second, serial: '2', token: token('2', 133) }] }],
  ['共用指纹重复', { sharedLeaderCandidates: [shared, { ...second, evidenceFingerprint: shared.evidenceFingerprint }] }],
  ['同一主箭头被重复引用', { sharedLeaderCandidates: [shared, { ...shared, serial: '4',
    token: token('4', 133), evidenceFingerprint: second.evidenceFingerprint }] }],
] as const)('拒绝%s', (_reason, overrides) => {
  expect(partEvidence.safeParse({ ...evidence, ...overrides }).success).toBe(false)
})
