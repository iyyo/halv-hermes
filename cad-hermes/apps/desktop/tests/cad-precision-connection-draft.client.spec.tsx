// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { PrecisionReview } from '../src/cad-precision-contract.ts'
import { CadPrecisionReview } from '../src/client/cad-precision-review.tsx'
import { choose, fill } from './cad-flange-group-controls.fixture.ts'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const handles = ['A', 'B', 'C', 'D']
const geometry: NonNullable<PrecisionReview['connectionGeometry']> = {
  version: 1, units: 'mm', sourceLayer: 'A', confidence: 1,
  connectionEnd: {
    id: 'end', view: 'end', center: [0, 0], bounds: [-100, -100, 100, 100],
    outer: { handle: '1', diameter: 200 }, bore: { handle: '2', diameter: 132 },
    pitch: { handle: '3', diameter: 160, source: 'geometry' }, holeDiameter: 18, holeCount: 4,
    holes: handles.map((handle, index) => ({
      handle, center: [80 * Math.cos(index * Math.PI / 2), 80 * Math.sin(index * Math.PI / 2)],
      radius: 9, angleDegrees: index * 90,
    })),
    entityHandles: ['1', '2', '3', ...handles],
  },
  dimensions: [
    { name: 'D', value: 200, handles: ['1'] }, { name: 'D1', value: 160, handles: ['3'] },
    { name: 'D2', value: 132, handles: ['2'] }, { name: 'holeCount', value: 4, handles },
    { name: 'holeDiameter', value: 18, handles },
  ],
  tableChecks: [], projectionCandidates: [],
  sectionView: { id: 'section', view: 'section', layer: 'A', handles: [], bounds: null },
}
const sessionId = 'connection'
const jobId = 'a'.repeat(64)
const review: PrecisionReview = {
  name: 'valve.dwg', jobId, revision: 3, units: 'mm', rows: [], decisions: [],
  connectionGeometry: geometry, connectionDraft: true,
}
const title = '从连接端新建法兰'
const preview = '首版预览 · 端视图'
const submit = '确认均布通孔并生成首版'
const bore = '实际中心孔直径 (mm)'

beforeEach(() => {
  vi.stubGlobal('dshDesktop', { cadDrawing })
})

async function open(source = review, ...others: PrecisionReview[]) {
  cadDrawing.mockResolvedValueOnce([source, ...others])
  render(<CadPrecisionReview sessionId={sessionId} />)
  await selectOrder()
}

async function selectOrder() {
  const trigger = await screen.findByRole('button', { name: title })
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  click(title)
  expect(button(submit)).toHaveProperty('disabled', true)
  await choose('首孔', '90° · 句柄 B')
  await choose('编号方向', '顺时针')
  expect(button(submit)).toHaveProperty('disabled', true)
  expect(screen.queryByRole('button', { name: preview })).toBeNull()
}

function lastDrawingId() {
  return (cadDrawing.mock.calls.at(-1)?.[0] as { requestId: string }).requestId
}

it('选齐后首版预览默认展开且可折叠，独立首版仅提交一次且无厚度', async () => {
  await open()
  await choose('D2 含义', '中心孔直径')
  expect(screen.queryByRole('spinbutton')).toBeNull()
  expect(button(preview).getAttribute('aria-expanded')).toBe('true')
  const drawing = screen.getByRole('img', { name: preview })
  expect(drawing.querySelector('[data-feature-id="bore"]')?.getAttribute('r')).toBe('66')
  expect(drawing.querySelectorAll('[data-feature-id="holes"]')).toHaveLength(4)
  expect(screen.getByText(/顺时针 · 首孔（双圈）90° → 第 2 孔 0°/u)).toBeTruthy()
  click(preview)
  expect(button(preview).getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByRole('img', { name: preview })).toBeNull()
  click(preview)
  expect(screen.getByRole('img', { name: preview })).toBeTruthy()
  const result = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(result.promise)
  click(submit)
  expect(button('正在生成…')).toHaveProperty('disabled', true)
  expect(screen.getByRole('combobox', { name: 'D2 含义' })).toHaveProperty('disabled', true)
  click('正在生成…')
  const requestId = lastDrawingId()
  await act(async () => { result.resolve({ jobId: requestId }) })
  expect(screen.getByText(/法兰首版已生成/u)).toBeTruthy()
  expect(button(submit)).toHaveProperty('disabled', true)
  expect(cadDrawing).toHaveBeenCalledTimes(2)
  expect(cadDrawing).toHaveBeenLastCalledWith({
    action: 'precision-flange-draw', sessionId, jobId, revision: 3, requestId,
    confirmThrough: true, firstHandle: 'B', direction: 'clockwise', connection: { d2Role: 'bore', boreDiameter: 132 },
  })
  await choose('编号方向', '逆时针')
  expect(button(submit)).toHaveProperty('disabled', false)
  expect(screen.queryByText(/法兰首版已生成/u)).toBeNull()
})

