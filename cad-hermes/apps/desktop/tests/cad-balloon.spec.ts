/** U08 Main IPC with two real flange manifests, a temporary session and simulated management replies. */
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { drawingBalloons } from '../src/cad-balloon.ts'
import { balloonCandidates } from '../src/cad-balloon-candidates.ts'
import { balloonPlans, balloonSource, type BalloonLine, type BalloonPlan, type BalloonTarget } from '../src/cad-balloon-contract.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, flangeVersion } from '../src/cad-flange-manifest.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { CadLocalResultStore } from '../src/cad-local-result-store.ts'
import { CadActivationRejected, requestCadManagement } from '../src/cad-management.ts'
import type { CadMeasurementArchive } from '../src/cad-measurement-archive.ts'

vi.mock('../src/cad-management.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/cad-management.ts')>(), requestCadManagement: vi.fn(),
}))

const post = vi.mocked(requestCadManagement)
const archive = { ensureArchive: vi.fn<CadMeasurementArchive['ensureArchive']>() }
const origin = new URL('https://example.test')
const endpoint = '/cad/desktop/balloons'
const sessionId = 'balloons/inspection-session'
const parentId = '9e598f61-8956-4733-803e-9518fe03b5a8'
const jobId = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
const requestId = '1953f872-7adc-48be-bbd7-5aea7019a556'
const target: BalloonTarget = { jobId, operation: '精加工', mode: 'hole' }
const parentTarget = { ...target, jobId: parentId }
const empty: BalloonPlan = { ...target, rows: [], revision: 0 }
const read = { ...target, sessionId, action: 'balloon-read' }
const local = { jobId, sessionId, action: 'balloon-source' }
const selection = { sessionId, jobId, itemId: parentId + '/outerDiameter', positionId: parentId + '/outerDiameter/outer' }
let root: string
let store: CadLocalResultStore
let parent: BalloonPlan
let proposal: BalloonPlan
let receipt: BalloonPlan

async function deliver(versionId: string, holeCount: number, previous?: BalloonPlan) {
  const flange = flangeVersion.parse({
    drawingId: parentId, parentId: previous?.jobId,
    recipe: { units: 'mm', outerDiameter: 200, boreDiameter: 80, pitchDiameter: 150, holeDiameter: 18,
      holeCount, startAngleDegrees: 0, direction: 'counterclockwise', ...(previous && { thickness: 24 }) },
  })
  const drawing = parseLocalDrawing(JSON.stringify(flangeManifest(flange)))
  const inspection = flangeInspection(versionId, flange, drawing)
  const sheet = JSON.stringify({ versionId, flange, drawing, inspection, cadReadback: null })
  const folder = await mkdtemp(join(root, 'HALV-CAD-'))
  const dwgPath = join(folder, '法兰.dwg')
  await writeFile(dwgPath, 'AC1015'.padEnd(1200))
  await writeFile(join(folder, '图纸特性.json'), sheet)
  const featureHash = createHash('sha256').update(sheet).digest('hex')
  await store.save(sessionId, { jobId: versionId, dwgPath, flange, featureHash, summary: '法兰检验草稿' })
  const source = balloonSource.parse(await drawingBalloons({ ...local, jobId: versionId }, store, archive))
  const { candidates, retired, issues } = balloonCandidates(source, target.mode, previous)
  expect(issues).toEqual([])
  const active = candidates.map(({ key, number, signature }): BalloonLine => ({
    key, number, signature, center: number === 1 ? null : [number, 25], locked: number !== 1, retired: false,
  }))
  return [...active, ...retired]
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'halv-balloon-ipc-'))
  store = new CadLocalResultStore(join(root, 'records'), root)
  parent = { ...parentTarget, revision: 3, rows: await deliver(parentId, 4) }
  proposal = { ...empty, rows: await deliver(jobId, 2, parent) }
  receipt = { ...proposal, revision: 1 }
})

afterAll(async () => { await rm(root, { recursive: true, force: true }) })
beforeEach(() => {
  archive.ensureArchive.mockReset().mockResolvedValue(undefined)
  post.mockReset()
})

function invoke(input: unknown) {
  return drawingBalloons(input, store, archive, origin)
}

function save(plan = proposal) {
  return { ...plan, requestId, sessionId, action: 'balloon-save' }
}

function respond(...plans: unknown[]) {
  for (const data of plans) post.mockResolvedValueOnce(Response.json({ code: 200, data }))
}

