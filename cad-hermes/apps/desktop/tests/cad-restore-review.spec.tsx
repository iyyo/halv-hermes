// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CadRestoreReview } from '../src/client/cad-restore-review.tsx'
import { readRestoreDraft, readRestoreDrafts, validRestoreDimensions } from '../src/client/cad-restore-review-types.ts'

const sourceId = `sha256:${'a'.repeat(64)}`
const recognition = {
  schemaVersion: 1, units: 'mm',
  sourceFiles: [{ attachmentId: sourceId, sha256: 'a'.repeat(64), name: 'valve.pdf', bytes: 100, format: 'pdf' }],
  pages: [{ id: 'page-1', sourceAttachmentId: sourceId, pageNumber: 2, kind: 'raster-pdf', coordinateSpace: 'image-pixels', width: 100, height: 100 }],
  entities: [{ id: 'line-1', pageId: 'page-1', geometry: { type: 'line', start: [0, 0], end: [20, 0] },
    sourceRegion: { pageId: 'page-1', bounds: [1, 2, 30, 40] }, confidence: .65 }],
  dimensions: [{ id: 'dim-1', pageId: 'page-1', kind: 'linear', value: 20, unit: 'mm', source: 'printed-dimension',
    sourceRegion: { pageId: 'page-1', bounds: [1, 2, 30, 40] }, confidence: .65 }],
}
const summary = { jobId: 'job-1', revision: 1, state: 'awaiting_review', name: 'valve.pdf', entityCount: 1, dimensionCount: 1 }
const initialDraft = { jobId: 'job-1', revision: 1, state: 'awaiting_review', recognition,
  dimensionReviews: { 'dim-1': 'needs_review' }, entityReviews: { 'line-1': 'needs_review' },
  partReviews: { 'part-unknown-entity-line-1': 'needs_review', 'part-unknown-dimension-dim-1': 'needs_review' },
  calibrationMode: 'unknown' }
let listener: ((event: { sessionId: string; type: string }) => void) | undefined
const api = vi.fn<(request: Record<string, unknown>) => Promise<unknown>>()
const originalAnimate = Object.getOwnPropertyDescriptor(Element.prototype, 'animate')
const originalAnimations = Object.getOwnPropertyDescriptor(Element.prototype, 'getAnimations')

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((accept) => { resolve = accept })
  return { promise, resolve }
}

beforeEach(() => {
  document.documentElement.lang = 'zh-CN'
  // Animate UI checks the selected item's indicator against this browser SVG type.
  if (!window.SVGGeometryElement) vi.stubGlobal('SVGGeometryElement', class extends SVGElement {})
  // jsdom does not expose the Web Animations query used by the real option highlight.
  Object.defineProperty(Element.prototype, 'getAnimations', { configurable: true, value: () => [] })
  Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: () => ({
    cancel: vi.fn(), finish: vi.fn(), finished: Promise.resolve(), playState: 'finished', onfinish: null,
  }) })
  vi.stubGlobal('matchMedia', (query: string) => ({ media: query, matches: query.includes('prefers-reduced-motion'), onchange: null,
    addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn() }))
  api.mockReset()
  api.mockImplementation(async request => request.action === 'restore-drafts' ? [summary] : initialDraft)
  Object.defineProperty(window, 'dshDesktop', { configurable: true, value: {
    cadDrawing: api,
    cadDrawingSubscribe: (callback: typeof listener) => { listener = callback; return () => { listener = undefined } },
  } })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  listener = undefined
  if (originalAnimations) Object.defineProperty(Element.prototype, 'getAnimations', originalAnimations)
  else Reflect.deleteProperty(Element.prototype, 'getAnimations')
  if (originalAnimate) Object.defineProperty(Element.prototype, 'animate', originalAnimate)
  else Reflect.deleteProperty(Element.prototype, 'animate')
  Reflect.deleteProperty(window, 'dshDesktop')
})

it('shows original page coordinates and submits all edited dimension fields once', async () => {
  const pending = deferred<unknown>()
  api.mockImplementation(async (request) => {
    if (request.action === 'restore-drafts') return [summary]
    if (request.action === 'restore-review') return pending.promise
    return initialDraft
  })
  render(<CadRestoreReview sessionId="session-1" />)
  const value = await screen.findByLabelText('尺寸值')
  expect(screen.getAllByText(/位置框 \[1, 2, 30, 40\] 像素/u).every(item => item.textContent?.includes('65%'))).toBe(true)
  expect(screen.getAllByText(/第 2 页/u).length).toBeGreaterThan(0)
  fireEvent.change(value, { target: { value: '24' } })
  fireEvent.click(screen.getByLabelText('确认此尺寸'))
  const button = screen.getByRole('button', { name: '保存确认' })
  fireEvent.click(button)
  fireEvent.click(button)
  expect(api.mock.calls.filter(([request]) => request.action === 'restore-review')).toHaveLength(1)
  expect(api).toHaveBeenCalledWith({ action: 'restore-review', sessionId: 'session-1', jobId: 'job-1', revision: 1,
    units: 'mm', dimensions: [{ id: 'dim-1', value: 24, unit: 'mm', accepted: true }], entityReviews: {},
    partReviews: { 'part-unknown-entity-line-1': 'needs_review', 'part-unknown-dimension-dim-1': 'needs_review' } })
  expect(screen.getByRole('button', { name: '正在保存' })).toHaveProperty('disabled', true)
  expect(await screen.findByText('原图预览暂不可用，可继续按来源坐标核对和编辑尺寸')).toBeTruthy()
  await act(async () => { pending.resolve({ ...initialDraft, revision: 2, state: 'reviewed' }) })
})

