import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { precisionReview, projectionId, viewMatches, type PrecisionReview } from '../src/cad-precision-contract.ts'
import { precisionImage } from '../src/cad-precision-image.ts'
import { PrecisionStore } from '../src/cad-precision-store.ts'

vi.mock('../src/cad-precision-image.ts', () => ({
  precisionImage: vi.fn(async () => ({ width: 1200, height: 900 })), viewImage: vi.fn(),
}))

type Evidence = NonNullable<PrecisionReview['partEvidence']>
const sessionId = 'assembly-review'
const list = { sessionId, action: 'precision-list' }
const dwg = Buffer.from('valve assembly drawing')
const pdf = Buffer.from('%PDF-1.7 valve assembly pages')
const titles: NonNullable<PrecisionReview['titleEvidence']> = {
  dwg: [{ field: 'number', value: 'Q944F', handle: 'A1' }, { field: 'revision', value: 'A', handle: 'A2' }],
  pdf: [{ field: 'number', value: 'Q944F', page: 2 }, { field: 'revision', value: 'A', page: 2 }],
  pdfPageText: [false, true],
}
const candidate = { page: 2, status: 'candidate', needsConfirmation: true } as const
const row: Evidence['partRows'][number] = {
  ...candidate, serial: '7', name: '阀杆', quantity: 1, material: null, evidenceFingerprint: 'a'.repeat(64),
  tokens: [
    { page: 2, text: '7', x: 65, y: 80, originRatio: [0.65, 0.2] },
    { page: 2, text: '阀杆', x: 70, y: 80, originRatio: [0.7, 0.2] },
    { page: 2, text: '1', x: 90, y: 80, originRatio: [0.9, 0.2] },
  ],
}
const leader: Evidence['leaderCandidates'][number] = {
  ...candidate, serial: '7', evidenceFingerprint: 'b'.repeat(64),
  token: { page: 2, text: '7', x: 20, y: 90, originRatio: [0.2, 0.1] },
  textEnd: [20, 89], bend: [25, 89], arrowEnd: [40, 50], arrowOriginRatio: [0.4, 0.5],
}
const parts: Evidence = {
  ...candidate, evidenceFingerprint: 'c'.repeat(64), partRows: [row], leaderCandidates: [leader],
  closedContours: [{ points: [[30, 40], [50, 40], [40, 60], [30, 40]], bounds: [30, 40, 50, 60], area: 200, closed: true }],
}
const report = {
  sourceSha256: createHash('sha256').update(dwg).digest('hex'), pdfSha256: createHash('sha256').update(pdf).digest('hex'),
  units: 4, dimensions: [], inserts: [], titleEvidence: titles, partEvidence: parts,
}
const publish = vi.fn()
let folder: string
let pdfPath: string
let dwgPath: string
let store: PrecisionStore

beforeEach(async () => {
  vi.clearAllMocks()
  folder = await mkdtemp(join(tmpdir(), 'precision-part-evidence-'))
  pdfPath = join(folder, 'valve.pdf')
  dwgPath = join(folder, 'valve.dwg')
  await Promise.all([writeFile(pdfPath, pdf), writeFile(dwgPath, dwg)])
  store = new PrecisionStore(folder, () => 'owner', publish)
})

afterEach(async () => { await rm(folder, { recursive: true, force: true }) })

async function capture(input: unknown = report) {
  return precisionReview.parse(await store.capture(sessionId, 'owner', input, dwgPath, pdfPath))
}

it('无尺寸冲突时仍完整保存装配候选，重开后按原 PDF 页定位，装配序号独立于检验编号', async () => {
  const first = await capture()
  expect(first).toMatchObject({ revision: 1, rows: [], decisions: [], partEvidence: parts })
  expect(first.inspectionItems).toBeUndefined()
  expect(first.inspectionNumbers).toBeUndefined()
  const reopened = new PrecisionStore(folder, () => 'owner', publish)
  expect(await reopened.handle(list)).toEqual([first])
  expect(await reopened.handle({ ...list, sessionId: 'other' })).toEqual([])
  const request = { sessionId, jobId: first.jobId, action: 'precision-image', pageId: '2' }
  await reopened.handle(request)
  expect(precisionImage).toHaveBeenCalledExactlyOnceWith(pdf, 2)
  await expect(reopened.handle({ ...request, pageId: '3' })).rejects.toThrow('来源页')
  await writeFile(pdfPath, 'different PDF at the same path')
  await expect(reopened.handle(request)).rejects.toThrow('原 PDF 已变化')
  expect(precisionImage).toHaveBeenCalledTimes(1)
})

it('同一文件对新增、更新、撤下明细各升一版，相同指纹重读保持版次', async () => {
  const legacy = { ...report, partEvidence: undefined }
  const first = await capture(legacy)
  expect(first.partEvidence).toBeUndefined()
  const { jobId } = first
  expect(await capture()).toMatchObject({ jobId, revision: 2, partEvidence: parts })
  expect(await capture(structuredClone(report))).toMatchObject({ jobId, revision: 2 })
  const changed: Evidence = { ...parts, evidenceFingerprint: 'd'.repeat(64), leaderCandidates: [] }
  const updated = await capture({ ...report, partEvidence: changed })
  expect(updated).toMatchObject({ jobId, revision: 3, partEvidence: changed })
  expect(await new PrecisionStore(folder, () => 'owner', publish).handle(list)).toEqual([updated])
  const removed = await capture(legacy)
  expect(removed).toMatchObject({ jobId, revision: 4 })
  expect(removed.partEvidence).toBeUndefined()
  expect(await new PrecisionStore(folder, () => 'owner', publish).handle(list)).toEqual([removed])
})