function sent(index: number, path: string): unknown {
  const call = post.mock.calls[index]
  if (!call?.[2]) throw new Error('缺少气泡请求体')
  expect(call[0]).toEqual(origin)
  expect(call[1]).toBe(path)
  expect(call[2].signal.aborted).toBe(false)
  return JSON.parse(call[2].body)
}

function changed(patch: Partial<BalloonLine>, retired = false) {
  const index = proposal.rows.findIndex(row => row.retired === retired)
  if (index < 0) throw new Error('缺少待核对的测试行')
  return proposal.rows.map((row, i) => i === index ? { ...row, ...patch } : row)
}

it('loads only session-owned geometry offline and rejects a swapped result before archive access', async () => {
  const source = balloonSource.parse(await drawingBalloons(local, store, archive))
  expect(source.sheet).toMatchObject({ versionId: jobId, drawingId: parentId })
  expect(source.parentId).toBe(parentId)
  expect(source.scene.anchors['hole-dimension']).toBeDefined()
  for (const input of [local, read, save()]) {
    await expect(invoke({ ...input, sessionId: 'other' })).rejects.toThrow('图版')
    await expect(invoke({ ...input, jobId: requestId })).rejects.toThrow('图版')
  }
  const swapped = { read: () => store.read(sessionId, parentId) }
  await expect(drawingBalloons(read, swapped, archive, origin)).rejects.toThrow('图版')
  await expect(drawingBalloons(read, store, archive)).rejects.toThrow('连接企业')
  expect(archive.ensureArchive).not.toHaveBeenCalled()
  expect(post).not.toHaveBeenCalled()
})

it('rejects forged IPC fields, invalid identifiers, duplicate keys or numbers and invalid centers locally', async () => {
  for (const input of [
    { ...local, parentId }, { ...read, mode: 'piece' }, { ...read, operation: ' ' },
    { ...read, operation: '工'.repeat(65) }, { ...read, jobId: 'bad-id' },
    { ...save(), requestId: 'bad-id' }, { ...save(), revision: -1 }, { ...save(), drawing: {} },
    { ...save(), revision: Number.MAX_SAFE_INTEGER },
    ...[changed({ center: null, locked: true }), changed({ center: [1e8 + 1, 0] }), changed({ center: [0, NaN] }),
      changed({ number: 2 }), changed({ number: 1000000 }), changed({ signature: 'a'.repeat(129) }),
      proposal.rows.map(row => ({ ...row, key: 'duplicate' })),
    ].map(rows => ({ ...save(), rows })),
  ]) await expect(invoke(input)).rejects.toThrow('气泡请求无效')
  expect(archive.ensureArchive).not.toHaveBeenCalled()
  expect(post).not.toHaveBeenCalled()
})

it('waits for the current archive and refreshes only the selected version and its direct parent', async () => {
  archive.ensureArchive.mockRejectedValueOnce(new Error('当前图版仍在归档'))
  await expect(invoke(read)).rejects.toThrow('仍在归档')
  expect(post).not.toHaveBeenCalled()
  respond(empty, parent)
  await expect(invoke({ ...read, operation: ' 精加工 ' })).resolves.toEqual({ current: empty, parent })
  expect(archive.ensureArchive).toHaveBeenCalledTimes(2)
  expect(archive.ensureArchive).toHaveBeenLastCalledWith(selection, true)
  expect(sent(0, endpoint + '/read')).toEqual(target)
  expect(sent(1, endpoint + '/read')).toEqual(parentTarget)
  respond(empty, { ...empty, jobId: parentId })
  await expect(invoke(read)).resolves.toEqual({ current: empty, parent: null })
  respond(parent)
  await expect(invoke({ ...read, jobId: parentId })).resolves.toEqual({ current: parent, parent: null })
  expect(post).toHaveBeenCalledTimes(5)
})

it('stops a save when the current archive is unavailable and never starts a retry on write', async () => {
  archive.ensureArchive.mockRejectedValueOnce(new Error('缺少有效 PDF'))
  await expect(invoke(save())).rejects.toThrow('PDF')
  expect(archive.ensureArchive.mock.calls).toEqual([[selection, false]])
  expect(post).not.toHaveBeenCalled()
})

