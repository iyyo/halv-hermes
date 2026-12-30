import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PrecisionStore } from '../src/cad-precision-store.ts'
import { flangeRebuild, type FlangeChange } from '../src/cad-precision-contract.ts'

const sessionId = 'current'
const digest = (data: string) => createHash('sha256').update(data).digest('hex')
const candidate = {
  insertPath: [], outerHandle: 'A', boreHandle: 'B',
  outerDiameter: 200, boreDiameter: 100, pitchDiameter: 150, holeDiameter: 18,
  holes: [0, 90, 180, 270].map((angleDegrees, i) => ({ handle: String(i + 1), angleDegrees })),
}
const report = { units: 4, sourceSha256: digest('original'), dimensions: [], inserts: [],
  conflictCount: 0, flangeCandidate: candidate }
let folder: string
let dwg: string
let store: PrecisionStore
let owner: string
const draw = vi.fn()
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'flange-'))
  dwg = join(folder, '原图.dwg')
  await writeFile(dwg, 'original')
  owner = 'owner'
  store = new PrecisionStore(folder, () => owner, vi.fn())
  draw.mockReset()
})
afterEach(async () => { await rm(folder, { recursive: true, force: true }) })

function capture(change: FlangeChange, overrides = {}) {
  return store.capture(sessionId, owner, { ...report, ...overrides }, dwg, undefined, undefined, change)
}

async function confirm() {
  const review = await capture({ holeCount: 6 })
  if (!review) throw new Error('Missing candidate')
  return { action: 'precision-flange-draw', jobId: review.jobId, revision: review.revision,
    sessionId, requestId: randomUUID(), confirmThrough: true, firstHandle: '2', direction: 'clockwise' }
}

it('binds changes to separate reviews and generates only the confirmed independent drawing', async () => {
  const action = await confirm()
  expect(action.jobId).toBeTruthy()
  const second = await capture({ pitchDiameter: 155 })
  expect(second?.jobId).toBeTruthy()
  expect(second?.jobId).not.toBe(action.jobId)
  const current = await confirm()
  expect(current.jobId).toBe(action.jobId)
  expect(current.revision).toBeGreaterThan(action.revision)
  await expect(store.drawFlange(action, { draw })).rejects.toThrow('法兰依据已变化')
  expect(draw).not.toHaveBeenCalled()
  expect(await store.drawFlange(current, { draw })).toEqual({ jobId: current.requestId })
  expect(draw).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ flange: {
    units: 'mm', outerDiameter: 200, boreDiameter: 100, pitchDiameter: 150, holeDiameter: 18,
    holeCount: 6, startAngleDegrees: 90, direction: 'clockwise',
  } }), sessionId, current.requestId, undefined, { retryFromReview: true })
})

it('retires obsolete confirmations even if the next target cannot be produced', async () => {
  const action = await confirm()
  await capture({ holeDiameter: 20 })
  await expect(store.drawFlange(action, { draw })).rejects.toThrow()
  await capture({ holeCount: 4 })
  expect(await store.handle({ action: 'precision-list', sessionId })).toEqual([])
  const again = await confirm()
  expect(again.revision).toBeGreaterThan(action.revision)
  await expect(store.drawFlange(action, { draw })).rejects.toThrow()
  expect(draw).not.toHaveBeenCalled()
})

it('keeps ambiguous, incomplete and impossible candidates out of drawing requests', async () => {
  for (const invalid of [{ units: 1 }, { incomplete: true }, { conflictCount: 1 }, { viewMatchesIncomplete: true },
    { flangeCandidate: { ...candidate, outerHandle: 'b' } },
    { flangeCandidate: { ...candidate, holes: candidate.holes.slice(1) } }]) {
    expect(await capture({ holeCount: 6 }, invalid)).toBeUndefined()
  }
  for (const change of [{ holeCount: 4 }, { holeDiameter: 80 }, { pitchDiameter: 96 }, { holeCount: 1000 }]) {
    expect(await capture(change)).toBeUndefined()
  }
})

