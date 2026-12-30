/** Exercise the Main archive gate with the real measurement handler and disposable drawings. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { archiveDrawing } from '../src/cad-activity-archive.ts'
import { buildArchiveInspection } from '../src/cad-archive-inspection.ts'
import type { InspectionSheet } from '../src/cad-inspection-contract.ts'
import { readInspection } from '../src/cad-inspection-read.ts'
import type { LocalDrawingFiles } from '../src/cad-local-delivery.ts'
import type { CadLocalResultStore } from '../src/cad-local-result-store.ts'
import { CadActivationRejected, cadManagementAccess, requestCadManagement } from '../src/cad-management.ts'
import { CadMeasurementArchive } from '../src/cad-measurement-archive.ts'
import { measurementDesignOf } from '../src/cad-measurement-contract.ts'

vi.mock('../src/cad-activity-archive.ts', () => ({ archiveDrawing: vi.fn() }))
vi.mock('../src/cad-archive-inspection.ts', () => ({ buildArchiveInspection: vi.fn() }))
vi.mock('../src/cad-inspection-read.ts', () => ({ readInspection: vi.fn() }))
vi.mock('../src/cad-management.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/cad-management.ts')>(),
  cadManagementAccess: vi.fn(), requestCadManagement: vi.fn(),
}))

const archive = vi.mocked(archiveDrawing)
const buildInspection = vi.mocked(buildArchiveInspection)
const inspect = vi.mocked(readInspection)
const access = vi.mocked(cadManagementAccess)
const post = vi.mocked(requestCadManagement)
const store = { read: vi.fn<CadLocalResultStore['read']>() }
const origin = new URL('https://example.test')
const activation = { origin: origin.origin, key: 'activation-1', device: 'device-1' }
const sessionId = 'session/1'
const jobId = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
const otherJob = '6de31263-2a85-4d41-affc-2618259e944d'
const position = { id: 'shaft-1', label: '轴段 1', instanceId: 'segment-1' }
const item = {
  id: 'shaft-diameter', featureId: 'segment-1', dimensionId: 'segment-1-diameter',
  name: '轴径', statement: 'Ø30', unit: 'mm', nominal: 30, reference: false, designation: null,
  lowerLimit: null, upperLimit: null, toleranceSource: null, views: ['主视图'], positions: [position],
  source: { path: 'segments[0]', original: null, status: '来源待核' }, review: '待工程复核', readback: null,
}
const sheet: InspectionSheet = {
  drawingId: otherJob, versionId: jobId, part: 'stem', ruleVersion: 'stem/1', characteristics: [item],
}
const target = { jobId, itemId: item.id, positionId: position.id, scope: { operation: '精车', batch: '01', piece: '1' } }
const history = { ...target, sessionId, action: 'measurement-history', page: 1 }
const page = { ...target, page: 1, total: 0, rows: [] }
const submission = {
  ...target, requestId: '1953f872-7adc-48be-bbd7-5aea7019a556', previousId: null,
  input: { instrument: '千分尺', gaugeId: 'A1', validUntil: null, environment: null, reading: { kind: 'NUMBER', value: '30.00' } },
}
const save = { ...submission, sessionId, action: 'measurement-save' }
const receipt = {
  ...submission, id: 'cdeddb38-26aa-4d32-a3b2-4144faf30cd4', design: measurementDesignOf(sheet, item, position),
  operatorId: '42', createdAt: '2026-12-27T06:30:00Z', reason: 'UNKNOWN_CALIBRATION',
}
const dwg = 'AC1015'.padEnd(140_000, 'a')
const pdf = '%PDF-'.padEnd(1200, 'b')
let root: string
let gate: CadMeasurementArchive

function published() {
  return { jobId, summary: '阀杆', dwgPath: join(root, '阀杆.dwg'), pdfPath: join(root, '阀杆.pdf') }
}

function deliver(files?: LocalDrawingFiles) {
  return gate.upload(sessionId, jobId, join(root, 'stage.dwg'), join(root, 'stage.pdf'), files?.stem, files)
}

async function failedDelivery(files?: LocalDrawingFiles) {
  archive.mockRejectedValueOnce(new Error('offline'))
  await expect(deliver(files)).rejects.toThrow('offline')
  await rm(join(root, 'stage.dwg'))
  await rm(join(root, 'stage.pdf'))
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'halv-measurement-test-'))
  await writeFile(join(root, 'stage.dwg'), dwg)
  await writeFile(join(root, 'stage.pdf'), pdf)
  await writeFile(published().dwgPath, dwg)
  await writeFile(published().pdfPath, pdf)
  archive.mockReset().mockResolvedValue(undefined)
  buildInspection.mockReset()
  access.mockReset().mockResolvedValue(activation)
  store.read.mockReset().mockResolvedValue(published())
  inspect.mockReset().mockResolvedValue(sheet)
  post.mockReset().mockImplementation(async (_, path) =>
    Response.json({ code: 200, data: path.endsWith('/history') ? page : receipt }))
  gate = new CadMeasurementArchive(store, origin)
})

afterEach(async () => {
  vi.useRealTimers()
  await rm(root, { recursive: true, force: true })
})

it('registers immediately, waits for one upload and submits a save exactly once', async () => {
  const task = Promise.withResolvers<undefined>()
  archive.mockReturnValueOnce(task.promise)
  const upload = deliver()
  const reading = gate.measure(history)
  const saving = gate.measure(save)
  await vi.waitFor(() => { expect(archive).toHaveBeenCalledOnce() })
  expect(post).not.toHaveBeenCalled()
  task.resolve(undefined)
  await upload
  await expect(reading).resolves.toEqual(page)
  await expect(saving).resolves.toEqual(receipt)
  expect(post).toHaveBeenCalledTimes(2)
  expect(archive).toHaveBeenCalledOnce()
})

it('bounds the wait, leaves the upload alive and lets a refresh join its late success', async () => {
  vi.useFakeTimers()
  const task = Promise.withResolvers<undefined>()
  archive.mockReturnValueOnce(task.promise)
  const upload = deliver()
  const timeout = expect(gate.measure(save)).rejects.toThrow('仍在归档')
  await vi.advanceTimersByTimeAsync(8_000)
  await timeout
  const refresh = gate.measure(history)
  await vi.advanceTimersByTimeAsync(100)
  expect(post).not.toHaveBeenCalled()
  task.resolve(undefined)
  await upload
  await expect(refresh).resolves.toEqual(page)
  expect(archive).toHaveBeenCalledOnce()
  expect(post).toHaveBeenCalledOnce()
  expect(post.mock.calls[0]?.[1]).toBe('/cad/desktop/measurements/history')
  expect(vi.getTimerCount()).toBe(0)
})

it('reports an in-flight failure, then shares one verified retry after the converter cleans up', async () => {
  const task = Promise.withResolvers<undefined>()
  archive.mockReturnValueOnce(task.promise)
  const failure = expect(deliver()).rejects.toThrow('offline')
  const waiting = expect(gate.measure(history)).rejects.toThrow('刷新实测历史')
  await vi.waitFor(() => { expect(archive).toHaveBeenCalledOnce() })
  task.reject(new Error('offline'))
  await Promise.all([failure, waiting])
  await rm(join(root, 'stage.dwg'))
  await rm(join(root, 'stage.pdf'))
  await expect(gate.measure(save)).rejects.toThrow('刷新实测历史')
  expect(post).not.toHaveBeenCalled()
  expect(archive).toHaveBeenCalledOnce()
  let snapshot = ''
  archive.mockImplementationOnce(async (id, drawing, preview) => {
    expect(id).toBe(jobId)
    expect(drawing).not.toBe(published().dwgPath)
    snapshot = drawing
    expect(await readFile(drawing, 'utf8')).toBe(dwg)
    expect(typeof preview === 'string' && await readFile(preview, 'utf8')).toBe(pdf)
  })
  await expect(Promise.all([gate.measure(history), gate.measure(history)])).resolves.toEqual([page, page])
  expect(store.read).toHaveBeenCalledWith(sessionId, jobId)
  await expect(readFile(snapshot)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(gate.measure(history)).resolves.toEqual(page)
  expect(archive).toHaveBeenCalledTimes(2)
})

it.each([true, false])('retries the exact rule snapshot after offline delivery, matched=%s', async (hit) => {
  const ruleScope = { series: 'V1', operation: '精铣', end: 'left' } as const
  const squareRule = {
    ...ruleScope, releaseId: otherJob, version: 1, side: 14, location: '第 3 页', validFrom: '2026-01-01', validUntil: null,
  }
  const segments = [
    { diameter: 30, length: 50, square: { side: 14, length: 18, angleDegrees: 0 } },
    { diameter: 40, length: 90 },
  ]
  const version = { drawingId: jobId, recipe: { units: 'mm' as const, segments }, ruleScope, ...hit && { squareRule } }
  archive.mockRejectedValueOnce(new Error('offline'))
  await expect(gate.upload(sessionId, jobId, join(root, 'stage.dwg'), join(root, 'stage.pdf'), version))
    .rejects.toThrow('offline')
  squareRule.version = 2
  squareRule.side = 15
  await gate.ensureArchive({ ...target, sessionId }, true)
  const expected = { ...ruleScope, releaseId: hit ? otherJob : null, version: hit ? 1 : 0, side: 14 }
  expect(archive.mock.calls.map(call => call[3])).toEqual([expected, expected])
})

it('can retry a failed refresh, then never rearchives on a service 404', async () => {
  await failedDelivery()
  archive.mockRejectedValueOnce(new Error('offline'))
  await expect(gate.measure(history)).rejects.toThrow('归档失败')
  expect(post).not.toHaveBeenCalled()
  await expect(gate.measure(history)).resolves.toEqual(page)
  post.mockResolvedValueOnce(new Response(null, { status: 404 }))
  await expect(gate.measure(history)).rejects.toThrow('归档不可用')
  expect(archive).toHaveBeenCalledTimes(3)
})

function centerHole(end: string, handle: string) {
  const itemId = otherJob + '/' + end + '/diameter'
  const point = { id: itemId + '/1', label: end + '中心孔', instanceId: end }
  const { positionLabel, ...design } = measurementDesignOf(sheet, {
    ...item, id: itemId, featureId: end, dimensionId: end + '-diameter',
    name: '中心孔直径', statement: 'Ø2.5', nominal: 2.5, positions: [point],
    readback: { handle, value: 2.5, anchor: [0, 0] },
  }, point)
  return { itemId, design, positions: [{ id: point.id, label: positionLabel }] }
}

function manifest(...ends: ReturnType<typeof centerHole>[]) {
  const { positionLabel, ...design } = receipt.design
  const shaft = { itemId: item.id, design, positions: [{ id: position.id, label: positionLabel }] }
  return JSON.stringify({ schemaVersion: 1, jobId, items: [shaft, ...ends] })
}

const original = manifest(centerHole('左端', 'AC'), centerHole('右端', 'AD'))

function inspectionFiles() {
  const hole = { form: 'B' as const, diameter: 2.5, outerDiameter: 8, seatDiameter: 6.3, depth: 7, tipDepth: 0.75 }
  const segments = [{ length: 50, diameter: 30, centerHole: hole }, { length: 90, diameter: 40, centerHole: hole }]
  const stem = { drawingId: otherJob, parentId: otherJob, recipe: { units: 'mm' as const, segments } }
  return { ...published(), stem, featureHash: 'a'.repeat(64) }
}

it('首次读取清单失败后拦截被替换的图纸特性文件，恢复原文件可重试', async () => {
  const files = inspectionFiles()
  buildInspection.mockRejectedValueOnce(new Error('检验清单无效')).mockResolvedValue(original)
  await expect(deliver(files)).rejects.toThrow('检验清单无效')
  store.read.mockResolvedValue({ ...files, featureHash: 'b'.repeat(64) })
  await expect(gate.measure(history)).rejects.toThrow('不一致')
  expect(archive).not.toHaveBeenCalled()
  expect(post).not.toHaveBeenCalled()
  store.read.mockResolvedValue(files)
  await expect(gate.measure(history)).resolves.toEqual(page)
  expect(archive.mock.calls.map(call => call[4])).toEqual([original])
})

it.each([
  { change: '两端合法句柄互换', json: manifest(centerHole('左端', 'AD'), centerHole('右端', 'AC')) },
  { change: '右端全部测点被删除', json: manifest(centerHole('左端', 'AC')) },
  { change: '清单缺失', json: undefined },
])('归档失败后拦截$change，恢复清单后按首次内容重试', async ({ json }) => {
  const files = inspectionFiles()
  buildInspection.mockResolvedValue(original)
  await failedDelivery(files)
  expect(buildInspection).toHaveBeenCalledWith(jobId, files)
  expect(archive).toHaveBeenCalledWith(jobId, join(root, 'stage.dwg'), join(root, 'stage.pdf'), undefined, original)

  store.read.mockResolvedValue(files)
  buildInspection.mockResolvedValueOnce(json)
  await expect(gate.measure(history)).rejects.toThrow(/不一致|缺少检验清单/u)
  expect(archive).toHaveBeenCalledOnce()
  expect(post).not.toHaveBeenCalled()

  await expect(gate.measure(history)).resolves.toEqual(page)
  expect(archive.mock.calls.map(call => call[4])).toEqual([original, original])
  expect(post).toHaveBeenCalledOnce()
  const body: unknown = JSON.parse(post.mock.calls[0]![2]!.body)
  expect(body).toEqual({ ...target, page: 1 })
})

it('isolates pending and failed uploads by session and version, including the parent version', async () => {
  const task = Promise.withResolvers<undefined>()
  archive.mockReturnValueOnce(task.promise)
  const failure = expect(deliver()).rejects.toThrow('offline')
  async function otherSelections() {
    inspect.mockResolvedValueOnce({ ...sheet, versionId: otherJob })
    post.mockResolvedValueOnce(new Response(null, { status: 404 }))
    await expect(gate.measure({ ...history, jobId: otherJob })).rejects.toThrow('归档不可用')
    post.mockResolvedValueOnce(Response.json({ code: 404 }))
    await expect(gate.measure({ ...history, sessionId: 'session/2' })).rejects.toThrow('归档不可用')
  }
  await otherSelections()
  task.reject(new Error('offline'))
  await failure
  await otherSelections()
  const restarted = new CadMeasurementArchive(store, origin)
  post.mockResolvedValueOnce(new Response(null, { status: 404 }))
  await expect(restarted.measure(history)).rejects.toThrow('归档不可用')
  expect(archive).toHaveBeenCalledOnce()
})

it.each(['origin', 'key', 'device'])('refuses a retry when the active %s changes', async (field) => {
  await failedDelivery()
  access.mockResolvedValue({ ...activation, [field]: 'changed' })
  await expect(gate.measure(history)).rejects.toThrow('授权或设备')
  expect(archive).toHaveBeenCalledOnce()
  expect(post).not.toHaveBeenCalled()
})

it('preserves activation and inspection errors without suggesting a network retry', async () => {
  await failedDelivery()
  store.read.mockRejectedValueOnce(new Error('bad path'))
  await expect(gate.measure(history)).rejects.toThrow('本机图纸')
  inspect.mockRejectedValueOnce(new Error('bad sidecar'))
  await expect(gate.measure(history)).rejects.toThrow('检验清单')
  access.mockRejectedValueOnce(new CadActivationRejected('请先激活 HALV CAD'))
  await expect(gate.measure(history)).rejects.toThrow('请先激活')
  expect(archive).toHaveBeenCalledOnce()
  expect(post).not.toHaveBeenCalled()
})

it.each(['dwgPath', 'pdfPath'] as const)('rejects a replacement %s even with a correct file header', async (field) => {
  await failedDelivery()
  await writeFile(published()[field], (field === 'dwgPath' ? dwg : pdf) + 'changed')
  await expect(gate.measure(history)).rejects.toThrow('不一致')
  expect(archive).toHaveBeenCalledOnce()
  expect(post).not.toHaveBeenCalled()
})

it('rejects invalid IPC, missing ownership, reference items and mismatched positions before retrying', async () => {
  await failedDelivery()
  await expect(gate.measure({ ...history, path: 'other.dwg' })).rejects.toThrow('实测请求无效')
  store.read.mockResolvedValueOnce({ ...published(), jobId: otherJob })
  await expect(gate.measure(history)).rejects.toThrow('当前会话')
  inspect.mockResolvedValueOnce({ ...sheet, characteristics: [{ ...item, reference: true }] })
  await expect(gate.measure(history)).rejects.toThrow('可实测')
  await expect(gate.measure({ ...history, positionId: 'other' })).rejects.toThrow('测点')
  expect(archive).toHaveBeenCalledOnce()
  expect(post).not.toHaveBeenCalled()
})

it('identifies an export without PDF and a removed retry PDF without synthesizing an archive', async () => {
  gate.missingPreview(sessionId, jobId)
  await expect(gate.measure(history)).rejects.toThrow('PDF 导出失败')
  await expect(gate.measure(save)).rejects.toThrow('重新出图')
  expect(archive).not.toHaveBeenCalled()
  await failedDelivery()
  store.read.mockResolvedValueOnce({ jobId, summary: '阀杆', dwgPath: published().dwgPath })
  await expect(gate.measure(history)).rejects.toThrow('恢复原 PDF')
  expect(archive).toHaveBeenCalledOnce()
  expect(post).not.toHaveBeenCalled()
})