it('keeps the local preview but blocks initial numbering when the parent archive is missing', async () => {
  for (const input of [read, save()]) {
    respond(empty)
    post.mockResolvedValueOnce(input === read ? new Response(null, { status: 404 }) : Response.json({ code: 404 }))
    await expect(invoke(input)).rejects.toThrow('父版归档不可用，无法核对继承编号')
  }
  await expect(invoke(local)).resolves.toMatchObject({ parentId, sheet: { versionId: jobId } })
  expect(archive.ensureArchive.mock.calls).toEqual([[selection, true], [selection, false]])
  expect(post).toHaveBeenCalledTimes(4)
  expect(post.mock.calls.every(call => call[1] === endpoint + '/read')).toBe(true)
  expect(sent(1, endpoint + '/read')).toEqual(parentTarget)
  expect(sent(3, endpoint + '/read')).toEqual(parentTarget)
})

it.each(['HTTP', 'Ajax'])('reads and updates the saved layout after a parent %s 404', async (kind) => {
  function missingParent() {
    respond(receipt)
    post.mockResolvedValueOnce(kind === 'HTTP' ? new Response(null, { status: 404 }) : Response.json({ code: 404 }))
  }
  missingParent()
  expect(balloonPlans.parse(await invoke(read))).toEqual({ current: receipt, parent: null, parentUnavailable: true })
  const moved = { ...receipt, rows: changed({ center: [-25, 30], locked: true }) }
  const updated = { ...moved, revision: 2 }
  missingParent()
  respond(updated)
  await expect(invoke(save(moved))).resolves.toEqual(updated)
  expect(archive.ensureArchive.mock.calls).toEqual([[selection, true], [selection, false]])
  expect(sent(4, endpoint)).toEqual({ ...moved, requestId })
  for (const rows of [changed({ number: 90 }), changed({ retired: false }, true)]) {
    missingParent()
    await expect(invoke({ ...save(receipt), rows })).rejects.toThrow('编号或版本')
  }
  expect(post.mock.calls.filter(call => call[1] === endpoint)).toHaveLength(1)
})

it('replays a lost first receipt from the saved version even after its parent disappears', async () => {
  respond(receipt)
  post.mockResolvedValueOnce(Response.json({ code: 404 }))
  respond(receipt)
  await expect(invoke(save())).resolves.toEqual(receipt)
  expect(sent(2, endpoint)).toEqual({ ...proposal, requestId })
})

it('keeps parent permission, service and receipt failures visible even for a saved version', async () => {
  respond(receipt)
  post.mockResolvedValueOnce(Response.json({ code: 403 }))
  await expect(invoke(read)).rejects.toThrow('权限')
  respond(receipt)
  post.mockResolvedValueOnce(new Response(null, { status: 503 }))
  await expect(invoke(save(receipt))).rejects.toThrow('暂不可用')
  respond(receipt, receipt)
  await expect(invoke(save(receipt))).rejects.toThrow('不符')
  expect(post.mock.calls.every(call => call[1] === endpoint + '/read')).toBe(true)
})

it('never writes an empty save even though an empty initial read is valid', async () => {
  respond(empty, parent)
  await expect(invoke(save(empty))).rejects.toThrow()
  expect(post.mock.calls.some(call => call[1] === endpoint)).toBe(false)
})

it('binds the read receipt to the exact operation, mode, version and empty-plan convention', async () => {
  for (const invalid of [
    parent, { ...empty, mode: 'group' }, { ...empty, operation: '粗加工' },
    { ...empty, revision: 1 }, { ...receipt, revision: 0 }, { ...receipt, rows: changed({ number: 0 }) },
  ]) {
    respond(invalid)
    await expect(invoke(read)).rejects.toThrow('不符')
  }
  respond(empty, receipt)
  await expect(invoke(read)).rejects.toThrow('不符')
  expect(post.mock.calls.every(call => call[1] === endpoint + '/read')).toBe(true)
})

it('rejects a stale saved signature on reopen, update and exact replay before writing', async () => {
  const expired = { ...receipt, rows: changed({ signature: 'v1-0000000000000000' }) }
  for (const input of [read, save(receipt), save({ ...expired, revision: 0 })]) {
    respond(expired, parent)
    await expect(invoke(input)).rejects.toThrow('编号或版本')
  }
  expect(post.mock.calls.every(call => call[1] === endpoint + '/read')).toBe(true)
})