it('blocks invalid choices, stale revisions, foreign sessions, account changes and replaced inputs', async () => {
  const action = await confirm()
  for (const invalid of [{ sessionId: 'other' }, { revision: 2 }, { direction: undefined }, { firstHandle: 'B' },
    { firstHandle: undefined }, { confirmThrough: false }, { holeCount: 8 }]) {
    await expect(store.drawFlange({ ...action, ...invalid }, { draw })).rejects.toThrow()
  }
  owner = 'other'
  await expect(store.drawFlange(action, { draw })).rejects.toThrow()
  owner = 'owner'
  await writeFile(dwg, 'changed')
  await expect(store.drawFlange(action, { draw })).rejects.toThrow()
  expect(draw).not.toHaveBeenCalled()
})

const inner = { pitchDiameter: 110, holeDiameter: 6,
  holes: [0, 120, 240].map((angleDegrees, i) => ({ handle: String(i + 5), angleDegrees })) }
const rings = { ...candidate, additionalGroups: [inner] }
const multi = { ...report, flangeCandidate: undefined, flangeGroups: rings }
const selections = [{ firstHandle: '2', direction: 'clockwise' }, { firstHandle: '6', direction: 'counterclockwise' }]

it('补厚度仅对确认过的均布通孔端视图生效，拒绝额外改孔或指定孔组', async () => {
  const change = { thickness: 22.5 }
  for (const invalid of [{ thickness: 0 }, { thickness: 1.123456789 }, { ...change, holeCount: 8 }]) {
    expect(await capture(invalid)).toBeUndefined()
  }
  expect(await store.capture(sessionId, owner, multi, dwg, undefined, undefined, change, 1, 'G2')).toBeUndefined()
  const review = await capture(change)
  expect(review?.rebuild?.change).toEqual(change)
  const action = { action: 'precision-flange-draw', jobId: review?.jobId, revision: review?.revision, sessionId,
    requestId: randomUUID(), confirmThrough: true, ...selections[0] }
  await expect(store.drawFlange({ ...action, thickness: 25 }, { draw })).rejects.toThrow()
  await store.drawFlange(action, { draw })
  expect(JSON.parse(String(draw.mock.calls[0]?.[0]))).toEqual({ flange: {
    units: 'mm', outerDiameter: 200, boreDiameter: 100, pitchDiameter: 150, holeDiameter: 18,
    holeCount: 4, startAngleDegrees: 90, direction: 'clockwise', thickness: 22.5,
  } })
})

it('全剖沿原图 G1 首孔剖切，逐组核对方向，厚度作用于整件', async () => {
  const source = { ...multi, flangeGroups: { ...rings, sourceOrder: [2, 1] } }
  const review = await capture({ thickness: 25 }, source)
  const action = { action: 'precision-flange-draw', sessionId, jobId: review?.jobId, revision: review?.revision,
    requestId: randomUUID(), confirmThrough: true, selections: [...selections].reverse() }
  for (const invalid of [{ targetIndex: 0 }, { targetIndex: 1 }, { selections }, { confirmThrough: false }]) {
    await expect(store.drawFlange({ ...action, ...invalid }, { draw })).rejects.toThrow()
  }
  expect(draw).not.toHaveBeenCalled()
  await store.drawFlange(action, { draw })
  expect(draw.mock.calls[0]?.[4]).toEqual({ retryFromReview: true })
  expect(JSON.parse(String(draw.mock.calls[0]?.[0]))).toEqual({ flange: {
    units: 'mm', outerDiameter: 200, boreDiameter: 100, thickness: 25,
    pitchDiameter: 110, holeCount: 3, holeDiameter: 6, startAngleDegrees: 120, direction: 'counterclockwise',
    additionalGroups: [{ id: 'g2', pitchDiameter: 150, holeCount: 4, holeDiameter: 18,
      startAngleDegrees: 90, direction: 'clockwise' }],
  } })
})

it.each([false, true])('仅缺厚度的全剖请求允许确认时补齐厚度，多组 %s', async (multiple) => {
  const source = multiple ? multi : report
  const review = await capture({ fullSection: true }, source)
  expect(review?.rebuild?.change).toEqual({ fullSection: true })
  const action = { action: 'precision-flange-draw', sessionId, jobId: review?.jobId, revision: review?.revision,
    requestId: randomUUID(), confirmThrough: true, ...(multiple ? { selections } : selections[0]) }
  for (const thickness of [undefined, null, 0, -1, 1.123456789, 1e7, '20']) {
    await expect(store.drawFlange({ ...action, thickness }, { draw })).rejects.toThrow()
  }
  await expect(store.drawFlange({ ...action, thickness: 20, targetIndex: 0 }, { draw })).rejects.toThrow()
  expect(draw).not.toHaveBeenCalled()
  await store.drawFlange({ ...action, thickness: 20 }, { draw })
  const input: unknown = JSON.parse(String(draw.mock.calls[0]?.[0]))
  expect(input).toMatchObject({ flange: { thickness: 20, holeCount: 4, startAngleDegrees: 90 } })
  expect(input).not.toHaveProperty('flange.fullSection')
  if (multiple) expect(input).toMatchObject({ flange: { additionalGroups: [{ holeCount: 3, startAngleDegrees: 120 }] } })
})

