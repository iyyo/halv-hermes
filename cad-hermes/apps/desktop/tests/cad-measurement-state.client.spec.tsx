// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import {
  measurementRequest, type MeasurementInput, type MeasurementRecord, type MeasurementTarget,
} from '../src/cad-measurement-contract.ts'
import { useMeasurementState } from '../src/client/cad-measurement-state.ts'

const cadDrawing = vi.fn<(request: unknown) => Promise<unknown>>()
const sessionId = 'session-a'
const target: MeasurementTarget = {
  jobId: randomUUID(), itemId: 'shaft/diameter', positionId: 'shaft/diameter/2',
  scope: { operation: '精车', batch: 'B1', piece: '01' },
}
const input: MeasurementInput = {
  instrument: '外径千分尺', gaugeId: 'G-1', validUntil: null, environment: '20℃',
  reading: { kind: 'NUMBER', value: '+40.00200' },
}
const gauge: MeasurementInput = {
  instrument: '螺纹塞规', gaugeId: 'T-2', validUntil: '2025-01-01', environment: null,
  reading: { kind: 'GAUGE', go: true, noGo: false },
}
const empty = { ...target, page: 1, total: 0, rows: [] }
const design = {
  drawingId: randomUUID(), part: 'stem' as const, ruleVersion: 'stem-profile/1', featureId: 'segment-2',
  dimensionId: 'segment-2-diameter', name: '轴径', positionLabel: '轴段 2', statement: 'Ø40 k6', unit: 'mm',
  nominal: 40, lowerLimit: 40.002, upperLimit: 40.018, cadValue: null, handle: null,
}

function row(overrides: Partial<MeasurementRecord> = {}): MeasurementRecord {
  return {
    ...target, input, design, id: randomUUID(), requestId: randomUUID(), previousId: null,
    reason: 'UNKNOWN_CALIBRATION', operatorId: '12', createdAt: '2026-12-27T12:00:00Z', ...overrides,
  }
}

function receipt(request: unknown, reason: MeasurementRecord['reason'] = 'UNKNOWN_CALIBRATION') {
  const parsed = measurementRequest.parse(request)
  if (parsed.action !== 'measurement-save') throw new Error('预期实测提交')
  const { action: _action, sessionId: _sessionId, ...submission } = parsed
  return row({ ...submission, reason })
}

function mount(point: MeasurementTarget | undefined) {
  const initialProps = { selected: point, session: sessionId }
  return renderHook(({ selected, session }: typeof initialProps) =>
    useMeasurementState({ cadDrawing }, session, selected), { initialProps })
}

async function save(state: ReturnType<typeof useMeasurementState>, value = input) {
  let result: MeasurementRecord | undefined
  await act(async () => { result = await state.save(value) })
  return result
}

afterEach(() => {
  cleanup()
  cadDrawing.mockReset()
})

it('waits for the first page and keeps one selection across recreated targets and rapid clicks', async () => {
  const pending = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(pending.promise).mockImplementationOnce(request => Promise.resolve(receipt(request)))
  const { result, rerender } = mount(undefined)
  act(() => { result.current.load(1) })
  expect(await save(result.current)).toBeUndefined()
  expect(cadDrawing).not.toHaveBeenCalled()
  rerender({ session: sessionId, selected: target })
  rerender({ session: sessionId, selected: { ...target, scope: { piece: '01', batch: 'B1', operation: ' 精车 ' } } })
  expect(result.current.loading).toBe(true)
  expect(await save(result.current)).toBeUndefined()
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({ action: 'measurement-history', sessionId, ...target, page: 1 })
  await act(async () => { pending.resolve(empty) })
  await act(async () => {
    const first = result.current.save(input)
    expect(await result.current.save(input)).toBeUndefined()
    expect(await first).toMatchObject({ previousId: null, input, reason: 'UNKNOWN_CALIBRATION' })
  })
  expect(cadDrawing).toHaveBeenCalledTimes(2)
  expect(result.current.page?.rows[0]?.input.reading).toEqual({ kind: 'NUMBER', value: '+40.00200' })
  expect(result.current.page?.total).toBe(1)
  cadDrawing.mockImplementationOnce(request => Promise.resolve(receipt(request, 'RULE_PENDING')))
  const calibrated = { ...input, validUntil: '2027-12-31' }
  expect(await save(result.current, calibrated)).toMatchObject({ input: calibrated, reason: 'RULE_PENDING' })
})