it('saves the inherited numbers, new thickness, unplaced draft and retired rows without sending local data', async () => {
  expect(proposal.rows.filter(row => row.retired).map(row => row.number)).toEqual([4, 6])
  expect(proposal.rows.find(row => row.key.includes('thickness'))?.number).toBe(8)
  expect(proposal.rows[0]).toMatchObject({ center: null, locked: false })
  respond(empty, parent, receipt)
  await expect(invoke(save())).resolves.toEqual(receipt)
  expect(archive.ensureArchive).toHaveBeenCalledWith(selection, false)
  expect(sent(2, endpoint)).toEqual({ ...proposal, requestId })
  const moved = { ...receipt, rows: changed({ center: [-25, -0], locked: true }) }
  const updated = { ...moved, revision: 2, rows: changed({ center: [-25, 0], locked: true }) }
  const nextId = '98ee6b29-f5e7-48bb-b97a-a2a641a2d306'
  const laterParent = { ...parent, revision: 4, rows: parent.rows.map(row => ({ ...row, number: row.number + 100 })) }
  respond(receipt, laterParent, updated)
  await expect(invoke({ ...save(moved), requestId: nextId })).resolves.toEqual(updated)
  expect(sent(5, endpoint)).toEqual({ ...moved, rows: updated.rows, requestId: nextId })
  respond(updated, laterParent)
  await expect(invoke(read)).resolves.toEqual({ current: updated, parent: laterParent })
})

it('refuses missing, extra, renumbered, re-signed and tampered retired rows before writing', async () => {
  for (const rows of [
    proposal.rows.slice(1), proposal.rows.filter(row => !row.retired),
    [...proposal.rows, { key: 'orphan', number: 80, signature: 'x', center: null, locked: false, retired: false }],
    changed({ key: 'foreign' }), changed({ signature: 'stale' }), changed({ number: 90 }), changed({ retired: true }),
    changed({ retired: false }, true), changed({ center: [42, 20] }, true), changed({ signature: 'foreign' }, true),
  ]) {
    respond(empty, parent)
    await expect(invoke({ ...save(), rows })).rejects.toThrow('编号或版本')
  }
  expect(post.mock.calls.every(call => call[1] === endpoint + '/read')).toBe(true)
})

it('replays the exact request after a lost save response and rejects changed or superseded layouts', async () => {
  respond(empty, parent)
  post.mockRejectedValueOnce(new TypeError('offline'))
  await expect(invoke(save())).rejects.toThrow('无法连接')
  respond(receipt, parent, receipt)
  await expect(invoke(save())).resolves.toEqual(receipt)
  expect(sent(2, endpoint)).toEqual({ ...proposal, requestId })
  expect(sent(5, endpoint)).toEqual(sent(2, endpoint))
  for (const current of [{ ...receipt, rows: changed({ center: [10, 20] }) }, { ...receipt, revision: 2 }]) {
    respond(current, parent)
    await expect(invoke(save())).rejects.toThrow('编号或版本')
  }
  expect(post.mock.calls.filter(call => call[1] === endpoint)).toHaveLength(2)
})

it('checks the returned target, exact layout and one-step revision after every save', async () => {
  for (const wrong of [parent, { ...receipt, operation: '其他' }, { ...receipt, mode: 'group' }]) {
    respond(empty, parent, wrong)
    await expect(invoke(save())).rejects.toThrow('不符')
  }
  for (const wrong of [
    { ...receipt, revision: 2 }, { ...receipt, rows: receipt.rows.toReversed() },
    ...[changed({ number: 91 }), changed({ key: 'other' }), changed({ signature: 'other' }),
      changed({ center: [0, 10] }), changed({ locked: false }, true), changed({ retired: false }, true),
    ].map(rows => ({ ...receipt, rows })),
  ]) {
    respond(empty, parent, wrong)
    await expect(invoke(save())).rejects.toThrow('回执')
  }
})

it.each([
  [400, '工序'], [401, '授权'], [403, '权限'], [404, '归档'], [409, '重新读取'], [503, '暂不可用'],
] as const)('maps HTTP and Ajax errors %i on read and save without retrying a write', async (status, message) => {
  post.mockResolvedValueOnce(new Response(null, { status }))
  await expect(invoke(read)).rejects.toThrow(message)
  respond(empty, parent)
  post.mockResolvedValueOnce(Response.json({ code: status, data: receipt, msg: 'internal error' }))
  await expect(invoke(save())).rejects.toThrow(message)
  expect(post).toHaveBeenCalledTimes(4)
  expect(archive.ensureArchive.mock.calls).toEqual([[selection, true], [selection, false]])
})

it('keeps activation errors and rejects unreadable responses and absent envelopes', async () => {
  post.mockRejectedValueOnce(new CadActivationRejected('请先激活 HALV CAD'))
  await expect(invoke(read)).rejects.toThrow('激活')
  for (const reply of [new Response('bad JSON'), Response.json({ data: receipt })]) {
    respond(empty, parent)
    post.mockResolvedValueOnce(reply)
    await expect(invoke(save())).rejects.toThrow('响应无效')
  }
})