it('requires a saved review before generation and locks actions after acknowledgement', async () => {
  const reviewed = { ...initialDraft, state: 'reviewed' }
  api.mockImplementation(async (request) => {
    if (request.action === 'restore-drafts') return [summary]
    if (request.action === 'restore-generate') return { jobId: 'job-1', state: 'generating' }
    return reviewed
  })
  render(<CadRestoreReview sessionId="session-1" />)
  const generate = await screen.findByRole('button', { name: '按图像比例生成 DWG' })
  await waitFor(() => { expect(generate).toHaveProperty('disabled', false) })
  fireEvent.change(screen.getByLabelText('尺寸值'), { target: { value: '25' } })
  expect(generate).toHaveProperty('disabled', true)
  cleanup()
  render(<CadRestoreReview sessionId="session-1" />)
  fireEvent.click(await screen.findByRole('button', { name: '按图像比例生成 DWG' }))
  await screen.findByText(/正在生成 DWG/u)
  expect(screen.getByRole('button', { name: '按图像比例生成 DWG' })).toHaveProperty('disabled', true)
  expect(api).toHaveBeenCalledWith({ action: 'restore-generate', sessionId: 'session-1', jobId: 'job-1', revision: 1, mode: 'estimated' })
})

it('generates model-calibrated output using the explicitly selected confirmed measurement', async () => {
  const reviewed = { ...initialDraft, state: 'reviewed', dimensionReviews: { 'dim-1': 'accepted' },
    partReviews: { 'part-unknown-entity-line-1': 'accepted' as const, 'part-unknown-dimension-dim-1': 'accepted' as const },
    recognition: { ...recognition, dimensions: recognition.dimensions.map(item => ({ ...item,
      measurement: { start: [10, 10], end: [30, 10], angle: 0 },
    })) } }
  api.mockImplementation(async (request) => {
    if (request.action === 'restore-drafts') return [{ ...summary, state: 'reviewed' }]
    if (request.action === 'restore-generate') return { jobId: 'job-1', state: 'generating' }
    return reviewed
  })
  render(<CadRestoreReview sessionId="session-1" />)
  const generate = await screen.findByRole('button', { name: '按基准生成 DWG' })
  expect(generate).toHaveProperty('disabled', true)
  fireEvent.click(screen.getByRole('combobox', { name: '选择已确认的基准尺寸' }))
  fireEvent.click(await screen.findByRole('option', { name: 'dim-1 · 20 mm' }))
  await waitFor(() => { expect(generate).toHaveProperty('disabled', false) })
  fireEvent.click(generate)
  await screen.findByText(/正在生成 DWG/u)
  expect(api).toHaveBeenCalledWith({ action: 'restore-generate', sessionId: 'session-1', jobId: 'job-1', revision: 1,
    mode: 'model_calibrated', baselineDimensionId: 'dim-1' })
  expect(screen.getByRole('button', { name: '按基准生成 DWG' })).toHaveProperty('disabled', true)
})

it('keeps current edits visible when a newer revision arrives and refreshes only for its session', async () => {
  let latest = summary
  api.mockImplementation(async request => request.action === 'restore-drafts' ? [latest] : initialDraft)
  render(<CadRestoreReview sessionId="session-1" />)
  fireEvent.change(await screen.findByLabelText('尺寸值'), { target: { value: '31' } })
  const before = api.mock.calls.length
  act(() => listener?.({ sessionId: 'other-session', type: 'restore-updated' }))
  expect(api).toHaveBeenCalledTimes(before)
  latest = { ...summary, revision: 2 }
  act(() => listener?.({ sessionId: 'session-1', type: 'restore-updated' }))
  await screen.findByText('识别稿已有新修订，请重新读取后核对当前修改')
  expect(screen.getByLabelText('尺寸值')).toHaveProperty('value', '31')
  expect(screen.getByRole('button', { name: '保存确认' })).toHaveProperty('disabled', true)
})

