// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { inspectionSheet } from '../src/cad-inspection-contract.ts'
import { measurementDesignOf, measurementRequest } from '../src/cad-measurement-contract.ts'
import { stemInspection, stemRecipe } from '../src/cad-stem-manifest.ts'
import { LocalCadProgress, type LocalCadApi } from '../src/client/cad-local-progress.tsx'
import { click, jobId, ticketId, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const sessionId = 'stem-progress'
const reading = '实测值 (μm)'
const scope = { operation: '磨削', batch: 'B-1', piece: '02' }
const needsAnimate = !('animate' in Element.prototype)

beforeEach(() => {
  if (needsAnimate) Object.defineProperty(Element.prototype, 'animate', { configurable: true, value() {
    const animation = {
      onfinish: null as (() => void) | null, playState: 'finished', finished: Promise.resolve(),
      cancel() { animation.onfinish = null },
      finish() { animation.onfinish?.() },
    }
    queueMicrotask(() => { animation.finish() })
    return animation
  } })
})
afterEach(() => {
  if (needsAnimate) Reflect.deleteProperty(Element.prototype, 'animate')
})

function revision(versionId: string, value: number) {
  const recipe = stemRecipe.parse({ units: 'mm', segments: [
    { length: 50, diameter: 30 }, { length: 90, diameter: 40, roughness: { parameter: 'Ra', value, unit: 'μm' } },
  ] })
  const source = stemInspection(recipe, jobId)
  const row = source.characteristics.find(item => item.dimensionId === 'segment-2-roughness')
  if (!row) throw new Error('缺少外圆粗糙度特性')
  const sheet = inspectionSheet.parse({ ...source, versionId, part: 'stem', characteristics: [{
    ...row, views: ['主视图'], toleranceSource: null, readback: { handle: 'B4', value, anchor: [84, 37.5] },
    positions: row.positions.map(point => ({ ...point, label: '轴段 2' })),
  }] })
  const drawing = { jobId: versionId, summary: '阀杆 Ra ' + String(value), hasPdf: true, stem: { drawingId: jobId, recipe } }
  return { drawing, sheet }
}

const original = revision(jobId, 1.6)
const revised = revision(ticketId, 3.2)
const item = original.sheet.characteristics[0]!
const position = item.positions[0]!
const target = { jobId, itemId: item.id, positionId: position.id, scope }
const progress = { sessionId, jobId: ticketId, type: 'local-progress', text: '正在回读新版' }
const completed = { ...revised.drawing, sessionId, type: 'local-completed', text: revised.drawing.summary }

async function mount() {
  const host = document.createElement('div')
  host.appendChild(document.createElement('div')).dataset.cadChat = sessionId
  type Listener = Parameters<NonNullable<LocalCadApi['cadDrawingSubscribe']>>[0]
  const listeners = new Set<Listener>()
  vi.stubGlobal('dshDesktop', { cadDrawing, cadDrawingSubscribe(listener: Listener) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  } })
  cadDrawing.mockResolvedValueOnce({ drawings: [original.drawing], uploads: [] })
  const view = render(<LocalCadProgress sessionId={sessionId} conversation={host} />)
  await screen.findByRole('button', { name: '检验特性' })
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({ action: 'local-history', sessionId })
  const publish = async (event: Parameters<Listener>[0]) => {
    await act(async () => { for (const listener of listeners) listener(event) })
  }
  return { view, publish }
}

async function inspect(version = original, session = sessionId) {
  cadDrawing.mockResolvedValueOnce(version.sheet)
  click('检验特性')
  await screen.findByRole('button', { name: '特征详情' })
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'inspection-read', sessionId: session, jobId: version.drawing.jobId })
  expect(screen.getByRole('dialog').getAttribute('data-details')).toBe('false')
  click('特征详情')
}

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

async function record() {
  await inspect()
  click('实测记录')
  await screen.findByLabelText('工序')
  fill('工序', scope.operation)
  fill('批次', scope.batch)
  fill('件号', scope.piece)
  cadDrawing.mockResolvedValueOnce({ ...target, page: 1, total: 0, rows: [] })
  click('查看测点')
  const input = await screen.findByLabelText(reading)
  fill('量具', '粗糙度仪')
  fill('量具编号', 'G-05')
  fill(reading, '1.520')
  return input
}