it('同名 PDF 换版后按文件摘要分开保存，两版明细各自回读', async () => {
  const first = await capture()
  const replacement = Buffer.from('%PDF-1.7 replacement assembly')
  await writeFile(pdfPath, replacement)
  const other = await capture({ ...report, pdfSha256: createHash('sha256').update(replacement).digest('hex'),
    partEvidence: { ...parts, evidenceFingerprint: 'd'.repeat(64), leaderCandidates: [] } })
  expect(other.jobId).not.toBe(first.jobId)
  expect(other.revision).toBe(1)
  const reviews = await new PrecisionStore(folder, () => 'owner', publish).handle(list)
  expect(reviews).toHaveLength(2)
  expect(reviews).toContainEqual(first)
  expect(reviews).toContainEqual(other)
})

it('重新打开时再次核对已落盘明细的原页，拦截原页标记错位的记录', async () => {
  const { jobId } = await capture()
  const entries = await readdir(folder, { withFileTypes: true })
  const scope = entries.find(item => item.isDirectory())
  if (!scope) throw new Error('Missing precision review directory')
  const path = join(folder, scope.name, jobId + '.json')
  const record = JSON.parse(await readFile(path, 'utf8')) as { review: PrecisionReview }
  record.review.titleEvidence = { ...titles, pdfPageText: [true, false] }
  await writeFile(path, JSON.stringify(record))
  const reopened = new PrecisionStore(folder, () => 'owner', publish)
  await expect(reopened.handle(list)).rejects.toHaveProperty('issues.0.path.0', 'review')
})

it('仅装配依据变更时保留已确认的投影、检验特性和气泡编号，拒绝旧版写入', async () => {
  const side = viewMatches.element.shape.projections.element.parse({
    insertPath: ['20'], viewName: '剖面', axis: 'x', edgeHandles: ['C1', 'C2'],
  })
  const face = viewMatches.element.parse({
    insertPath: ['10'], viewName: '端视', circleHandle: 'AB', diameter: 8, projections: [side],
  })
  const input = { ...report, viewMatches: [face] }
  const { jobId } = await capture(input)
  const view = { id: projectionId(face, side), status: 'same' }
  await store.handle({ sessionId, jobId, action: 'precision-view-save', revision: 1, ...view })
  const item = { id: '10/AB', name: '安装孔', lower: 0, upper: 0.03, basis: '图纸要求' }
  await store.handle({ sessionId, jobId, action: 'precision-item-save', revision: 2, id: item.id, item })
  const updated = await capture({ ...input, partEvidence: { ...parts, evidenceFingerprint: 'e'.repeat(64), closedContours: [] } })
  expect(updated).toMatchObject({ jobId, revision: 4, viewDecisions: [view],
    inspectionItems: [item], inspectionNumbers: { [item.id]: 1 } })
  await expect(store.handle({ sessionId, jobId, action: 'precision-view-save', revision: 3, id: view.id, status: 'pending' }))
    .rejects.toThrow('已有更新')
  expect(await new PrecisionStore(folder, () => 'owner', publish).handle(list)).toEqual([updated])
})

it.each([
  ['缺少 PDF 摘要', { pdfSha256: undefined }],
  ['缺少原页记录', { titleEvidence: { dwg: [], pdf: [] } }],
  ['页码越界', { titleEvidence: { dwg: [], pdf: [], pdfPageText: [true] } }],
  ['仅其他页有文字', { titleEvidence: { ...titles, pdfPageText: [true, false] } }],
] as const)('拒绝缺失原页的装配证据并保留上次记录 · %s', async (_reason, overrides) => {
  const first = await capture()
  await expect(capture({ ...report, ...overrides })).rejects.toThrow('装配明细缺少对应的 PDF 原页')
  expect(await store.handle(list)).toEqual([first])
  expect(publish).toHaveBeenCalledTimes(1)
})

it.each([
  ['明细行跨页', { partRows: [{ ...row, page: 1, tokens: row.tokens.map(token => ({ ...token, page: 1 })) }] }],
  ['明细文字跨页', { partRows: [{ ...row, tokens: row.tokens.map(token => ({ ...token, page: 1 })) }] }],
  ['引线跨页', { leaderCandidates: [{ ...leader, page: 1, token: { ...leader.token, page: 1 } }] }],
  ['引线文字跨页', { leaderCandidates: [{ ...leader, token: { ...leader.token, page: 1 } }] }],
  ['明细行缺少原始序号', { partRows: [{ ...row, tokens: row.tokens.slice(1) }] }],
  ['代号缺少本行原文', { partRows: [{ ...row, partCode: 'MISSING-001' }] }],
  ['图号缺少本行原文', { partRows: [{ ...row, drawingNumber: 'MISSING-002' }] }],
  ['引线文字与序号不符', { leaderCandidates: [{ ...leader, token: { ...leader.token, text: '8' } }] }],
  ['引线没有对应明细行', { leaderCandidates: [{ ...leader, serial: '8', token: { ...leader.token, text: '8' } }] }],
  ['装配候选冒充确认结果', { needsConfirmation: false }],
] as const)('拒绝来源不一致的明细和引线 · %s', async (_reason, overrides) => {
  await expect(store.capture(sessionId, 'owner', { ...report, partEvidence: { ...parts, ...overrides } }, dwgPath, pdfPath))
    .rejects.toHaveProperty('issues.0.path.0', 'partEvidence')
  expect(await store.handle(list)).toEqual([])
  expect(publish).not.toHaveBeenCalled()
})
