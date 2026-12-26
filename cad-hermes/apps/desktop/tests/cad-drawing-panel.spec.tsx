// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { DraftRetry, nativeDiagnosis, NativeConnection } from '../src/client/cad-drawing-native.tsx'
import { DrawingForm } from '../src/client/cad-drawing-form.tsx'
import { drawingCopy } from '../src/client/CadDrawingCard.tsx'
import type { CadNativeStatus } from '../src/cad-native-status.ts'
import { LocalCadProgress } from '../src/client/cad-local-progress.tsx'

it('previews the verified PDF separately from downloading or revealing the drawing', async () => {
  vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: true, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn() }))
  const path = 'C:/Documents/HALV-CAD-abc/总装图 DN80.pdf'
  const cadDrawing = vi.fn(async (request: { action: string; format?: string }) => {
    if (request.action === 'local-open' && request.format === 'pdf') return path
    return { summary: 'DWG 已生成', jobId: 'drawing', hasPdf: true }
  })
  const preview = vi.fn((event: Event) => event.preventDefault())
  window.addEventListener('halv-cad-preview-pdf', preview)
  vi.stubGlobal('dshDesktop', { cadDrawing })
  const view = render(<LocalCadProgress sessionId="plate" />)
  try {
    const folder = await screen.findByRole('button', { name: '打开所在文件夹' })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '预览 PDF' })) })
    expect(preview).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ detail: { sessionId: 'plate', path } }))
    expect(screen.queryByRole('alert')).toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下载 DWG 源文件' })) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下载 PDF' })) })
    await act(async () => { fireEvent.click(folder) })
    expect(cadDrawing.mock.calls).toEqual([
      [{ action: 'local-result', sessionId: 'plate' }],
      [{ action: 'local-open', sessionId: 'plate', jobId: 'drawing', format: 'pdf' }],
      [{ action: 'local-download', sessionId: 'plate', jobId: 'drawing', format: 'dwg' }],
      [{ action: 'local-download', sessionId: 'plate', jobId: 'drawing', format: 'pdf' }],
      [{ action: 'local-open', sessionId: 'plate', jobId: 'drawing', format: 'folder' }],
    ])
    cadDrawing.mockRejectedValueOnce(new Error('file moved'))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '预览 PDF' })) })
    expect(screen.getByRole('alert').textContent).toContain('无法预览 PDF')
    expect(preview).toHaveBeenCalledOnce()
  } finally {
    window.removeEventListener('halv-cad-preview-pdf', preview)
    view.unmount()
    vi.unstubAllGlobals()
  }
})

it('prioritizes live drawing completion over late history and removes stale file actions', async () => {
  vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: true, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn() }))
  let notify!: (event: unknown) => void
  let finish!: (value: unknown) => void
  const cadDrawing = vi.fn(() => new Promise(resolve => { finish = resolve }))
  vi.stubGlobal('dshDesktop', { cadDrawing, cadDrawingSubscribe: (listener: typeof notify) => { notify = listener } })
  const view = render(<LocalCadProgress sessionId="plate" />)
  const event = { type: 'local-completed', sessionId: 'plate', jobId: 'new', text: '已生成', hasPdf: true }
  try {
    await act(async () => {
      notify(event)
      finish({ jobId: 'old', summary: '旧图', hasPdf: false })
    })
    expect(screen.getByRole('button', { name: '下载 PDF' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '预览 PDF' })).toBeTruthy()
    act(() => notify({ ...event, type: 'local-progress', jobId: 'next', text: '正在回读' }))
    expect(screen.queryByRole('button')).toBeNull()
    act(() => notify({ ...event, jobId: 'next', hasPdf: false }))
    expect(screen.queryByRole('button', { name: '下载 PDF' })).toBeNull()
    expect(screen.queryByRole('button', { name: '预览 PDF' })).toBeNull()
    expect(screen.getByRole('button', { name: '下载 DWG 源文件' })).toBeTruthy()
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
})

