import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { drawingInputHash } from '../src/cad-drawing-replay.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, flangeVersion } from '../src/cad-flange-manifest.ts'
import { createLocalCadChannel, parseLocalDrawing } from '../src/cad-local-drawing.ts'
import type { MatchFlange } from '../src/cad-local-queries.ts'
import { CadLocalResultStore } from '../src/cad-local-result-store.ts'
import { PrecisionStore } from '../src/cad-precision-store.ts'
import type { UploadReview } from '../src/cad-upload-review.ts'

vi.mock('../src/cad-request-log.ts', () => ({ logCadRequest: vi.fn() }))
const digest = 'b'.repeat(64)
const original = {
  jobId: randomUUID(),
  flange: { drawingId: randomUUID(), recipe: {
    units: 'mm', outerDiameter: 200, boreDiameter: 100, holeCount: 4, holeDiameter: 18,
    pitchDiameter: 150, startAngleDegrees: 0, direction: 'counterclockwise',
  } },
} as const

async function query(match?: MatchFlange, input = digest, sessionId = 'original', owner = () => 'one', review?: UploadReview) {
  const progress = vi.fn()
  const complete = vi.fn()
  const operation = review ? 'review-parent' : 'match-flange'
  const channel = createLocalCadChannel('', '', progress, complete, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, owner, undefined, match, review)
  const requestId = randomUUID()
  const response = await new Promise((resolve) => {
    const receive = channel.attach({ connected: true, send(message) { resolve(message); return true }, kill: vi.fn() },
      { fail: vi.fn(), stopping: () => false })
    expect(receive({ type: 'halv-cad-local', operation, sessionId, requestId, input })).toBe(true)
  })
  expect(response).toMatchObject({ type: 'halv-cad-local', requestId })
  expect(progress).not.toHaveBeenCalled()
  expect(complete).not.toHaveBeenCalled()
  return response
}

it('only returns the selected flange and version to the requesting host', async () => {
  const match = vi.fn().mockResolvedValue({ ...original, dwgPath: 'private' })
  expect(await query(match)).toMatchObject({ value: JSON.stringify(original) })
  expect(match).toHaveBeenCalledExactlyOnceWith('original', digest)
})

it('rejects missing sessions, invalid digests and unavailable lookups before drawing', async () => {
  const match = vi.fn()
  expect(await query(match, digest, '')).toMatchObject({ value: 'null' })
  expect(await query(match, 'sha256:' + digest)).toMatchObject({ value: 'null' })
  expect(await query()).toMatchObject({ value: 'null' })
  expect(match).not.toHaveBeenCalled()
})

it('withholds the result on account change or storage failure', async () => {
  let account = 'one'
  const match = () => {
    account = 'two'
    return Promise.resolve(original)
  }
  expect(await query(match, digest, 'original', () => account)).toMatchObject({ error: '账号已切换，请重新上传原图。' })
  expect(await query(vi.fn().mockRejectedValue(Error('private')))).toMatchObject({ error: '原图版本核对失败，请重新上传原图。' })
})

const session = 'original'
const turn = 7
const pdfDigest = 'c'.repeat(64)
const paired = { digest, turn, pdfDigest }
const rejected = { error: '原图版本核对失败，请重新上传原图。' }
const hash = (data: string) => createHash('sha256').update(data).digest('hex')

async function reviewQuery(parent: NonNullable<UploadReview['parent']>, source: object) {
  const match = vi.fn()
  const history = { read: vi.fn() }
  const progress = vi.fn()
  const reply = await query(match, JSON.stringify(source), session, undefined, { parent, history, progress })
  expect(match).not.toHaveBeenCalled()
  expect(history.read).not.toHaveBeenCalled()
  expect(progress).not.toHaveBeenCalled()
  return reply
}

function expectParent(reply: unknown) {
  if (!reply || typeof reply !== 'object' || !('value' in reply) || typeof reply.value !== 'string') {
    throw new Error('未收到父版查询结果')
  }
  expect(JSON.parse(reply.value)).toEqual(original)
}

