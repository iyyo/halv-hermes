// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RestoreSourcePreview } from '../src/client/cad-restore-source-preview.tsx'
import { restoreReviewCopy } from '../src/client/cad-restore-review-copy.ts'

const copy = restoreReviewCopy(true)
const page = { id: 'page-1', sourceAttachmentId: `sha256:${'a'.repeat(64)}`, pageNumber: 1,
  kind: 'image' as const, coordinateSpace: 'image-pixels' as const, width: 200, height: 100 }
const source = { data: 'aW1hZ2U=', mediaType: 'image/png', width: 200, height: 100 }
const api = vi.fn<(request: Record<string, unknown>) => Promise<unknown>>()
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  Object.defineProperty(window, 'dshDesktop', { configurable: true, value: { cadDrawing: api } })
  api.mockReset().mockResolvedValue(source)
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); Reflect.deleteProperty(window, 'dshDesktop') })

async function pdfPreview(bounds?: [number, number, number, number]) {
  render(<RestoreSourcePreview action="precision-image" sessionId="s1" jobId="j1" page={page} copy={copy}
    focusedRegion={bounds && { pageId: page.id, bounds }} />)
  const image = await screen.findByRole('img', { name: '原图预览 · 第 1 页' })
  const sheet = image.parentElement
  const panel = image.closest<HTMLElement>('[role="region"]')
  if (!panel || !sheet) throw new Error('Missing PDF viewport')
  // Model the 2:1 page at 440 px fit width and the 40vh limit in a 520 × 680 window.
  const scale = () => parseFloat(sheet.style.width) / 100
  Object.defineProperties(panel, {
    clientWidth: { value: 440 },
    clientHeight: { get: () => Math.min(272, 220 * scale()) },
    scrollWidth: { get: () => 440 * scale() },
    scrollHeight: { get: () => 220 * scale() },
  })
  return panel
}

function zoom(name = '放大') {
  fireEvent.click(screen.getByRole('button', { name }))
}

function expectOffset(panel: HTMLElement, left: number, top: number) {
  expect(panel.scrollLeft).toBeCloseTo(left)
  expect(panel.scrollTop).toBeCloseTo(top)
}

it('对照 PDF 连续放大到 200% 和缩小时均以左侧外圆中心为锚点', async () => {
  const panel = await pdfPreview([50, 40, 90, 80])
  zoom()
  expectOffset(panel, 11, 62)
  zoom()
  expect(screen.getByLabelText('缩放比例').textContent).toBe('200%')
  expectOffset(panel, 88, 128)
  zoom('缩小')
  expectOffset(panel, 11, 62)
  expect(api).toHaveBeenCalledTimes(1)
})

it('手动滚离高亮中心后即使仍露出部分外圆，继续放大也保留视口中心', async () => {
  const panel = await pdfPreview([50, 40, 90, 80])
  zoom()
  zoom()
  fireEvent.scroll(panel, { target: { scrollLeft: 340, scrollTop: 104 } })
  zoom()
  expectOffset(panel, 480, 164)
  fireEvent.scroll(panel, { target: { scrollLeft: 60, scrollTop: 20 } })
  zoom()
  expectOffset(panel, 116, 51.2)
})

it('无选区的 PDF 缩放保留手动滚动后的视口中心', async () => {
  const panel = await pdfPreview()
  zoom()
  fireEvent.scroll(panel, { target: { scrollLeft: 50, scrollTop: 20 } })
  zoom()
  expectOffset(panel, 140, 72)
})

it('requests the owned source image, preserves intrinsic proportions and maps source bounds to percentages', async () => {
  render(<RestoreSourcePreview sessionId="s1" jobId="j1" page={page} copy={copy}
    focusedRegion={{ pageId: 'page-1', bounds: [20, 25, 80, 75] }} />)
  const image = await screen.findByRole('img', { name: '原图预览 · 第 1 页' })
  expect(api).toHaveBeenCalledWith({ action: 'restore-source-image', sessionId: 's1', jobId: 'j1', pageId: 'page-1' })
  expect(image.getAttribute('src')).toBe('data:image/png;base64,aW1hZ2U=')
  expect(image.getAttribute('width')).toBe('200')
  expect(image.getAttribute('height')).toBe('100')
  const region = screen.getByRole('img', { name: '当前来源位置框' })
  expect(region.getAttribute('style')).toBe('left: 10%; top: 25%; width: 30%; height: 50%;')
  fireEvent.click(screen.getByRole('button', { name: '放大' }))
  expect(screen.getByLabelText('缩放比例').textContent).toBe('150%')
  expect(image.parentElement?.style.width).toBe('150%')
  fireEvent.click(screen.getByRole('button', { name: '适合宽度' }))
  expect(image.parentElement?.style.width).toBe('100%')
})

it('shows a recoverable preview failure while discarding stale task image responses', async () => {
  let resolveOld!: (value: unknown) => void
  api.mockImplementation(request => request.sessionId === 'old' ? new Promise((resolve) => { resolveOld = resolve }) : Promise.reject(new Error('missing_source')))
  const view = render(<RestoreSourcePreview sessionId="old" jobId="j1" page={page} copy={copy} />)
  view.rerender(<RestoreSourcePreview sessionId="new" jobId="j1" page={page} copy={copy} />)
  await screen.findByText(copy.previewUnavailable)
  await act(async () => { resolveOld(source) })
  expect(screen.queryByRole('img')).toBeNull()
  api.mockResolvedValue(source)
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  await screen.findByRole('img', { name: '原图预览 · 第 1 页' })
})

it('reports image decoding errors and hides unrelated page regions', async () => {
  render(<RestoreSourcePreview sessionId="s1" jobId="j1" page={page} copy={copy}
    focusedRegion={{ pageId: 'other-page', bounds: [20, 25, 80, 75] }} />)
  const image = await screen.findByRole('img', { name: '原图预览 · 第 1 页' })
  expect(screen.queryByRole('img', { name: copy.highlightedRegion })).toBeNull()
  fireEvent.error(image)
  await screen.findByText(copy.previewUnavailable)
  expect(screen.queryByRole('img')).toBeNull()
})