it('shows draft verification before retry and removes retry after cancellation', () => {
  const retry = vi.fn()
  const { rerender, unmount } = render(<DraftRetry zh={false} ready={false} cancelled={false} retry={retry} />)
  expect(screen.getByRole('alert').textContent).toContain('needs verification')
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Verify and retry draft' }).disabled).toBe(true)
  rerender(<DraftRetry zh={false} ready={true} cancelled={false} retry={retry} />)
  fireEvent.click(screen.getByRole('button', { name: 'Verify and retry draft' }))
  expect(retry).toHaveBeenCalledTimes(1)
  rerender(<DraftRetry zh={false} ready={true} cancelled={true} retry={retry} />)
  expect(screen.queryByRole('button')).toBeNull()
  unmount()
})

it.each([
  ['installation_missing', 'drawing component was not found', 'CAD-INSTALL'],
  ['signature_rejected', 'CAD bridge failed its release-signature check', 'CAD-BRIDGE-SIGNATURE'],
  ['version_rejected', 'version validation failed', 'CAD-VERSION'],
  ['architecture_rejected', 'executable architecture is unsupported', '64-bit version'],
  ['instance_start_failed', 'instance could not start', 'CAD-START'],
  ['startup_timeout', 'startup timed out', 'CAD-TIMEOUT'],
  ['pipe_peer_rejected', 'process identity could not be verified', 'CAD-PEER'],
  ['pipe_handshake_failed', 'connection could not be verified', 'CAD-HANDSHAKE'],
  ['probe_failed', 'disposable drawing and save check failed', 'CAD-PROBE'],
  ['connection_lost', 'connection was lost', 'CAD-CONNECTION'],
  ['unknown', 'setup did not complete', 'CAD-UNKNOWN'],
] as const)('shows actionable CAD diagnostic for %s', (failure, message, supportCode) => {
  const status: CadNativeStatus = { state: 'bridge_disconnected', candidates: [], failure }
  expect(nativeDiagnosis(status)).toContain(message)
  expect(nativeDiagnosis(status)).toContain(supportCode)
})

it('shows an AutoCAD executable signature warning without blocking the bridge connection', () => {
  const status: CadNativeStatus = { state: 'detected', candidates: [{ product: 'AutoCAD 2026', version: '25.1',
    bits: 64, signature: 'HashMismatch', publisherVerified: false }] }
  expect(nativeDiagnosis(status)).toContain('Authenticode status is abnormal')
  expect(nativeDiagnosis(status)).toContain('may still be attempted')
  expect(nativeDiagnosis(status)).toContain('bridge signature, pipe identity and probe checks remain enforced')
  expect(nativeDiagnosis({ ...status, failure: 'signature_rejected' })).toContain('CAD bridge failed its release-signature check')
})

it('explains an incomplete AutoCAD installation record', () => {
  const status: CadNativeStatus = { state: 'detected', candidates: [{ product: 'AutoCAD 2026', version: 'R25.1',
    bits: null, signature: 'MissingExecutable', publisherVerified: false }] }
  expect(nativeDiagnosis(status)).toContain('drawing component was not found')
  expect(nativeDiagnosis(status)).toContain('CAD-INSTALL')
})