/** Persist a verified panel result, then resolve it through the same origin lookup as main. */
async function panelParent(withPdf: boolean) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'halv-review-parent-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const precision = new PrecisionStore(join(root, 'reviews'), () => 'one', vi.fn())
  const results = new CadLocalResultStore(join(root, 'results'), root)
  const reviewOrigin = withPdf ? precision.uploadOrigin(session, digest, turn, pdfDigest)
    : precision.uploadOrigin(session, digest, turn)
  const folder = await mkdtemp(join(root, 'HALV-CAD-'))
  const dwgPath = join(folder, '法兰.dwg')
  const bytes = 'AC1032'.padEnd(1200)
  const { jobId } = original
  const flange = flangeVersion.parse(original.flange)
  const drawing = parseLocalDrawing(JSON.stringify(flangeManifest(flange)))
  const dimensions = drawing.entities.flatMap((item, index) => {
    if (item.type !== 'linear_dimension' && item.type !== 'angular_dimension') return []
    return [{ dimensionId: item.id, value: item.expected, handle: (index + 1).toString(16), anchor: item.base }]
  })
  const sheet = JSON.stringify({
    versionId: jobId, flange, drawing, inspection: flangeInspection(jobId, flange, drawing),
    cadReadback: { schemaVersion: 1, dwgSha256: hash(bytes), dimensions },
  })
  await writeFile(dwgPath, bytes)
  await writeFile(join(folder, '图纸特性.json'), sheet)
  await results.save(session, { jobId, flange, dwgPath, reviewOrigin, summary: '已回读',
    featureHash: hash(sheet), inputHash: drawingInputHash(drawing, { flange }) })
  return vi.fn<NonNullable<UploadReview['parent']>>((id, cad, uploadTurn, pdf) =>
    results.reviewParent(id, precision.uploadOrigin(id, cad, uploadTurn, pdf)))
}

async function expectIsolated(parent: NonNullable<UploadReview['parent']>, source: object) {
  const reply = await reviewQuery(parent, source)
  expect(reply).toMatchObject(rejected)
  expect(reply).not.toHaveProperty('value')
}

it('旧单图父版仅匹配原轮次和 CAD 摘要，附加 PDF 时拒绝命中', async () => {
  const parent = await panelParent(false)
  expectParent(await reviewQuery(parent, { digest, turn }))
  await expectIsolated(parent, { digest, turn: turn - 1 })
  await expectIsolated(parent, { digest: 'a'.repeat(64), turn })
  await expectIsolated(parent, paired)
})

it('旧单图查询只向父版回调传递会话、CAD 摘要与轮次三个参数', async () => {
  const parent = vi.fn().mockResolvedValue(original)
  expectParent(await reviewQuery(parent, { digest, turn }))
  expect(parent).toHaveBeenCalledExactlyOnceWith(session, digest, turn)
})

it('配套查询传四参数，隔离错误轮次、错误 CAD 或 PDF 摘要及缺失 PDF', async () => {
  const parent = await panelParent(true)
  expectParent(await reviewQuery(parent, paired))
  expect(parent).toHaveBeenCalledExactlyOnceWith(session, digest, turn, pdfDigest)
  await expectIsolated(parent, { ...paired, turn: turn - 1 })
  await expectIsolated(parent, { ...paired, digest: 'a'.repeat(64) })
  await expectIsolated(parent, { ...paired, pdfDigest: 'd'.repeat(64) })
  await expectIsolated(parent, { digest, turn })
})

it.each([
  { ...paired, pdfDigest: digest }, { ...paired, pdfDigest: 'sha256:' + pdfDigest },
  { ...paired, pdfDigest: pdfDigest.slice(1) }, { ...paired, digest: 'bad' },
  { ...paired, turn: -1 }, { ...paired, turn: 1.5 }, { ...paired, path: 'private.pdf' },
])('非法配套来源在查询父版前拒绝 %#', async (source) => {
  const parent = vi.fn()
  await expectIsolated(parent, source)
  expect(parent).not.toHaveBeenCalled()
})
