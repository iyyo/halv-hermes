/** C04 / M01 measurement IPC, isolated from the device credential and enterprise archive. */
import { beforeEach, expect, it, vi } from 'vitest'
import type { InspectionItem, InspectionSheet } from '../src/cad-inspection-contract.ts'
import { readInspection } from '../src/cad-inspection-read.ts'
import { CadActivationRejected, requestCadManagement } from '../src/cad-management.ts'
import { drawingMeasurement } from '../src/cad-measurement.ts'
import type { MeasurementDesign, MeasurementRecord, MeasurementSubmission } from '../src/cad-measurement-contract.ts'

vi.mock('../src/cad-inspection-read.ts', () => ({ readInspection: vi.fn() }))
vi.mock('../src/cad-management.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/cad-management.ts')>(), requestCadManagement: vi.fn(),
}))

const inspect = vi.mocked(readInspection)
const post = vi.mocked(requestCadManagement)
const origin = new URL('https://example.test')
const store = { read: async () => undefined }
const sessionId = 'inspection/turn-2'
const drawingId = '6de31263-2a85-4d41-affc-2618259e944d'
const jobId = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
const scope = { operation: '精车', batch: 'A01', piece: '007' }
const itemId = drawingId + '/segment-2/diameter'
const positionId = itemId + '/segment-2'
const target = { jobId, itemId, positionId, scope }
const position = { id: positionId, instanceId: 'segment-2', label: '轴段 2' }
const item: InspectionItem = {
  id: itemId, featureId: 'segment-2', dimensionId: 'segment-2-diameter', name: '轴径', statement: 'Ø40 k6',
  unit: 'mm', nominal: 40, reference: false, designation: 'k6', lowerLimit: 40.002, upperLimit: 40.018,
  source: { path: 'segments[1]', original: 'Ø40 k6', status: '来源待核' },
  review: '待工程复核', toleranceSource: '样例待核', views: ['主视图'], positions: [position],
  readback: { value: 40.0000000002, handle: '6A', anchor: [50, 20] },
}
const sheet: InspectionSheet = {
  drawingId, versionId: jobId, part: 'stem', ruleVersion: 'stem-machining/1', characteristics: [item],
}
const design: MeasurementDesign = {
  drawingId, part: 'stem', ruleVersion: 'stem-machining/1', featureId: 'segment-2', dimensionId: 'segment-2-diameter',
  name: '轴径', positionLabel: '轴段 2', statement: 'Ø40 k6', unit: 'mm', nominal: 40,
  lowerLimit: 40.002, upperLimit: 40.018, cadValue: 40.0000000002, handle: '6A',
}
const submission: MeasurementSubmission = {
  ...target, requestId: '1953f872-7adc-48be-bbd7-5aea7019a556', previousId: null,
  input: {
    instrument: '外径千分尺', gaugeId: 'M-01', validUntil: '2027-01-01', environment: '20 °C',
    reading: { kind: 'NUMBER', value: '+40.002000' },
  },
}
const record: MeasurementRecord = {
  ...submission, id: 'cdeddb38-26aa-4d32-a3b2-4144faf30cd4', design,
  operatorId: '42', createdAt: '2026-12-27T06:30:00Z', reason: 'RULE_PENDING',
}
const retest: MeasurementRecord = {
  ...record, id: 'ff715ad1-3b8c-4e21-9100-37c0249f6149', previousId: record.id,
  requestId: 'a325ee7d-4f3b-410f-9671-1db5dbd3975b', createdAt: '2026-12-27T06:35:00.123Z',
  input: { ...record.input, validUntil: '2026-12-26', reading: { kind: 'NUMBER', value: '40.01800' } },
  reason: 'EXPIRED',
}
const save = { ...submission, action: 'measurement-save', sessionId }
const history = { ...target, action: 'measurement-history', sessionId, page: 1 }
const page = { ...target, page: 1, total: 2, rows: [retest, record] }