it('keeps ordinary conversations free of flange controls and AutoCAD checks across sessions', async () => {
  vi.useFakeTimers()
  const cadDrawing = vi.fn(async (request: { action: string; sessionId: string }) => {
    if (request.action === 'local-result') {
      if (request.sessionId === 'session-b') return { jobId: 'job', summary: '已生成', hasPdf: true }
      return undefined
    }
    return []
  })
  vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: true, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn() }))
  vi.stubGlobal('dshDesktop', { cadDrawing })
  const host = document.createElement('div')
  host.dataset.conversationContent = ''
  host.dataset.conversationSession = 'session-a'
  host.dataset.contentPhase = 'settling'
  const seat = document.createElement('div')
  seat.dataset.composerSeat = ''
  host.append(seat)
  document.body.append(host)
  try {
    await act(async () => { await import('../src/client/cad-drawing-panel.tsx') })
    expect(seat.childElementCount).toBe(0)
    await act(async () => { host.dataset.contentPhase = 'hero' })
    expect(seat.childElementCount).toBe(0)
    expect(cadDrawing).not.toHaveBeenCalled()
    await act(async () => { host.dataset.contentPhase = 'active' })
    expect(seat.textContent).toBe('')
    expect(screen.queryByRole('button', { name: 'CAD drawing' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Review recognition' })).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
    expect(cadDrawing.mock.calls.filter(([request]) => request.action === 'list')).toHaveLength(1)
    expect(cadDrawing).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'status' }))
    await act(async () => { host.dataset.conversationSession = 'session-b' })
    expect(cadDrawing).toHaveBeenCalledWith({ action: 'list', sessionId: 'session-b' })
    await act(async () => { document.documentElement.lang = 'zh-CN' })
    expect(screen.queryByText('CAD 绘图')).toBeNull()
    expect(screen.queryByText('AutoCAD 未就绪')).toBeNull()
    expect(screen.getByRole('button', { name: '预览 PDF' })).toBeTruthy()
    await act(async () => { host.dataset.contentPhase = 'hero' })
    expect(seat.childElementCount).toBe(0)
    await act(async () => { host.dataset.contentPhase = 'active' })
    expect(screen.getAllByRole('button', { name: '下载 DWG 源文件' })).toHaveLength(1)
    expect(cadDrawing).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'status' }))
  } finally {
    vi.useRealTimers()
    await act(async () => { host.remove() })
    document.documentElement.removeAttribute('lang')
    window.dispatchEvent(new Event('pagehide'))
    vi.unstubAllGlobals()
  }
})

it('keeps signature diagnostics and explicit connection available for existing tasks', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  const native: CadNativeStatus = { state: 'detected', candidates: [{ product: 'AutoCAD R25.1', version: 'R25.1.60.0.0',
    bits: 64, signature: 'HashMismatch', publisherVerified: false }] }
  const connect = vi.fn()
  const view = render(<NativeConnection zh={false} native={native} checking={false} ready={false}
    connect={connect} unavailable="AutoCAD is not ready" />)
  try {
    const warning = screen.getByRole('button', { name: 'Signature warning' })
    expect(warning.getAttribute('aria-expanded')).toBe('false')
    await act(async () => { fireEvent.click(warning) })
    expect(warning.getAttribute('aria-expanded')).toBe('true')
    expect(connect).not.toHaveBeenCalled()
    expect(screen.getByText(/AutoCAD R25.1.*Executable signature warning.*HashMismatch/)).toBeTruthy()
    expect(screen.getByText(/A dedicated connection may still be attempted/).getAttribute('role')).toBe('status')
    fireEvent.click(screen.getByRole('button', { name: 'Connect to AutoCAD' }))
    expect(connect).toHaveBeenCalledOnce()
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
})

it('shows blocking connection errors even while the installation details are closed', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  const view = render(<NativeConnection zh native={{ state: 'bridge_disconnected', failure: 'probe_failed', candidates: [] }}
    checking={false} ready={false} connect={vi.fn()} unavailable="AutoCAD 未就绪" />)
  try {
    expect(screen.getByRole('alert').textContent).toContain('CAD-PROBE')
    expect(screen.getByRole('button', { name: '重试连接' })).toBeTruthy()
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
})

it('labels each dimension with its unit and submits the numeric recipe without display suffixes', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  const submit = vi.fn(async () => {})
  const view = render(<DrawingForm zh copy={drawingCopy(true)} editing={undefined} ready starting={false} reset={vi.fn()} submit={submit} />)
  try {
    fireEvent.change(screen.getByRole('spinbutton', { name: '外径 mm' }), { target: { value: '120.5' } })
    fireEvent.change(screen.getByRole('spinbutton', { name: '孔数 个' }), { target: { value: '4' } })
    fireEvent.change(screen.getByRole('spinbutton', { name: '起始角 °' }), { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: '提交尺寸' }))
    expect(submit).toHaveBeenCalledWith({ units: 'mm', direction: 'counterclockwise', outerDiameter: 120.5, holeCount: 4, startAngleDegrees: 0 })
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
})
