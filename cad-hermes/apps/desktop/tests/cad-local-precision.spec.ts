import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createLocalCadChannel } from '../src/cad-local-drawing.ts'
import { inspectLocalDwg } from '../src/cad-local-inspect.ts'
import type { CadPicker } from '../src/maiyulao-cad.ts'

const run = vi.hoisted(() => vi.fn<() => Promise<{ stdout: string }>>())
vi.mock('node:child_process', () => ({
  execFile: Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: run }),
}))
vi.mock('../src/cad-local-inspect.ts', () => ({ inspectLocalDwg: vi.fn() }))
vi.mock('../src/cad-request-log.ts', () => ({ logCadRequest: vi.fn() }))

const root = join(tmpdir(), 'private drawings')
const dwg = join(root, '阀体.DWG')
const dxf = join(root, '法兰.DxF')
const pdf = join(root, '参考.Pdf')
const python = join(root, 'python.exe')
const reader = join(root, 'cad_dwg_precision.py')
const dwgread = join(root, 'dwgread.exe')
const metadata = { file: '阀体.DWG', modelEntities: 8, dimensions: [{ handle: 'A' }] }
const review = { sourceSha256: 'Ab01'.repeat(16), units: 4, dimensions: [{ labels: [] }], conflictCount: 0, pdfCandidates: [] }
const choose = vi.fn(async () => dwg)