it('accepts verified first holes only as a complete set bound to each physical ring', () => {
  const valid = (source: unknown) => flangeRebuild.safeParse({ candidate: source, change: { holeCount: 5 } }).success
  const outerGroup = { ...candidate, verifiedSelection: selections[0] }
  const innerGroup = { ...inner, verifiedSelection: selections[1] }
  const verified = { ...outerGroup, additionalGroups: [innerGroup] }
  expect(valid(rings)).toBe(true)
  expect(valid(verified)).toBe(true)
  expect(valid(outerGroup)).toBe(true)
  expect(valid({ ...outerGroup, insertPath: ['F1'] })).toBe(false)
  expect(valid({ ...outerGroup, verifiedSelection: selections[1] })).toBe(false)
  expect(valid({ ...candidate, additionalGroups: [innerGroup] })).toBe(false)
  expect(valid({ ...outerGroup, additionalGroups: [inner] })).toBe(false)
  for (const verifiedSelection of [null, {}, { firstHandle: '2' }, { direction: 'clockwise' },
    { firstHandle: '2', direction: 'cw' }, { ...selections[0], extra: true },
    { ...selections[0], firstHandle: 'A' }, { ...selections[0], firstHandle: 'FF' }, selections[1]]) {
    expect(valid({ ...verified, verifiedSelection })).toBe(false)
  }
  expect(valid({ ...verified, additionalGroups: [{ ...inner, verifiedSelection: selections[0] }] })).toBe(false)
})

async function confirmRings(change: FlangeChange, target?: string) {
  const review = await store.capture(sessionId, owner, multi, dwg, undefined, undefined, change, 1, target)
  if (!review?.rebuild) throw new Error('Missing rings')
  expect(review.rebuild.target).toBe(target)
  return { action: 'precision-flange-draw', jobId: review.jobId, revision: review.revision, sessionId,
    requestId: randomUUID(), confirmThrough: true, targetIndex: 1, selections }
}

it('requires an explicit group and every source selection, preserving the untouched ring', async () => {
  const action = await confirmRings({ holeCount: 6 }, 'G2')
  for (const invalid of [{ targetIndex: undefined }, { targetIndex: 2 }, { selections: selections.slice(1) },
    { selections: [...selections].reverse() }, { firstHandle: '1' }, { confirmThrough: false },
    { targetIndex: undefined, selections: undefined, firstHandle: '1', direction: 'clockwise' }]) {
    await expect(store.drawFlange({ ...action, ...invalid }, { draw })).rejects.toThrow()
  }
  expect(draw).not.toHaveBeenCalled()
  await store.drawFlange(action, { draw })
  expect(draw).toHaveBeenCalledExactlyOnceWith(expect.any(String), sessionId, action.requestId, undefined,
    { retryFromReview: true, reviewOrigin: store.uploadOrigin(sessionId, report.sourceSha256, 1), focusGroupId: 'g2' })
  const input: unknown = JSON.parse(String(draw.mock.calls[0]?.[0]))
  expect(input).toEqual({ flange: {
    units: 'mm', outerDiameter: 200, boreDiameter: 100, pitchDiameter: 150, holeDiameter: 18,
    holeCount: 4, startAngleDegrees: 90, direction: 'clockwise',
    additionalGroups: [{ holeCount: 6, startAngleDegrees: 120, direction: 'counterclockwise',
      holeDiameter: 6, pitchDiameter: 110, id: 'g2' }],
  } })
})

it('does not infer the physical ring from the textual group number', async () => {
  const action = await confirmRings({ pitchDiameter: 160 }, '第2组')
  await store.drawFlange({ ...action, targetIndex: 0 }, { draw })
  expect(draw.mock.calls[0]?.[4]).not.toHaveProperty('focusGroupId')
  const request: unknown = draw.mock.calls[0]?.[0]
  expect(JSON.parse(String(request))).toMatchObject({ flange: {
    pitchDiameter: 160, holeCount: 4, additionalGroups: [{ pitchDiameter: 110, holeCount: 3, holeDiameter: 6 }],
  } })
})