beforeEach(() => {
  inspect.mockReset().mockResolvedValue(sheet)
  post.mockReset()
})

function respond(data: unknown) {
  post.mockResolvedValueOnce(Response.json({ code: 200, msg: '操作成功', data }))
}

function sent(index: number, path: string): unknown {
  const call = post.mock.calls[index]
  if (!call?.[2]) throw new Error('缺少实测请求体')
  expect(call[0]).toEqual(origin)
  expect(call[1]).toBe(path)
  expect(call[2].method).toBeUndefined()
  expect(call[2].signal.aborted).toBe(false)
  return JSON.parse(call[2].body)
}

it('keeps the exact boundary reading, verified CAD value and request ID through a retry', async () => {
  const request = { ...save, scope: { ...scope, piece: ' 007 ' }, input: { ...save.input, instrument: ' 外径千分尺 ' } }
  post.mockRejectedValueOnce(new TypeError('fetch failed'))
  await expect(drawingMeasurement(request, store, origin)).rejects.toThrow('核对历史记录')
  respond(record)
  expect(await drawingMeasurement(request, store, origin)).toEqual(record)
  expect(inspect).toHaveBeenCalledTimes(2)
  expect(inspect).toHaveBeenCalledWith({ action: 'inspection-read', sessionId, jobId }, store)
  for (const index of [0, 1]) {
    expect(sent(index, '/cad/desktop/measurements')).toEqual({ ...submission, design })
  }
})

it('appends an expired retest and rejects an acknowledgement for the original record', async () => {
  const request = { ...save, requestId: retest.requestId, previousId: record.id, input: retest.input }
  respond({ ...retest, id: record.id })
  await expect(drawingMeasurement(request, store, origin)).rejects.toThrow('回执')
  respond(retest)
  expect(await drawingMeasurement(request, store, origin)).toEqual(retest)
  expect(sent(1, '/cad/desktop/measurements')).toMatchObject({ previousId: record.id, input: retest.input })
})

it('keeps both gauge answers and leaves missing calibration and CAD readback pending', async () => {
  const input = { instrument: '通止规', gaugeId: 'G01', validUntil: null, environment: null,
    reading: { kind: 'GAUGE', go: true, noGo: false } }
  const pending = { ...design, cadValue: null, handle: null }
  const data = { ...record, input, design: pending, reason: 'UNKNOWN_CALIBRATION' }
  inspect.mockResolvedValue({ ...sheet, characteristics: [{ ...item, readback: null }] })
  respond(data)
  expect(await drawingMeasurement({ ...save, input }, store, origin)).toEqual(data)
  expect(sent(0, '/cad/desktop/measurements')).toEqual({ ...submission, input, design: pending })
  respond({ ...data, input: { ...input, reading: { ...input.reading, noGo: true } } })
  await expect(drawingMeasurement({ ...save, input }, store, origin)).rejects.toThrow('回执')
  respond({ ...data, design: { ...pending, cadValue: undefined } })
  await expect(drawingMeasurement({ ...save, input }, store, origin)).rejects.toThrow('回执')
})