beforeEach(() => {
  vi.stubEnv('HALV_CAD_PYTHON', python)
  vi.stubEnv('HALV_CAD_DWGREAD', dwgread)
  vi.mocked(inspectLocalDwg).mockResolvedValue(JSON.stringify(metadata))
  run.mockResolvedValue({ stdout: JSON.stringify(review) })
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

function request(pick?: CadPicker, operation = 'inspect', folder = root) {
  const channel = createLocalCadChannel(folder, join(root, 'deliver_drawing.py'), vi.fn(), vi.fn(),
    choose, undefined, undefined, undefined, undefined, pick)
  return new Promise<unknown>((resolve) => {
    const receive = channel.attach({ connected: true, send(message) { resolve(message); return true }, kill: vi.fn() },
      { fail: vi.fn(), stopping: () => false })
    receive({ type: 'halv-cad-local', operation, requestId: randomUUID() })
  })
}

it('orders the selected DWG and PDF and preserves both readers’ dimensions', async () => {
  const pick = vi.fn(async () => [pdf, dwg])
  expect(await request(pick)).toMatchObject({ value: JSON.stringify({ ...metadata, precisionReview: review }) })
  expect(pick).toHaveBeenCalledExactlyOnceWith(expect.any(String), true, ['dwg', 'dxf', 'pdf'])
  expect(choose).not.toHaveBeenCalled()
  expect(inspectLocalDwg).toHaveBeenCalledExactlyOnceWith(dwg)
  expect(run.mock.calls[0]).toMatchObject([python, [reader, dwg, pdf], {
    timeout: 90_000, windowsHide: true, env: { HALV_CAD_DWGREAD: dwgread },
  }])
})

it('reads a DXF directly with optional PDF without starting AutoCAD', async () => {
  const expected = { value: JSON.stringify({ file: '法兰.DxF', precisionReview: review }) }
  expect(await request(async () => [pdf, dxf])).toMatchObject(expected)
  expect(run).toHaveBeenCalledWith(python, [reader, dxf, pdf], expect.anything())
  choose.mockResolvedValueOnce(dxf)
  expect(await request()).toMatchObject(expected)
  expect(choose).toHaveBeenCalledWith(true)
  expect(run).toHaveBeenCalledWith(python, [reader, dxf], expect.anything())
  expect(inspectLocalDwg).not.toHaveBeenCalled()
})

it('reports a broken DXF without returning a partial success or a local path', async () => {
  run.mockRejectedValueOnce(new Error(dxf))
  expect(await request(async () => [dxf])).toHaveProperty('error', 'DXF 精度读图失败，请检查原图是否完整。')
})

it('uses the legacy chooser and returns Python evidence when AutoCAD is unavailable', async () => {
  vi.mocked(inspectLocalDwg).mockRejectedValueOnce(new Error(dwg))
  expect(await request()).toMatchObject({ value: JSON.stringify({ file: metadata.file, precisionReview: review }) })
  expect(choose).toHaveBeenCalledOnce()
  expect(run).toHaveBeenCalledWith(python, [reader, dwg], expect.anything())
})

it('stops on cancellation and rejects ambiguous or unsupported selections before reading', async () => {
  expect(await request(async () => [])).toMatchObject({ value: '未选择图纸。' })
  for (const files of [[pdf], [dwg, dwg], [dwg, dxf], [dxf, dxf], [dwg, pdf, pdf], [dwg, reader]]) {
    expect(await request(async () => files)).toHaveProperty('error', expect.stringContaining('一张 DWG'))
  }
  expect(choose).not.toHaveBeenCalled()
  expect(inspectLocalDwg).not.toHaveBeenCalled()
  expect(run).not.toHaveBeenCalled()
})

it.each([
  JSON.stringify({ ...review, sourceSha256: 'a'.repeat(63) }),
  JSON.stringify({ ...review, sourceSha256: 'g'.repeat(64) }),
  JSON.stringify({ ...review, sourceSha256: 'f'.repeat(65) }),
  JSON.stringify({ ...review, units: 'mm' }),
  JSON.stringify({ ...review, dimensions: {} }),
  JSON.stringify({ ...review, conflictCount: -1 }),
  JSON.stringify(review) + '\n{}',
  'invalid stdout',
])('retains AutoCAD metadata on invalid precision output %#', async (stdout) => {
  run.mockResolvedValueOnce({ stdout })
  expect(await request(async () => [dwg])).toMatchObject({
    value: JSON.stringify({ ...metadata, precisionError: 'DWG 精度读图结果格式无效。' }),
  })
})

it.each([true, false])('keeps AutoCAD metadata when Python fails, killed=%s', async (killed) => {
  run.mockRejectedValueOnce(Object.assign(new Error(python), { killed }))
  const precisionError = killed ? 'DWG 精度读图超时。' : 'DWG 精度读图失败，请检查图纸和 HALV_CAD_DWGREAD 配置。'
  expect(await request()).toMatchObject({ value: JSON.stringify({ ...metadata, precisionError }) })
})

it('reports both failures without exposing either command', async () => {
  vi.mocked(inspectLocalDwg).mockRejectedValueOnce(new Error(dwg))
  run.mockRejectedValueOnce(new Error(reader))
  const reply = await request()
  expect(reply).toHaveProperty('error', expect.stringContaining('AutoCAD 读取失败'))
  expect(JSON.stringify(reply)).not.toContain('private drawings')
})

it('removes local paths embedded in either reader’s output', async () => {
  vi.mocked(inspectLocalDwg).mockResolvedValueOnce(JSON.stringify({ ...metadata, labels: [{ text: dwg }] }))
  run.mockResolvedValueOnce({ stdout: JSON.stringify({ ...review, detail: { path: pdf } }) })
  const reply = await request()
  expect(reply).toHaveProperty('value', expect.stringContaining('precisionReview'))
  expect(JSON.stringify(reply)).not.toContain('private drawings')
})

it('rebuild uses only the single DWG chooser and AutoCAD output argument', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'cad-rebuild-'))
  try {
    const pick = vi.fn(async () => [dwg, pdf])
    expect(await request(pick, 'rebuild', folder)).toHaveProperty('value', expect.stringContaining('reconstructed.dwg'))
    expect(inspectLocalDwg).toHaveBeenCalledWith(dwg, expect.stringContaining('reconstructed.dwg'))
    expect(pick).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