it('discards an old session response when switching conversations', async () => {
  const pending = deferred<unknown>()
  api.mockImplementation(async request => request.sessionId === 'old' ? pending.promise : [])
  const view = render(<CadRestoreReview sessionId="old" />)
  await act(async () => { view.rerender(<CadRestoreReview sessionId="new" />) })
  expect(view.container.childElementCount).toBe(0)
  await act(async () => { pending.resolve([summary]) })
  expect(screen.queryByLabelText('尺寸值')).toBeNull()
  expect(api.mock.calls.filter(([request]) => request.action === 'restore-draft')).toHaveLength(0)
  api.mockImplementation(async request => request.action === 'restore-drafts' ? [summary] : initialDraft)
  act(() => listener?.({ sessionId: 'new', type: 'restore-updated' }))
  const field = await screen.findByLabelText('尺寸值')
  fireEvent.change(field, { target: { value: '33' } })
  const toggle = screen.getByRole('button', { name: '检查识别结果' })
  fireEvent.click(toggle)
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(toggle)
  expect(screen.getByLabelText('尺寸值')).toHaveProperty('value', '33')
})

it('refreshes terminal task details so the live card displays the actual generation error', async () => {
  let state = 'generating'
  api.mockImplementation(async (request) => {
    if (request.action === 'restore-drafts') return [{ ...summary, state }]
    return { ...initialDraft, state, ...(state === 'failed' ? { error: 'CAD 正在处理绘图，请稍后重试。' } : {}) }
  })
  render(<CadRestoreReview sessionId="session-1" />)
  await screen.findByText(/正在生成 DWG/u)
  state = 'failed'
  act(() => listener?.({ sessionId: 'session-1', type: 'restore-updated' }))
  expect((await screen.findByText('CAD 正在处理绘图，请稍后重试。')).getAttribute('role')).toBe('alert')
  expect(api.mock.calls.filter(([request]) => request.action === 'restore-draft')).toHaveLength(2)
})

it('reports read failures and allows retry through the same IPC', async () => {
  api.mockRejectedValueOnce(new Error('journal_unavailable'))
  render(<CadRestoreReview sessionId="session-1" />)
  await screen.findByText('识别稿读取失败，请重试')
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  await screen.findByLabelText('尺寸值')
  expect(api).toHaveBeenCalledWith({ action: 'restore-draft', sessionId: 'session-1', jobId: 'job-1' })
})

it('locates a dimension on the original image without changing its editable value', async () => {
  api.mockImplementation(async (request) => {
    if (request.action === 'restore-drafts') return [summary]
    if (request.action === 'restore-source-image') return { data: 'aW1hZ2U=', mediaType: 'image/png', width: 100, height: 100 }
    return initialDraft
  })
  render(<CadRestoreReview sessionId="session-1" />)
  await screen.findByRole('img', { name: '原图预览 · 第 2 页' })
  expect(screen.queryByRole('img', { name: '当前来源位置框' })).toBeNull()
  fireEvent.click(screen.getAllByRole('button', { name: '查看原图位置' })[0])
  const region = screen.getByRole('img', { name: '当前来源位置框' })
  expect(Number.parseFloat(region.style.left)).toBeCloseTo(1)
  expect(Number.parseFloat(region.style.top)).toBeCloseTo(2)
  expect(Number.parseFloat(region.style.width)).toBeCloseTo(29)
  expect(Number.parseFloat(region.style.height)).toBeCloseTo(38)
  expect(screen.getByLabelText('尺寸值')).toHaveProperty('value', '20')
})

it('shows a persisted generation-stage error with the retained-file status', async () => {
  api.mockImplementation(async request => request.action === 'restore-drafts' ? [{ ...summary, state: 'failed' }] :
    { ...initialDraft, state: 'failed', error: 'DWG 回读失败，请核对原稿' })
  render(<CadRestoreReview sessionId="session-1" />)
  await screen.findByText('DWG 回读失败，请核对原稿')
  expect(screen.getByText('DWG 回读失败，请核对原稿').getAttribute('role')).toBe('alert')
  expect(screen.getByText(/已产生的文件保留在本机/u)).toBeTruthy()
})

it('rejects another task response and invalid dimension edits at the renderer boundary', () => {
  expect(() => readRestoreDraft(initialDraft, 'other-job')).toThrow('invalid_restore_draft_identity')
  expect(() => readRestoreDrafts([summary, summary])).toThrow('invalid_restore_draft_list')
  expect(validRestoreDimensions([{ id: 'd', value: '', unit: 'mm', accepted: false }])).toBe(false)
  expect(validRestoreDimensions([{ id: 'd', value: 'Infinity', unit: 'mm', accepted: false }])).toBe(false)
  expect(validRestoreDimensions([{ id: 'd', value: '2', unit: 'unknown', accepted: true }])).toBe(false)
  expect(validRestoreDimensions([{ id: 'd', value: '2', unit: 'mm', accepted: true }])).toBe(true)

  const legacyDraft = { ...initialDraft }
  Reflect.deleteProperty(legacyDraft, 'partReviews')
  expect(readRestoreDraft(legacyDraft, 'job-1').partReviews).toEqual({})
})
