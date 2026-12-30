// @vitest-environment jsdom
// The Electron integration fixture loads both the host dispatcher and the renderer.
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, fireEvent, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { DrawingSave, DrawingSaveResult } from '../src/cad-drawing-events.ts'
import { CadDrawingIpc } from '../src/cad-drawing-ipc.ts'
import { DESKTOP_IPC, type DshDesktopProductApi } from '../src/ipc.ts'

const electron = vi.hoisted(() => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { invoke: vi.fn(), on: vi.fn(), off: vi.fn() },
}))
vi.mock('electron', () => electron)
vi.mock('../src/preload-platform.ts', () => ({ markDocumentPlatform: vi.fn(), syncWindowFullscreen: vi.fn() }))
vi.mock('../src/preload-theme.ts', () => ({ syncNativeTheme: vi.fn() }))
vi.mock('../src/preload-windows.ts', () => ({ syncWindowsAppearance: vi.fn() }))
vi.mock('../src/preload-mandatory-overlay.ts', () => ({ installMandatoryUpdateOverlay: vi.fn() }))

it('shows failed, timed-out, cancelled and completed saves through preload and the drawing panel', async () => {
  vi.stubGlobal('process', { ...process, isMainFrame: true })
  vi.stubGlobal('navigation', new EventTarget())
  vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: true, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn() }))
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  const directory = mkdtempSync(join(tmpdir(), 'halv-cad-save-'))
  const sessionId = 'save-test'
  const recipe = { units: 'mm', outerDiameter: 200, boreDiameter: 100, holeCount: 4,
    holeDiameter: 18, pitchDiameter: 150, startAngleDegrees: 0, direction: 'counterclockwise' }
  const first = join(directory, 'unwritable.dwg')
  const target = join(directory, 'flange.dwg')
  const choosePath = vi.fn<() => Promise<string | undefined>>()
    .mockResolvedValueOnce(undefined).mockResolvedValueOnce(first).mockResolvedValue(target)
  let timedOutAttempt: DrawingSave | undefined
  let settleLate: ((result: DrawingSaveResult) => void) | undefined
  const save = vi.fn(async (request: DrawingSave) => {
    if (request.path === first) return 'failed' as const
    if (!timedOutAttempt) {
      timedOutAttempt = request
      return new Promise<DrawingSaveResult>(resolve => { settleLate = resolve })
    }
    return 'saved' as const
  })
  const open = vi.fn(async (_path: string, _reveal: boolean) => {})
  const runner = { choosePath, save, open, timeoutMs: 150, verifyStopped: () => 'failed' as const }
  const handlers = new Map<string, (event: unknown, update: unknown) => void>()
  electron.ipcRenderer.on.mockImplementation((channel, listener) => {
    handlers.set(String(channel), listener)
    return electron.ipcRenderer
  })
  const reopen = () => {
    const endpoint = new CadDrawingIpc(directory, { current: () => 'test-native' }, 10, () => true, undefined, runner)
    endpoint.subscribe(update => handlers.get(DESKTOP_IPC.cadDrawingEvent)?.({}, update))
    return endpoint
  }
  let endpoint = reopen()
  electron.ipcRenderer.invoke.mockImplementation(async (channel, request) => {
    expect(channel).toBe(DESKTOP_IPC.cadDrawing)
    if (request.action === 'local-result') return undefined
    if (request.action === 'restore-drafts') return []
    return endpoint.invoke(request)
  })
  const host = document.createElement('div')
  host.dataset.conversationContent = ''
  host.dataset.conversationSession = sessionId
  host.dataset.contentPhase = 'active'
  const seat = document.createElement('div')
  seat.dataset.composerSeat = ''
  host.append(seat)
  document.body.append(host)
  try {
    await import('../src/preload-app.ts')
    const api = electron.contextBridge.exposeInMainWorld.mock.calls.find(([name]) => name === 'dshDesktop')?.[1] as DshDesktopProductApi
    vi.stubGlobal('dshDesktop', api)
    const send = api.cadDrawing!
    const prepareDraft = async (documentId: string) => {
      const jobId = await send({ action: 'start', sessionId, recipe }) as string
      const command = { sessionId, jobId }
      await send({ ...command, action: 'confirm', revision: 1 })
      const receipts = Array.from({ length: 3 }, () => {
        const batch = endpoint.nextBatch(sessionId, jobId, documentId)!
        const receipt = { ...batch, checkpointSaved: true, entityCount: batch.operations.length }
        endpoint.acknowledge(sessionId, receipt)
        return receipt
      })
      return { command, receipts, read: () => send({ ...command, action: 'read', afterSeq: 0 }) }
    }
    const { command, receipts, read } = await prepareDraft('pinned-draft')
    await act(async () => { await import('../src/client/cad-drawing-panel.tsx') })
    const click = async (name: string) => {
      const button = await screen.findByRole('button', { name })
      await act(async () => { fireEvent.click(button) })
    }
    await click('Flange task history')
    expect(screen.queryByRole('button', { name: 'Submit dimensions' })).toBeNull()
    await click('Save DWG')
    expect(save).not.toHaveBeenCalled()
    expect(screen.getByText('Draft ready to save')).toBeTruthy()
    if (process.platform === 'win32') {
      choosePath.mockReset().mockResolvedValueOnce(join(directory, 'NUL.dwg')).mockResolvedValueOnce(first).mockResolvedValue(target)
      await click('Save DWG')
      expect((await screen.findByRole('alert')).textContent).toContain('invalid_cad_save_path')
      expect(save).not.toHaveBeenCalled()
      expect(screen.getByText('Draft ready to save')).toBeTruthy()
    }
    await click('Save DWG')
    expect(await screen.findByText('DWG save failed. The draft is retained. Choose a new destination to retry.')).toBeTruthy()
    expect(screen.getByText('Holes · 4')).toBeTruthy()
    await click('Save DWG')
    expect(await screen.findByText('Saving DWG')).toBeTruthy()
    expect(await screen.findByText('Save timed out. The draft is retained. Verify the save outcome.')).toBeTruthy()
    await click('Check save outcome')
    expect(await screen.findByText('Outcome unknown. Draft retained. Check again later.')).toBeTruthy()
    expect(save).toHaveBeenCalledTimes(2)
    expect(choosePath).toHaveBeenCalledTimes(3)
    expect(screen.queryByRole('button', { name: 'Save DWG' })).toBeNull()
    settleLate?.('saved')
    await expect(read()).resolves.toMatchObject({ phase: 'reconciling', snapshot: { pendingSave: timedOutAttempt } })

    endpoint = reopen()
    await expect(read()).resolves.toMatchObject({ phase: 'reconciling' })
    endpoint.reconcile(sessionId, command.jobId, 'pinned-draft', receipts)
    await expect(read()).resolves.toMatchObject({ phase: 'reconciling' })
    expect(() => endpoint.reconcile(sessionId, command.jobId, 'pinned-draft', receipts, 'wrong-attempt'))
      .toThrow('invalid_cad_save')
    await click('Cancel task')
    expect(await screen.findByText('Waiting for the current operation before cancelling')).toBeTruthy()
    await act(async () => {
      endpoint.reconcile(sessionId, command.jobId, 'pinned-draft', receipts, timedOutAttempt!.attemptId)
    })
    expect(await screen.findByText('Task cancelled')).toBeTruthy()
    expect(screen.getByText('Holes · 4')).toBeTruthy()
    await expect(read()).resolves.toMatchObject({ phase: 'cancelled', snapshot: { documentId: 'pinned-draft' } })

    const next = await prepareDraft('next-draft')
    await click('Save DWG')
    expect(await screen.findByText('DWG saved')).toBeTruthy()
    expect(screen.getByText('flange.dwg')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Cancel task' })).toBeNull()
    endpoint = reopen()
    await send({ ...next.command, action: 'cancel' })
    await expect(next.read()).resolves.toMatchObject({ phase: 'completed' })
    expect(screen.queryByRole('button', { name: 'Open drawing' })).toBeNull()
    await click('Show in folder')
    expect(open.mock.calls).toEqual([[target, true]])
    expect(save).toHaveBeenCalledTimes(3)
    const corruptSession = 'corrupt-history'
    writeFileSync(join(directory, `${createHash('sha256').update(corruptSession).digest('hex')}.json`), '{')
    await act(async () => { host.dataset.conversationSession = corruptSession })
    expect((await screen.findByRole('alert')).textContent).toContain('invalid_cad_journal')
    expect(screen.queryByRole('button', { name: 'Submit dimensions' })).toBeNull()
  } finally {
    await act(async () => { host.remove() })
    window.dispatchEvent(new Event('pagehide'))
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    rmSync(directory, { recursive: true })
  }
})
