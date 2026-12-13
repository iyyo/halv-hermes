// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { DraftRetry, nativeDiagnosis } from '../src/client/cad-drawing-native.tsx'
import type { CadNativeStatus } from '../src/cad-native-status.ts'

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

it('mounts drawing controls in the active production conversation seat and gates submission', async () => {
  const native = { state: 'detected', candidates: [{ product: 'AutoCAD R25.1', version: 'R25.1.60.0.0', bits: 64,
    signature: 'HashMismatch', publisherVerified: false }] }
  const cadDrawing = vi.fn(async (request: { action: string }) => request.action === 'status' ? { cadReady: false, native }
    : request.action === 'refresh-native' ? native : [])
  vi.stubGlobal('dshDesktop', { cadDrawing })
  const host = document.createElement('div')
  host.dataset.conversationContent = ''
  host.dataset.conversationSession = 'session-a'
  const seat = document.createElement('div')
  seat.dataset.composerSeat = ''
  host.append(seat)
  document.body.append(host)
  try {
    await act(async () => { await import('../src/client/cad-drawing-panel.tsx') })
    expect(screen.getByText('AutoCAD is not ready')).toBeTruthy()
    expect(screen.getByText(/AutoCAD R25.1.*Executable signature warning.*HashMismatch/)).toBeTruthy()
    expect(screen.getByText(/signature status is a warning and does not block connection by itself/)).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByText('Check again')) })
    expect(screen.getByText(/Authenticode status is abnormal/)).toBeTruthy()
    expect(screen.getByText('Check again')).toBeTruthy()
    expect(screen.getByText<HTMLButtonElement>('Submit dimensions').matches(':disabled')).toBe(true)
    await act(async () => { host.dataset.conversationSession = 'session-b' })
    expect(cadDrawing).toHaveBeenCalledWith({ action: 'list', sessionId: 'session-b' })
    expect(seat.querySelectorAll('details')).toHaveLength(1)
    await act(async () => { document.documentElement.lang = 'zh-CN' })
    expect(screen.getByText('CAD 绘图')).toBeTruthy()
    expect(screen.getByText('AutoCAD 未就绪')).toBeTruthy()
    expect(seat.querySelector('details')?.open).toBe(false)
  } finally {
    await act(async () => { host.remove() })
    document.documentElement.removeAttribute('lang')
    window.dispatchEvent(new Event('pagehide'))
    vi.unstubAllGlobals()
  }
})
