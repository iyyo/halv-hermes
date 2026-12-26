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
  api.mockImplementation(request => request.sessionId === 'old' ? new Promise(resolve => { resolveOld = resolve }) : Promise.reject(new Error('missing_source')))
  const view = render(<RestoreSourcePreview sessionId="old" jobId="j1" page={page} copy={copy} />)
  view.rerender(<RestoreSourcePreview sessionId="new" jobId="j1" page={page} copy={copy} />)
  await screen.findByText(copy.previewUnavailable)
  await act(async () => resolveOld(source))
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