it.each(['local-completed', 'local-failed'])('出图进度及 %s 保留实测，保存归原图，重开读取当前图版', async (type) => {
  const { view, publish } = await mount()
  const input = await record()
  await publish(progress)
  expect(screen.getByText(progress.text)).toBeDefined()
  expect(screen.getByLabelText(reading)).toBe(input)
  const success = type === 'local-completed'
  if (success) cadDrawing.mockResolvedValueOnce({ drawings: [original.drawing, revised.drawing], uploads: [] })
  await publish(success ? completed : { ...progress, type, text: '回读失败' })
  expect(screen.getByLabelText(reading)).toBe(input)
  expect(input).toHaveProperty('value', '1.520')
  expect(screen.getAllByText('阀杆检验特性')).toHaveLength(1)
  expect(within(view.container).getAllByText('检验特性')).toHaveLength(1)
  expect(cadDrawing).toHaveBeenCalledTimes(success ? 4 : 3)
  cadDrawing.mockImplementationOnce((request) => {
    const parsed = measurementRequest.parse(request)
    if (parsed.action !== 'measurement-save') throw new Error('预期保存实测记录')
    const { action: _action, sessionId: _sessionId, ...submission } = parsed
    return Promise.resolve({ ...submission, id: randomUUID(), design: measurementDesignOf(original.sheet, item, position),
      operatorId: '12', createdAt: '2026-12-27T09:00:00Z', reason: 'UNKNOWN_CALIBRATION' })
  })
  click('保存')
  await screen.findByText('实测已保存')
  expect(cadDrawing.mock.calls.at(-1)?.[0]).toMatchObject({
    action: 'measurement-save', sessionId, ...target,
    input: { instrument: '粗糙度仪', gaugeId: 'G-05', reading: { kind: 'NUMBER', value: '1.520' } },
  })
  click('关闭')
  fireEvent.click(await screen.findByRole('button', { name: '返回图纸' }))
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  if (!success) expect(screen.getByRole('alert').textContent).toContain('本次出图失败')
  await inspect(success ? revised : original)
  expect(screen.getByText(success ? 'Ra 3.2' : 'Ra 1.6')).toBeDefined()
})

it('未打开检验时进度隐藏旧入口，附件历史滞后时直接检验刚完成的新版', async () => {
  const { publish } = await mount()
  await publish(progress)
  expect(screen.queryByRole('button', { name: '检验特性' })).toBeNull()
  cadDrawing.mockResolvedValueOnce({ drawings: [original.drawing], uploads: [] })
  await publish(completed)
  await inspect(revised)
  expect(screen.getByText('Ra 3.2')).toBeDefined()
})

it('出图中关闭检验后释放原图，新结果没有阀杆时不再提供旧入口', async () => {
  const { publish } = await mount()
  await inspect()
  await publish(progress)
  click('返回图纸')
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(screen.queryByText('检验特性')).toBeNull()
  const next = { jobId: ticketId, summary: '通用图纸', hasPdf: true }
  cadDrawing.mockResolvedValueOnce({ drawings: [original.drawing, next], uploads: [] })
  await publish({ ...next, sessionId, type: 'local-completed', text: next.summary })
  expect(screen.getByText(next.summary)).toBeDefined()
  expect(screen.queryByText('检验特性')).toBeNull()
})

it('进度中切会话清除实测草稿，旧会话的完成事件不影响新会话', async () => {
  const { view, publish } = await mount()
  await record()
  await publish(progress)
  cadDrawing.mockResolvedValueOnce(revised.drawing)
  view.rerender(<LocalCadProgress sessionId="other" />)
  await screen.findByRole('button', { name: '检验特性' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByLabelText(reading)).toBeNull()
  await publish({ ...completed, ...original.drawing, text: original.drawing.summary })
  expect(screen.getByText(revised.drawing.summary)).toBeDefined()
  await inspect(revised, 'other')
  click('实测记录')
  expect(await screen.findByLabelText('工序')).toHaveProperty('value', '')
})