it('retains the first-page head on page two and prepends the receipt without a second read', async () => {
  const rows: MeasurementRecord[] = []
  for (let index = 0; index < 11; index++) rows.unshift(row({ previousId: rows[0]?.id ?? null }))
  cadDrawing.mockResolvedValueOnce({ ...empty, total: 11, rows: rows.slice(0, 10) })
    .mockResolvedValueOnce({ ...empty, page: 2, total: 11, rows: rows.slice(10) })
    .mockImplementation(request => Promise.resolve(receipt(request, 'EXPIRED')))
  const { result } = mount(target)
  await waitFor(() => { expect(result.current.page?.page).toBe(1) })
  act(() => { result.current.load(2) })
  await waitFor(() => { expect(result.current.page?.page).toBe(2) })
  const saved = await save(result.current, gauge)
  expect(saved).toMatchObject({ previousId: rows[0]?.id, input: gauge, reason: 'EXPIRED' })
  expect(result.current.page).toEqual({ ...empty, total: 12, rows: [saved, ...rows.slice(0, 9)] })
  expect(cadDrawing).toHaveBeenCalledTimes(3)
  const again = await save(result.current, gauge)
  expect(again?.previousId).toBe(saved?.id)
  expect(again?.requestId).not.toBe(saved?.requestId)
})

it('reuses only the failed submission and renews its ID for changed input or a new predecessor', async () => {
  const newer = row()
  cadDrawing.mockResolvedValueOnce(empty).mockRejectedValue(new Error('提交冲突，请刷新'))
  const { result } = mount(target)
  await waitFor(() => { expect(result.current.page).toEqual(empty) })
  await save(result.current)
  expect(result.current.error).toBe('提交冲突，请刷新')
  expect(result.current.saving).toBe(false)
  await save(result.current, { ...input })
  expect(cadDrawing.mock.calls[2]).toEqual(cadDrawing.mock.calls[1])
  const changed: MeasurementInput = { ...input, reading: { kind: 'NUMBER', value: '-0.0010' } }
  await save(result.current, changed)
  expect(receipt(cadDrawing.mock.calls[3]?.[0]).requestId).not.toBe(receipt(cadDrawing.mock.calls[2]?.[0]).requestId)
  cadDrawing.mockResolvedValueOnce({ ...empty, total: 1, rows: [newer] })
  act(() => { result.current.load(1) })
  await waitFor(() => { expect(result.current.page?.total).toBe(1) })
  expect(result.current.error).toBeUndefined()
  await save(result.current, changed)
  const next = receipt(cadDrawing.mock.calls[5]?.[0])
  expect(next.previousId).toBe(newer.id)
  expect(next.requestId).not.toBe(receipt(cadDrawing.mock.calls[3]?.[0]).requestId)
})