it('binds the selected flange hole even when two points share a dimension', async () => {
  const id = drawingId + '/holeDiameter'
  const holes = ['hole-0-of-1', 'hole-1-of-4'].map((instanceId, index) => ({
    id: id + '/' + instanceId, instanceId, label: '通孔 ' + String(index + 1),
  }))
  const hole: InspectionItem = {
    ...item, id, featureId: 'holes', dimensionId: 'hole-dimension', name: '通孔直径', statement: '4×Ø18', nominal: 18,
    designation: null, lowerLimit: null, upperLimit: null, toleranceSource: null, positions: holes,
    readback: { value: 18, handle: 'AB', anchor: [20, 30] },
  }
  inspect.mockResolvedValue({ ...sheet, part: 'flange', ruleVersion: 'flange-section/1', characteristics: [hole] })
  const selected = {
    itemId: id, positionId: id + '/hole-1-of-4',
    input: { ...submission.input, instrument: '内径千分尺', reading: { kind: 'NUMBER', value: '18.000' } },
  }
  const expected = {
    drawingId, part: 'flange', ruleVersion: 'flange-section/1', featureId: 'holes', dimensionId: 'hole-dimension',
    name: '通孔直径', statement: '4×Ø18', unit: 'mm', nominal: 18, lowerLimit: null, upperLimit: null,
    positionLabel: '通孔 2', cadValue: 18, handle: 'AB',
  }
  const data = { ...record, ...selected, design: expected }
  respond(data)
  expect(await drawingMeasurement({ ...save, ...selected }, store, origin)).toEqual(data)
  expect(sent(0, '/cad/desktop/measurements')).toEqual({ ...submission, ...selected, design: expected })
  await expect(drawingMeasurement({ ...save, itemId: id }, store, origin)).rejects.toThrow('测点')
  expect(post).toHaveBeenCalledTimes(1)
})

it('rejects renderer-supplied design, incomplete gauge answers and malformed readings before lookup', async () => {
  const readings = [
    { kind: 'GAUGE', go: true }, { kind: 'GAUGE', noGo: false },
    ...['', '1e3', '1234567890123', '1.1234567890123'].map(value => ({ kind: 'NUMBER', value })),
  ]
  for (const request of [
    { ...save, design }, { ...save, operatorId: '42' }, { ...save, previousId: undefined },
    { ...save, scope: { ...scope, piece: ' ' } }, { ...history, page: 0 },
    ...readings.map(reading => ({ ...save, input: { ...save.input, reading } })),
  ]) {
    await expect(drawingMeasurement(request, store, origin)).rejects.toThrow('实测请求无效')
  }
  expect(inspect).not.toHaveBeenCalled()
  expect(post).not.toHaveBeenCalled()
})

it('requires an owned version and a unique non-reference point for both actions', async () => {
  const changes: [Partial<InspectionItem>, string][] = [
    [{ id: 'other' }, '特性'], [{ reference: true }, '参考尺寸'], [{ positions: [] }, '测点'],
    [{ positions: [position, position] }, '测点'], [{ statement: '字'.repeat(2001) }, '设计信息'],
  ]
  for (const request of [history, save]) {
    inspect.mockRejectedValueOnce(new Error('ENOENT: private path'))
    await expect(drawingMeasurement({ ...request, sessionId: 'other' }, store, origin)).rejects.toThrow('当前会话')
    expect(inspect).toHaveBeenLastCalledWith({ action: 'inspection-read', sessionId: 'other', jobId }, store)
    inspect.mockResolvedValueOnce({ ...sheet, versionId: drawingId })
    await expect(drawingMeasurement(request, store, origin)).rejects.toThrow('图版')
    for (const [change, message] of changes) {
      inspect.mockResolvedValueOnce({ ...sheet, characteristics: [{ ...item, ...change }] })
      await expect(drawingMeasurement(request, store, origin)).rejects.toThrow(message)
    }
  }
  expect(post).not.toHaveBeenCalled()
})

const wrongTargets = [
  { jobId: drawingId }, { itemId: 'another-item' }, { positionId: 'another-position' },
  ...[{ operation: '粗车' }, { batch: 'A02' }, { piece: '008' }].map(change => ({ scope: { ...scope, ...change } })),
]