it('rejects cross-ring collisions, invalid targets and ambiguous source layouts', async () => {
  const collision = await confirmRings({ pitchDiameter: 145 })
  await expect(store.drawFlange(collision, { draw })).rejects.toThrow(/相切|重叠/u)
  const unchanged = await confirmRings({ holeDiameter: 6 })
  await expect(store.drawFlange(unchanged, { draw })).rejects.toThrow('一致')
  expect(draw).not.toHaveBeenCalled()
  for (const input of [{ flangeGroups: rings }, { flangeCandidate: rings }, { ...multi, flangeGroups: candidate },
    { ...multi, flangeGroups: { ...rings, additionalGroups: [{ ...inner, pitchDiameter: 180 }] } },
    { ...multi, flangeGroups: { ...rings, additionalGroups: [{ ...inner, holes: candidate.holes }] } }]) {
    expect(await capture({ holeCount: 6 }, input)).toBeUndefined()
  }
  expect(await store.capture(sessionId, owner, report, dwg, undefined, undefined, { holeCount: 6 }, 1, 'G2')).toBeUndefined()
})

it('keeps G1 and G2 bound to the original holes when G2 becomes the outermost ring', async () => {
  const review = await capture({ holeCount: 5 }, { ...multi, flangeGroups: { ...rings, sourceOrder: [2, 1] } })
  if (!review?.rebuild) throw new Error('Missing reversed rings')
  await store.drawFlange({ action: 'precision-flange-draw', jobId: review.jobId, revision: review.revision,
    sessionId, requestId: randomUUID(), confirmThrough: true, targetIndex: 1,
    selections: [...selections].reverse() }, { draw })
  expect(draw.mock.calls[0]?.[4]).toEqual({ retryFromReview: true, focusGroupId: 'g2' })
  expect(JSON.parse(String(draw.mock.calls[0]?.[0]))).toMatchObject({ flange: {
    pitchDiameter: 110, holeCount: 3, startAngleDegrees: 120, direction: 'counterclockwise',
    additionalGroups: [{ id: 'g2', pitchDiameter: 150, holeCount: 5, startAngleDegrees: 90, direction: 'clockwise' }],
  } })
})

it('focuses the manually confirmed third group even when the upload mentions G2', async () => {
  const middle = { ...inner, pitchDiameter: 124, holes: inner.holes.map(hole => ({ ...hole, handle: 'A' + hole.handle })) }
  const source = { ...multi, flangeGroups: { ...rings, additionalGroups: [middle, inner] } }
  const review = await store.capture(sessionId, owner, source, dwg, undefined, undefined, { holeCount: 5 }, 1, 'G2')
  if (!review?.rebuild) throw new Error('Missing three groups')
  const action = { action: 'precision-flange-draw', jobId: review.jobId, revision: review.revision, sessionId,
    requestId: randomUUID(), confirmThrough: true, targetIndex: 2,
    selections: [selections[0], { firstHandle: 'A5', direction: 'clockwise' }, selections[1]] }
  await expect(store.drawFlange({ ...action, focusGroupId: 'g2' }, { draw })).rejects.toThrow()
  await store.drawFlange(action, { draw })
  expect(draw).toHaveBeenCalledExactlyOnceWith(expect.any(String), sessionId, action.requestId, undefined,
    expect.objectContaining({ focusGroupId: 'g3' }))
})

it('rejects incomplete or ambiguous original group numbering', async () => {
  for (const sourceOrder of [[2], [1, 1], [2, 3], [0, 1], [2, 1, 3]]) {
    expect(await capture({ holeCount: 5 }, { ...multi, flangeGroups: { ...rings, sourceOrder } })).toBeUndefined()
  }
})

it('checks the stored candidate against its original review identity', async () => {
  const action = await confirm()
  const path = join(folder, digest(JSON.stringify([owner, sessionId])), action.jobId + '.json')
  const record = await readFile(path, 'utf8')
  await writeFile(path, record.replace('"holeCount":6', '"holeCount":8'))
  await expect(store.drawFlange(action, { draw })).rejects.toThrow('尺寸依据已变化')
  expect(draw).not.toHaveBeenCalled()
})