it('rejects foreign history rows, wrong pages and mismatched receipts without losing the last valid page', async () => {
  cadDrawing.mockResolvedValueOnce({ ...empty, total: 1, rows: [row({ jobId: randomUUID() })] })
    .mockResolvedValueOnce(empty).mockResolvedValueOnce({ ...empty, page: 2 })
  const { result } = mount(target)
  await waitFor(() => { expect(result.current.error).toContain('不匹配') })
  expect(await save(result.current)).toBeUndefined()
  expect(cadDrawing).toHaveBeenCalledTimes(1)
  act(() => { result.current.load(1) })
  await waitFor(() => { expect(result.current.page).toEqual(empty) })
  act(() => { result.current.load(1) })
  await waitFor(() => { expect(result.current.error).toContain('不匹配') })
  for (const wrong of [
    { requestId: randomUUID() }, { previousId: randomUUID() }, { input: gauge }, { positionId: 'other' },
    { scope: { ...target.scope, batch: 'B2' } }, { reason: 'PASS' },
  ]) {
    cadDrawing.mockImplementationOnce(request => Promise.resolve({ ...receipt(request), ...wrong }))
    expect(await save(result.current)).toBeUndefined()
    expect(result.current.error).toContain('回执')
    expect(result.current.page).toEqual(empty)
  }
})

it('isolates stale callbacks and late writes across workpieces, sessions and versions', async () => {
  const pending = Promise.withResolvers<unknown>()
  const second = { ...target, scope: { ...target.scope, piece: '02' } }
  cadDrawing.mockResolvedValueOnce(empty).mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ ...empty, ...second })
    .mockImplementationOnce(request => Promise.resolve(receipt(request))).mockResolvedValueOnce(empty)
  const { result, rerender } = mount(target)
  await waitFor(() => { expect(result.current.page).toEqual(empty) })
  const original = result.current
  let saving: Promise<MeasurementRecord | undefined> | undefined
  act(() => { saving = original.save(input) })
  expect(result.current.saving).toBe(true)
  rerender({ selected: second, session: sessionId })
  expect(result.current.page).toBeUndefined()
  expect(result.current.saving).toBe(false)
  await waitFor(() => { expect(result.current.page?.scope.piece).toBe('02') })
  expect(await save(original)).toBeUndefined()
  const saved = await save(result.current)
  const late = receipt(cadDrawing.mock.calls[1]?.[0])
  expect(saved?.requestId).not.toBe(late.requestId)
  await act(async () => { pending.resolve(late) })
  expect(await saving).toBeUndefined()
  expect(result.current.page?.rows).toEqual([saved])
  rerender({ selected: target, session: sessionId })
  await waitFor(() => { expect(result.current.page).toEqual(empty) })
  const read = Promise.withResolvers<unknown>()
  const revision = { ...target, jobId: randomUUID() }
  cadDrawing.mockReturnValueOnce(read.promise).mockResolvedValueOnce({ ...empty, ...revision })
  rerender({ selected: target, session: 'session-b' })
  expect(result.current.page).toBeUndefined()
  rerender({ selected: revision, session: 'session-b' })
  await act(async () => { read.reject(new Error('过期读取')) })
  expect(result.current.error).toBeUndefined()
  expect(result.current.page?.jobId).toBe(revision.jobId)
})

it('ignores superseded history and keeps a delayed page from replacing an acknowledged save', async () => {
  const old = Promise.withResolvers<unknown>()
  const late = Promise.withResolvers<unknown>()
  const latest = row()
  const page = { ...empty, total: 1, rows: [latest] }
  cadDrawing.mockReturnValueOnce(old.promise).mockResolvedValueOnce(page).mockReturnValueOnce(late.promise)
    .mockImplementationOnce(request => Promise.resolve(receipt(request)))
  const { result, rerender } = mount(target)
  act(() => { result.current.load(1) })
  await waitFor(() => { expect(result.current.page).toEqual(page) })
  await act(async () => { old.resolve(empty) })
  expect(result.current.page).toEqual(page)
  act(() => { result.current.load(2) })
  const saved = await save(result.current)
  expect(saved?.previousId).toBe(latest.id)
  await act(async () => { late.resolve({ ...empty, page: 2, total: 1 }) })
  expect(result.current.page).toEqual({ ...empty, total: 2, rows: [saved, latest] })
  rerender({ selected: undefined, session: sessionId })
  expect(result.current.page).toBeUndefined()
  expect(result.current.loading).toBe(false)
  expect(cadDrawing).toHaveBeenCalledTimes(4)
})