it('其他直径须另填小于 D2 的正值，重试沿用请求号，编辑后重新分配', async () => {
  await open()
  await choose('D2 含义', '其他直径')
  expect(button(submit)).toHaveProperty('disabled', true)
  for (const value of ['0', '132', '140']) {
    fill(bore, value)
    expect(screen.getByRole('alert').textContent).toContain('小于 D2')
    expect(button(submit)).toHaveProperty('disabled', true)
  }
  fill(bore, '100.5')
  const drawing = screen.getByRole('img', { name: preview })
  expect(drawing.querySelector('[data-feature-id="bore"]')?.getAttribute('r')).toBe('50.25')
  click(preview)
  cadDrawing.mockRejectedValueOnce(new Error('failed')).mockResolvedValue({})
  async function attempt() {
    click(submit)
    await screen.findByText('法兰首版生成失败，请重试。')
    return cadDrawing.mock.calls.at(-1)?.[0] as { requestId: string }
  }
  const first = await attempt()
  expect(first).toMatchObject({ connection: { d2Role: 'other', boreDiameter: 100.5 } })
  expect(await attempt()).toEqual(first)
  fill(bore, '101')
  expect(button(preview).getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByRole('alert')).toBeNull()
  const next = await attempt()
  expect(next.requestId).not.toBe(first.requestId)
  expect(next).toMatchObject({ connection: { d2Role: 'other', boreDiameter: 101 } })
  await choose('D2 含义', '中心孔直径')
  expect((await attempt()).requestId).not.toBe(next.requestId)
  await choose('D2 含义', '其他直径')
  expect(screen.getByRole('spinbutton', { name: bore })).toHaveProperty('value', '')
})

it('切换图纸后忽略旧回执，串号时可用本次请求号重试', async () => {
  const other = { ...review, jobId: 'b'.repeat(64), name: 'other.dwg' }
  await open(review, other)
  await choose('D2 含义', '中心孔直径')
  const previous = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(previous.promise)
  click(submit)
  const previousId = lastDrawingId()
  await choose('选择图纸', other.name)
  await selectOrder()
  await choose('D2 含义', '中心孔直径')
  const current = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(current.promise)
  click(submit)
  const currentId = lastDrawingId()
  expect(currentId).not.toBe(previousId)
  expect(cadDrawing).toHaveBeenLastCalledWith(expect.objectContaining({ jobId: other.jobId }))
  await act(async () => { previous.resolve({ jobId: previousId }) })
  expect(button('正在生成…')).toHaveProperty('disabled', true)
  await act(async () => { current.resolve({ jobId: previousId }) })
  expect(screen.queryByText(/法兰首版已生成/u)).toBeNull()
  expect(screen.getByText('法兰首版生成失败，请重试。')).toBeTruthy()
  cadDrawing.mockResolvedValueOnce({ jobId: currentId })
  click(submit)
  await screen.findByText(/法兰首版已生成/u)
  expect(lastDrawingId()).toBe(currentId)
})

it('换版清空选择，缺少新建许可或连接端几何时隐藏入口', async () => {
  await open()
  await choose('D2 含义', '中心孔直径')
  cadDrawing.mockResolvedValueOnce([{ ...review, revision: 4 }])
  click('刷新')
  await waitFor(() => { expect(button(title).getAttribute('aria-expanded')).toBe('false') })
  click(title)
  expect(screen.getByRole('combobox', { name: '首孔' }).textContent).toContain('选择首孔')
  expect(button(submit)).toHaveProperty('disabled', true)
  cadDrawing.mockResolvedValueOnce([{ ...review, revision: 5, connectionDraft: undefined }])
  click('刷新')
  await waitFor(() => { expect(screen.queryByRole('button', { name: title })).toBeNull() })
  cadDrawing.mockResolvedValueOnce([{ ...review, revision: 6, connectionGeometry: undefined,
    titleEvidence: { dwg: [], pdf: [], pdfPageText: [true] } }])
  click('刷新')
  await screen.findByRole('button', { name: '对照 PDF' })
  expect(screen.queryByRole('button', { name: title })).toBeNull()
})

it('几何校验失败时显示原因，禁止预览和提交', async () => {
  await open({ ...review, connectionGeometry: { ...geometry, dimensions: geometry.dimensions.slice(0, 4) } })
  await choose('D2 含义', '中心孔直径')
  expect(screen.getByRole('alert').textContent).toContain('连接端几何')
  expect(screen.queryByRole('button', { name: preview })).toBeNull()
  expect(button(submit)).toHaveProperty('disabled', true)
  expect(cadDrawing).toHaveBeenCalledTimes(1)
})