it('rejects swapped identities, edited inputs, changed design and automatic verdicts', async () => {
  for (const change of [
    ...wrongTargets, { requestId: retest.requestId }, { previousId: retest.id }, { reason: 'PASS' },
    { operatorId: '' }, { createdAt: '2026-12-27T00:00:00' }, { reason: 'UNKNOWN_CALIBRATION' },
    ...[{ gaugeId: 'M-02' }, { instrument: '卡尺' }, { environment: null }, { validUntil: '2028-01-01' },
      { reading: { kind: 'NUMBER', value: '40.002' } }].map(update => ({ input: { ...record.input, ...update } })),
    ...[{ drawingId: jobId }, { featureId: 'other' }, { dimensionId: 'other' }, { ruleVersion: 'other' },
      { part: 'flange' }, { positionLabel: '轴段 1' }, { statement: 'Ø40' }, { nominal: 42 }, { unit: '°' },
      { lowerLimit: null }, { upperLimit: 40.019 }, { cadValue: 40 }, { handle: '7B' },
    ].map(update => ({ design: { ...design, ...update } })),
  ]) {
    respond({ ...record, ...change })
    await expect(drawingMeasurement(save, store, origin)).rejects.toThrow('回执')
  }
})

it('keeps an unmeasured point empty and returns the original and retest newest first', async () => {
  for (const data of [{ ...page, total: 0, rows: [] }, page, { ...page, page: 2, total: 12 }]) {
    respond(data)
    expect(await drawingMeasurement({ ...history, page: data.page }, store, origin)).toEqual(data)
  }
  expect(sent(2, '/cad/desktop/measurements/history')).toEqual({ ...target, page: 2 })
})

it('allows a retest to reference the next page and rejects a loop back into this page', async () => {
  const uuid = (index: number) => '00000000-0000-4000-8000-' + String(index).padStart(12, '0')
  const rows = Array.from({ length: 10 }, (_, index) => ({
    ...retest, id: uuid(index), requestId: uuid(index + 20), previousId: uuid(index + 1),
  }))
  const first = { ...page, total: 11, rows }
  respond(first)
  expect(await drawingMeasurement(history, store, origin)).toEqual(first)
  respond({ ...first, rows: rows.map((row, index) => index === 9 ? { ...row, previousId: uuid(0) } : row) })
  await expect(drawingMeasurement(history, store, origin)).rejects.toThrow('实测历史')
})

it('rejects foreign workpieces and points even when only an older row is swapped', async () => {
  for (const change of [
    ...wrongTargets, { page: 2 }, { total: 3 }, { rows: [record, retest] },
    ...[...wrongTargets, { design: { ...design, cadValue: null } }, { requestId: retest.requestId },
      { operatorId: '43' }, { id: drawingId }, { previousId: retest.id }, { id: retest.id },
    ].map(update => ({ rows: [retest, { ...record, ...update }] })),
  ]) {
    respond({ ...page, ...change })
    await expect(drawingMeasurement(history, store, origin)).rejects.toThrow('实测历史')
  }
})

it.each([
  [400, '参数'], [401, '授权'], [403, '权限'], [404, '归档'], [409, '刷新历史记录'],
  [429, '频繁'], [503, '暂不可用'],
] as const)('maps HTTP and Ajax errors %i without exposing the service payload', async (status, message) => {
  post.mockResolvedValueOnce(new Response(null, { status }))
  await expect(drawingMeasurement(save, store, origin)).rejects.toThrow(message)
  post.mockResolvedValueOnce(Response.json({ code: status, data: page, msg: 'internal details' }))
  await expect(drawingMeasurement(history, store, origin)).rejects.toThrow(message)
})

it('reports missing activation and unreadable responses in Chinese', async () => {
  await expect(drawingMeasurement(history, store)).rejects.toThrow('连接企业')
  expect(post).not.toHaveBeenCalled()
  post.mockRejectedValueOnce(new CadActivationRejected('请先激活 HALV CAD'))
  await expect(drawingMeasurement(history, store, origin)).rejects.toThrow('激活')
  for (const response of [new Response('not JSON'), Response.json({ data: record })]) {
    post.mockResolvedValueOnce(response)
    await expect(drawingMeasurement(save, store, origin)).rejects.toThrow('响应')
  }
})
