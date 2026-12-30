import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { createLocalCadChannel } from '../src/cad-local-drawing.ts'
import { reviewUploadedDwg } from '../src/cad-local-precision.ts'
import { PrecisionStore } from '../src/cad-precision-store.ts'

vi.mock(import('../src/cad-local-precision.ts'), async original => ({
  ...await original(), reviewUploadedDwg: vi.fn(),
}))
vi.mock('../src/cad-request-log.ts', () => ({ logCadRequest: vi.fn() }))
const digest = 'ab'.repeat(32)
const sessionId = 'current'
const file = { id: 'sha256:' + digest, name: '原图.DWG', path: join(tmpdir(), 'private', '原图.DWG'), turn: 1 }
const summary = { panel: 'views', dimensions: 0, conflicts: 0, pending: 0, views: 3, incomplete: false } as const
const owner = vi.fn(() => 'one')
const store = new PrecisionStore(tmpdir(), owner, vi.fn())
const progress = vi.fn()
const write = vi.fn()
const read = vi.fn(async (_sessionId: string) => ({ uploads: [file], drawings: [] }))

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(reviewUploadedDwg).mockResolvedValue(summary)
})

function start(input = digest) {
  const requestId = randomUUID()
  const channel = createLocalCadChannel(tmpdir(), 'script', write, write, write, undefined, undefined, undefined,
    undefined, write, undefined, owner, store, undefined, { history: { read }, progress })
  const response = Promise.withResolvers<unknown>()
  const receive = channel.attach({ connected: true, send(value) { response.resolve(value); return true }, kill: vi.fn() },
    { fail: vi.fn(), stopping: () => false })
  expect(receive({ type: 'halv-cad-local', operation: 'review-upload', sessionId, requestId, input })).toBe(true)
  return { result: response.promise, receive, requestId }
}

it('reads only the committed DWG with matching digest and returns the summary without a path', async () => {
  read.mockResolvedValueOnce({ uploads: [file, { ...file, id: 'sha256:' + '0'.repeat(64), turn: 2 }], drawings: [] })
  const { result, requestId, receive } = start()
  receive({ type: 'halv-maiyulao-cancel', requestId })
  receive({ type: 'halv-cad-review-cancel', requestId: randomUUID() })
  expect(await result).toEqual({ type: 'halv-cad-local', requestId, value: JSON.stringify(summary) })
  expect(read).toHaveBeenCalledExactlyOnceWith(sessionId)
  expect(reviewUploadedDwg).toHaveBeenCalledExactlyOnceWith('script', file.path, digest, sessionId, 'one', store,
    expect.any(AbortSignal), undefined, file.turn, undefined)
  expect(progress.mock.calls).toEqual([[sessionId, requestId, true], [sessionId, requestId, false]])
  expect(write).not.toHaveBeenCalled()
})

it('reads the exact CAD and PDF from one turn in either attachment order', async () => {
  const pdfDigest = 'bc'.repeat(32)
  const pdf = { turn: file.turn, name: '核对.PDF', id: 'sha256:' + pdfDigest, path: join(tmpdir(), '核对.PDF') }
  const input = JSON.stringify({ digest, pdfDigest })
  for (const uploads of [[file], [file, { ...pdf, turn: 2 }], [file, pdf, pdf], [file, { ...pdf, name: '别名.pdf' }],
    [file, { ...pdf, name: '伪装.dwg', path: join(tmpdir(), '伪装.dwg') }]]) {
    read.mockResolvedValueOnce({ uploads, drawings: [] })
    expect(await start(input).result).toHaveProperty('error')
  }
  expect(await start(JSON.stringify({ digest, pdfDigest, change: { holeCount: 8 } })).result).toHaveProperty('error')
  expect(await start(JSON.stringify({ digest, pdfDigest: digest })).result).toHaveProperty('error')
  expect(reviewUploadedDwg).not.toHaveBeenCalled()
  for (const uploads of [[pdf, file], [file, pdf]]) {
    read.mockResolvedValueOnce({ uploads, drawings: [] })
    expect(await start(input).result).toHaveProperty('value', JSON.stringify(summary))
    expect(reviewUploadedDwg).toHaveBeenLastCalledWith('script', file.path, digest, sessionId, 'one', store,
      expect.any(AbortSignal), undefined, file.turn, undefined, { path: pdf.path, digest: pdfDigest })
  }
  expect(write).not.toHaveBeenCalled()
})

it('binds a DXF edit to its committed file and turn', async () => {
  const dxf = { ...file, path: join(tmpdir(), '图纸.DxF'), name: '图纸.DxF', turn: 4 }
  read.mockResolvedValueOnce({ uploads: [dxf], drawings: [] })
  const change = { holeCount: 8 }
  expect(await start(JSON.stringify({ digest, change, target: 'G2' })).result).toHaveProperty('value')
  expect(reviewUploadedDwg).toHaveBeenCalledExactlyOnceWith('script', dxf.path, digest, sessionId, 'one', store,
    expect.any(AbortSignal), change, dxf.turn, 'G2')
})

it('binds one explicit edit to the attachment and rejects combined changes and extra paths', async () => {
  const change = { holeCount: 6 }
  for (const input of [{ digest, change, path: file.path }, { digest, change: { ...change, pitchDiameter: 150 } }]) {
    expect(await start(JSON.stringify(input)).result).toHaveProperty('error')
  }
  expect(read).not.toHaveBeenCalled()
  expect(await start(JSON.stringify({ digest, change })).result).toHaveProperty('value')
  expect(reviewUploadedDwg).toHaveBeenCalledExactlyOnceWith('script', file.path, digest, sessionId, 'one', store,
    expect.any(AbortSignal), change, file.turn, undefined)
})

it('rejects caller paths, absent session files, wrong suffixes and mismatched aliases before parsing', async () => {
  expect(await start(file.path).result).toHaveProperty('error')
  expect(read).not.toHaveBeenCalled()
  for (const uploads of [[], [{ ...file, path: file.path + '.pdf' }], [{ ...file, name: '其他.dwg' }]]) {
    read.mockResolvedValueOnce({ uploads, drawings: [] })
    expect(await start().result).toHaveProperty('error')
  }
  expect(reviewUploadedDwg).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
})

it('cancels the pending history lookup and closes the reading indicator', async () => {
  const { result, requestId, receive } = start()
  receive({ type: 'halv-cad-review-cancel', requestId })
  expect(await result).toHaveProperty('error')
  expect(reviewUploadedDwg).not.toHaveBeenCalled()
  expect(progress).toHaveBeenLastCalledWith(sessionId, requestId, false)
})

it('discards late results after an account switch and sanitizes reader errors', async () => {
  owner.mockReturnValueOnce('one').mockReturnValueOnce('one').mockReturnValueOnce('two')
  expect(await start().result).toHaveProperty('error')
  expect(reviewUploadedDwg).not.toHaveBeenCalled()
  vi.mocked(reviewUploadedDwg).mockRejectedValueOnce(new Error(file.path))
  const failure = await start().result
  expect(failure).toHaveProperty('error')
  expect(JSON.stringify(failure)).not.toContain('private')
})
