// @vitest-environment jsdom
import type { DesktopFileDrag, FileDragHandle, FileDragRequestId } from '@deepseek-ai/dsh-util-file-drag'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installMandatoryUpdateOverlay } from '../src/preload-mandatory-overlay.ts'
import { syncWindowsAppearance } from '../src/preload-windows.ts'
import { DESKTOP_IPC, type DshDesktopProductApi } from '../src/ipc.ts'
import { CadDrawingIpc } from '../src/cad-drawing-ipc.ts'
import { createDrawingPlanner } from '../src/cad-drawing-planner.ts'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const electron = vi.hoisted(() => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { invoke: vi.fn(), on: vi.fn(), off: vi.fn(), send: vi.fn() },
  webUtils: { getPathForFile: vi.fn() },
  sharedTexture: { subtle: { finishTransferSharedTexture: vi.fn() } },
}))
vi.mock('electron', () => electron)
vi.mock('../src/preload-platform.ts', () => ({ markDocumentPlatform: vi.fn(), syncWindowFullscreen: vi.fn() }))
vi.mock('../src/preload-theme.ts', () => ({ syncNativeTheme: vi.fn() }))
vi.mock('../src/preload-windows.ts', () => ({ syncWindowsAppearance: vi.fn() }))
vi.mock('../src/preload-mandatory-overlay.ts', () => ({ installMandatoryUpdateOverlay: vi.fn() }))

beforeEach(() => {
  vi.stubGlobal('process', { ...process, isMainFrame: true })
  vi.stubGlobal('navigation', new EventTarget())
})
afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks(); vi.resetModules() })

it('marks the HALV CAD application without exposing upstream account onboarding', async () => {
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  vi.stubGlobal('process', { ...process, argv: [...process.argv, '--halv-cad-version=0.0.5'] })
  await import('../src/preload-app.ts')
  expect(electron.contextBridge.exposeInMainWorld).toHaveBeenCalledWith('__HALV_CAD_DESKTOP__', true)
  expect(electron.contextBridge.exposeInMainWorld).toHaveBeenCalledWith('__HALV_CAD_VERSION__', '0.0.5')
  expect(electron.contextBridge.exposeInMainWorld.mock.calls.some(([name]) => name === 'dshOnboarding')).toBe(false)
})

it('routes original-file requests through the trusted application bridge', async () => {
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  await import('../src/preload-app.ts')
  const api = electron.contextBridge.exposeInMainWorld.mock.calls.find(([name]) => name === 'dshDesktop')?.[1] as DshDesktopProductApi
  const request = { url: 'https://images.example/original.gif', name: 'image.gif', mode: 'download' as const }
  await api.fileActions.save(request)
  await api.fileActions.readClipboardImage('https://images.example/original.gif')
  expect(electron.ipcRenderer.invoke.mock.calls).toEqual([
    [DESKTOP_IPC.fileSave, request],
    [DESKTOP_IPC.clipboardImageRead, 'https://images.example/original.gif'],
  ])
})

it('routes managed drawing commands through the production preload and session dispatcher', async () => {
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  const directory = mkdtempSync(join(tmpdir(), 'halv-cad-ipc-'))
  let connection: string | undefined
  const readiness = { current: () => connection }
  let endpoint = new CadDrawingIpc(directory, readiness, 10, () => true)
  electron.ipcRenderer.invoke.mockImplementation(async (channel, request) => {
    expect(channel).toBe(DESKTOP_IPC.cadDrawing)
    return endpoint.invoke(request)
  })
  try {
    await import('../src/preload-app.ts')
    const api = electron.contextBridge.exposeInMainWorld.mock.calls.find(([name]) => name === 'dshDesktop')?.[1] as DshDesktopProductApi
    const send = api.cadDrawing!
    const recipe = { units: 'mm', outerDiameter: 200, boreDiameter: 100, holeCount: 4,
      holeDiameter: 18, pitchDiameter: 150, startAngleDegrees: 0, direction: 'counterclockwise' }
    const start = { action: 'start', sessionId: 'session-a', recipe }
    await expect(send(start)).rejects.toThrow('cad_not_ready')
    expect(readdirSync(directory)).toEqual([])
    connection = 'test-cad'
    const jobId = await send(start) as string
    const confirm = { action: 'confirm', sessionId: 'session-a', jobId, revision: 1 }
    await expect(send({ ...confirm, sessionId: 'session-b' })).rejects.toThrow('drawing_requires_reconciliation')
    await send({ ...confirm, action: 'revise', recipe: { outerDiameter: 210 } })
    await expect(send(confirm)).rejects.toThrow('stale_recipe_revision')
    await send({ ...confirm, revision: 2 })
    const forkId = await send({ ...confirm, action: 'fork', revision: 2, recipe })
    const forkRead = { action: 'read', sessionId: 'session-a', jobId: forkId, afterSeq: 0 }
    await expect(send(forkRead)).resolves.toMatchObject({ snapshot: { sourceJobId: jobId } })
    await send({ ...forkRead, action: 'cancel' })
    await expect(send(forkRead)).resolves.toMatchObject({ phase: 'cancelled', cadReady: false })
    const batch = endpoint.nextBatch('session-a', jobId, 'draft')!
    const receipt = { ...batch, entityCount: 2, checkpointSaved: true }
    endpoint.acknowledge('session-a', receipt)
    endpoint.acknowledge('session-a', receipt)
    const read = { action: 'read', sessionId: 'session-a', jobId, afterSeq: 4 }
    await expect(send({ ...read, sessionId: 'session-b' })).rejects.toThrow('unknown_drawing_job')
    endpoint = new CadDrawingIpc(directory, readiness, 10, () => true)
    await expect(send(read)).resolves.toMatchObject({ phase: 'reconciling', events: [{ seq: 5, data: { type: 'batch_applied' } }] })
    await expect(send(forkRead)).resolves.toMatchObject({ phase: 'cancelled', cadReady: false })
  } finally {
    electron.ipcRenderer.invoke.mockReset()
    rmSync(directory, { recursive: true })
  }
})

it('binds through the managed drawing IPC before inference and recovers the same job after reopening', async () => {
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  const directory = mkdtempSync(join(tmpdir(), 'halv-cad-bound-'))
  const bindIds: string[] = []
  const planIds: string[] = []
  let reject = true
  let truncate = true
  vi.stubGlobal('fetch', vi.fn(async (url: URL, options: RequestInit) => {
    const payload = JSON.parse(String(options.body))
    const headers = new Headers(options.headers)
    expect(headers.get('x-cad-desktop-device')).toBe('test-device')
    if (url.pathname === '/cad/desktop/drawing-jobs') {
      bindIds.push(payload.jobId)
      return reject ? new Response(null, { status: 409 }) : Response.json({ code: 200, data: { profileVersion: 2, protocolVersion: 1, toolIds: [] } })
    }
    expect(url.pathname).toBe('/cad/desktop/v1/chat/completions')
    planIds.push(headers.get('x-cad-job-id') ?? '')
    const frame = (data: object) => `data: ${JSON.stringify({ choices: [data] })}\n\n`
    const args = payload.messages[1].content as string
    const delta = (fragment: string, name?: string) => frame({ delta: { tool_calls: [{ index: 0, function: { name, arguments: fragment } }] } })
    const first = delta(args.slice(0, 10), 'propose_flange_dimensions')
    const body = truncate ? first : first + delta(args.slice(10)) + frame({ finish_reason: 'tool_calls' }) + 'data: [DONE]\n\n'
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
  }))
  const planner = createDrawingPlanner(async () => ({ origin: 'http://127.0.0.1', key: 'test-key', device: 'test-device' }), () => '1.2.3')
  const reopen = () => new CadDrawingIpc(directory, { current: () => 'test-native' }, 10, () => true, planner)
  let endpoint = reopen()
  electron.ipcRenderer.invoke.mockImplementation(async (channel, request) => {
    expect(channel).toBe(DESKTOP_IPC.cadDrawing)
    return endpoint.invoke(request)
  })
  try {
    await import('../src/preload-app.ts')
    const api = electron.contextBridge.exposeInMainWorld.mock.calls.find(([name]) => name === 'dshDesktop')?.[1] as DshDesktopProductApi
    const send = api.cadDrawing!
    const sessionId = 'binding-test'
    const jobId = await send({ action: 'start', sessionId, recipe: { outerDiameter: 200 } }) as string
    const run = (action: string, extra = {}) => send({ action, sessionId, jobId, ...extra })
    const read = () => run('read', { afterSeq: 0 })
    await vi.waitFor(async () => expect(await read()).toMatchObject({ snapshot: { planning: { error: 'cad_binding_rejected_409' } } }))
    await expect(run('confirm', { revision: 1 })).rejects.toThrow('cad_recipe_not_ready')
    expect(planIds).toEqual([])
    reject = false
    await run('retry')
    await vi.waitFor(async () => expect(await read()).toMatchObject({ snapshot: { planning: { error: 'cad_stream_interrupted' }, confirmed: false, batches: [] } }))
    await expect(read()).resolves.toMatchObject({ snapshot: { planning: { error: 'cad_stream_interrupted' }, confirmed: false, batches: [] } })
    await expect(run('confirm', { revision: 1 })).rejects.toThrow('cad_recipe_not_ready')
    endpoint = reopen()
    truncate = false
    await run('retry')
    await vi.waitFor(async () => expect(await read()).toMatchObject({ snapshot: { planning: { stage: 'missing', profileVersion: 2 } } }))
    await expect(read()).resolves.toMatchObject({ snapshot: { planning: { stage: 'missing', profileVersion: 2 } } })
    await expect(run('confirm', { revision: 1 })).rejects.toThrow('cad_recipe_not_ready')
    await run('revise', { revision: 1, recipe: { boreDiameter: 100, holeCount: 4, holeDiameter: 18, pitchDiameter: 150,
      startAngleDegrees: 0, direction: 'counterclockwise' } })
    await vi.waitFor(async () => expect(await read()).toMatchObject({ snapshot: { planning: { stage: 'ready' } } }))
    await expect(run('confirm', { revision: 1 })).rejects.toThrow('stale_recipe_revision')
    expect(bindIds).toEqual([jobId, jobId, jobId, jobId])
    expect(planIds).toEqual([jobId, jobId, jobId])
    endpoint = reopen()
    await run('confirm', { revision: 2 })
    const revisionId = await run('fork', { revision: 2, recipe: { outerDiameter: 210 } })
    expect(bindIds.at(-1)).toBe(revisionId)
    await vi.waitFor(async () => expect(planIds.at(-1)).toBe(revisionId))
    expect(planIds.at(-1)).toBe(revisionId)
    await expect(send({ action: 'read', sessionId, jobId: revisionId, afterSeq: 0 })).resolves.toMatchObject({
      snapshot: { sourceJobId: jobId, recipe: { outerDiameter: 210 }, confirmed: false },
    })
    const batch = endpoint.nextBatch(sessionId, jobId, 'saved-draft')!
    await run('cancel')
    await expect(read()).resolves.toMatchObject({ phase: 'reconciling', snapshot: { cancellationRequested: true } })
    endpoint.acknowledge(sessionId, { ...batch, entityCount: 2, checkpointSaved: true })
    endpoint = reopen()
    await expect(read()).resolves.toMatchObject({ phase: 'cancelled', snapshot: { documentId: 'saved-draft' } })
  } finally {
    electron.ipcRenderer.invoke.mockReset()
    rmSync(directory, { recursive: true })
  }
})

it('accepts during a slow binding and prevents late planning from replacing a cancelled revised task', async () => {
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  const directory = mkdtempSync(join(tmpdir(), 'halv-cad-async-bind-'))
  let finishBinding!: (response: Response) => void
  let bindingSignal: AbortSignal | null | undefined
  let delayBinding = true
  let planningCalls = 0
  const finishOldPlanning: Array<(response: Response) => void> = []
  const oldPlanningResponses = [0, 1].map(() => new Promise<Response>(resolve => { finishOldPlanning.push(resolve) }))
  const planningStreams: ReadableStreamDefaultController<Uint8Array>[] = []
  const planningSignals: AbortSignal[] = []
  const dimensions = { units: 'mm', outerDiameter: 210, boreDiameter: 100, holeCount: 4,
    holeDiameter: 18, pitchDiameter: 150, startAngleDegrees: 0, direction: 'counterclockwise' }
  const streamResponse = (content: string, proposal: object) => {
    const frame = (data: object) => `data: ${JSON.stringify({ choices: [data] })}\n\n`
    const args = JSON.stringify(proposal)
    const body = frame({ delta: { content } }) +
      frame({ delta: { tool_calls: [{ index: 0, function: { name: 'propose_flange_dimensions', arguments: args } }] } }) +
      frame({ finish_reason: 'tool_calls' }) + 'data: [DONE]\n\n'
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
  }
  vi.stubGlobal('fetch', vi.fn(async (url: URL, options: RequestInit) => {
    if (url.pathname === '/cad/desktop/drawing-jobs') {
      bindingSignal = options.signal
      if (delayBinding) return new Promise<Response>(resolve => { finishBinding = resolve })
      return Response.json({ code: 200, data: { profileVersion: 2, protocolVersion: 1, toolIds: [] } })
    }
    planningSignals.push(options.signal as AbortSignal)
    planningCalls += 1
    if (planningCalls <= oldPlanningResponses.length) return oldPlanningResponses[planningCalls - 1]
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        planningStreams.push(controller)
        const content = planningCalls === 2 ? 'superseded revision' : 'current revision'
        const frame = `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`
        controller.enqueue(new TextEncoder().encode(frame))
      },
    })
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
  }))
  const planner = createDrawingPlanner(async () => ({ origin: 'http://127.0.0.1', key: 'test-key', device: 'test-device' }), () => '1.2.3')
  let endpoint = new CadDrawingIpc(directory, { current: () => 'test-native' }, 10, () => true, planner)
  electron.ipcRenderer.invoke.mockImplementation(async (channel, request) => {
    expect(channel).toBe(DESKTOP_IPC.cadDrawing)
    return endpoint.invoke(request)
  })
  try {
    await import('../src/preload-app.ts')
    const api = electron.contextBridge.exposeInMainWorld.mock.calls.find(([name]) => name === 'dshDesktop')?.[1] as DshDesktopProductApi
    const send = api.cadDrawing!
    const sessionId = 'slow-binding'
    const startTime = performance.now()
    const jobId = await send({ action: 'start', sessionId, recipe: { outerDiameter: 200 } }) as string
    expect(performance.now() - startTime).toBeLessThan(1000)
    await vi.waitFor(() => expect(bindingSignal).toBeDefined())
    expect(bindingSignal?.aborted).toBe(false)
    await expect(send({ action: 'confirm', sessionId, jobId, revision: 1 })).rejects.toThrow('cad_recipe_not_ready')
    expect(planningCalls).toBe(0)
    await send({ action: 'cancel', sessionId, jobId })
    expect(bindingSignal?.aborted).toBe(true)
    delayBinding = false
    finishBinding(Response.json({ code: 200, data: { profileVersion: 2, protocolVersion: 1, toolIds: [] } }))
    await vi.waitFor(async () => {
      const read = await send({ action: 'read', sessionId, jobId, afterSeq: 0 }) as { phase: string; snapshot: { phase: string } }
      expect(read.phase).toBe('cancelled')
      expect(read.snapshot.phase).toBe('cancelled')
    })
    expect(planningCalls).toBe(0)

    endpoint = new CadDrawingIpc(directory, { current: () => 'test-native' }, 10, () => true, planner)
    const revisedJob = await send({ action: 'start', sessionId: 'revision-race', recipe: { outerDiameter: 200 } }) as string
    await vi.waitFor(() => expect(planningCalls).toBe(1))
    const revise = send({ action: 'revise', sessionId: 'revision-race', jobId: revisedJob, revision: 1, recipe: dimensions })
    await revise
    expect(planningSignals[0]?.aborted).toBe(true)
    await vi.waitFor(() => expect(planningCalls).toBe(2))
    const nextRevision = { ...dimensions, outerDiameter: 220 }
    await send({ action: 'revise', sessionId: 'revision-race', jobId: revisedJob, revision: 2, recipe: nextRevision })
    expect(planningSignals[1]?.aborted).toBe(true)
    await vi.waitFor(() => expect(planningCalls).toBe(3))
    await vi.waitFor(async () => {
      const read = await send({ action: 'read', sessionId: 'revision-race', jobId: revisedJob, afterSeq: 0 }) as {
        snapshot: { message?: string }
      }
      expect(read.snapshot.message).toBe('current revision')
    })
    const cancel = send({ action: 'cancel', sessionId: 'revision-race', jobId: revisedJob })
    await cancel
    expect(planningSignals[2]?.aborted).toBe(true)
    await expect(send({ action: 'read', sessionId: 'revision-race', jobId: revisedJob, afterSeq: 0 }))
      .resolves.toMatchObject({ phase: 'cancelled', snapshot: { phase: 'cancelled' } })
    const [finishFirst, finishSecond] = finishOldPlanning
    if (!finishFirst || !finishSecond) throw new Error('expected two outstanding plans')
    finishFirst(streamResponse('stale revision 1', { outerDiameter: 200 }))
    finishSecond(streamResponse('stale revision 2', dimensions))
    for (const stream of planningStreams) stream.error(new Error('cancelled'))
    await vi.waitFor(async () => {
      const read = await send({ action: 'read', sessionId: 'revision-race', jobId: revisedJob, afterSeq: 0 }) as {
        phase: string; snapshot: { revision: number; message?: string; planning?: { stage: string }; recipe: { outerDiameter: number } }
      }
      expect(read.phase).toBe('cancelled')
      expect(read.snapshot.revision).toBe(3)
      expect(read.snapshot.recipe.outerDiameter).toBe(220)
      expect(read.snapshot.message).toBe('current revision')
      expect(read.snapshot.planning?.stage).not.toBe('ready')
    })
    endpoint = new CadDrawingIpc(directory, { current: () => 'test-native' }, 10, () => true, planner)
    await expect(send({ action: 'read', sessionId: 'revision-race', jobId: revisedJob, afterSeq: 0 })).resolves.toMatchObject({
      phase: 'cancelled', snapshot: { revision: 3, phase: 'cancelled', message: 'current revision', recipe: { outerDiameter: 220 } },
    })
  } finally {
    electron.ipcRenderer.invoke.mockReset()
    rmSync(directory, { recursive: true })
  }
})

it('returns after job acceptance and persists each SSE text delta before renderer notification', async () => {
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  const directory = mkdtempSync(join(tmpdir(), 'halv-cad-stream-'))
  let endpoint: CadDrawingIpc
  let streamController: ReadableStreamDefaultController<Uint8Array> | undefined
  let planStarted = false
  let planningSignal: AbortSignal | null | undefined
  const handlers = new Map<string, (event: unknown, update: unknown) => void>()
  electron.ipcRenderer.on.mockImplementation((channel, listener) => {
    handlers.set(String(channel), listener as (event: unknown, update: unknown) => void)
    return electron.ipcRenderer
  })
  vi.stubGlobal('fetch', vi.fn(async (url: URL, options: RequestInit) => {
    if (url.pathname === '/cad/desktop/drawing-jobs') {
      return Response.json({ code: 200, data: { profileVersion: 7, protocolVersion: 1, toolIds: [] } })
    }
    expect(url.pathname).toBe('/cad/desktop/v1/chat/completions')
    expect(new Headers(options.headers).get('x-cad-job-id')).toBeTruthy()
    planningSignal = options.signal
    planStarted = true
    const body = new ReadableStream<Uint8Array>({
      start(controller) { streamController = controller },
    })
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
  }))
  const planner = createDrawingPlanner(async () => ({ origin: 'http://127.0.0.1', key: 'test-key', device: 'test-device' }), () => '1.2.3')
  endpoint = new CadDrawingIpc(directory, { current: () => 'test-native' }, 10, () => true, planner)
  endpoint.subscribe(update => handlers.get(DESKTOP_IPC.cadDrawingEvent)?.({}, update))
  electron.ipcRenderer.invoke.mockImplementation(async (channel, request) => {
    expect(channel).toBe(DESKTOP_IPC.cadDrawing)
    return endpoint.invoke(request)
  })
  try {
    await import('../src/preload-app.ts')
    const api = electron.contextBridge.exposeInMainWorld.mock.calls.find(([name]) => name === 'dshDesktop')?.[1] as DshDesktopProductApi
    const updates: Array<{ jobId: string; seq: number; type: string; text?: string }> = []
    const unsubscribe = api.cadDrawingSubscribe!(update => updates.push(update))
    let acceptanceTimer: ReturnType<typeof setTimeout> | undefined
    const accepted = await Promise.race([
      api.cadDrawing!({ action: 'start', sessionId: 'stream-test', recipe: { outerDiameter: 200 } })
        .then(jobId => ({ kind: 'accepted' as const, jobId: jobId as string })),
      new Promise<{ kind: 'timeout' }>(resolve => { acceptanceTimer = setTimeout(() => resolve({ kind: 'timeout' }), 1000) }),
    ])
    if (acceptanceTimer) clearTimeout(acceptanceTimer)
    expect(accepted.kind).toBe('accepted')
    if (accepted.kind !== 'accepted') throw new Error('drawing_acceptance_timeout')
    expect(accepted.jobId).toMatch(/^[0-9a-f-]{36}$/)
    expect(updates).toContainEqual(expect.objectContaining({
      jobId: accepted.jobId, type: 'accepted',
    }))
    await vi.waitFor(() => expect(planStarted).toBe(true))
    expect(streamController).toBeDefined()
    const data = new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: '正在分析法兰尺寸' } }] })}\n\n`)
    streamController!.enqueue(data)
    await vi.waitFor(() => expect(updates).toContainEqual(expect.objectContaining({
      jobId: accepted.jobId, type: 'text_delta', text: '正在分析法兰尺寸',
    })))
    const read = await api.cadDrawing!({ action: 'read', sessionId: 'stream-test', jobId: accepted.jobId, afterSeq: 0 }) as {
      snapshot: { message?: string; lastSeq: number; planning?: { stage: string } }
    }
    expect(read.snapshot.message).toBe('正在分析法兰尺寸')
    expect(read.snapshot.planning?.stage).toBe('planning')
    const textUpdate = updates.find(update => update.type === 'text_delta')
    expect(textUpdate?.seq).toBeGreaterThan(0)
    expect(textUpdate?.seq).toBeGreaterThan(updates.find(update => update.type === 'accepted')?.seq ?? 0)
    const cancelled = api.cadDrawing!({ action: 'cancel', sessionId: 'stream-test', jobId: accepted.jobId })
    await cancelled
    expect(planningSignal?.aborted).toBe(true)
    streamController!.error(new Error('test_stream_aborted'))
    unsubscribe()
  } finally {
    electron.ipcRenderer.invoke.mockReset()
    electron.ipcRenderer.on.mockReset()
    rmSync(directory, { recursive: true })
  }
})

it('limits product documents to update status and a native confirmation action', async () => {
  vi.stubGlobal('location', new URL('dsh-app://app/index.html'))
  await import('../src/preload-app.ts')
  const api = electron.contextBridge.exposeInMainWorld.mock.calls.find(([name]) => name === 'dshDesktop')?.[1] as DshDesktopProductApi
  await api.updates.status()
  await api.updates.open()
  expect(electron.ipcRenderer.invoke.mock.calls).toEqual([[DESKTOP_IPC.updatesStatus], [DESKTOP_IPC.updatesOpen]])
  expect(api).not.toHaveProperty('plugins')
  expect(api).not.toHaveProperty('backend')
  expect(api.updates).not.toHaveProperty('install')
  const listener = vi.fn()
  const dispose = api.updates.subscribe(listener)
  const handler = electron.ipcRenderer.on.mock.calls.find(([channel]) => channel === DESKTOP_IPC.updatesPresentation)?.[1] as
    (event: unknown, state: unknown) => void
  handler({}, { visible: false })
  expect(listener).toHaveBeenCalledWith({ visible: false })
  dispose()
  expect(electron.ipcRenderer.off).toHaveBeenCalledWith(DESKTOP_IPC.updatesPresentation, handler)
})

it.each(['dsh-app://shell/plugin-manager.html', 'dsh-app://other/index.html', 'https://shell/startup.html', 'http://example.com/'])('exposes only the carrier marker to %s', async (url) => {
  vi.stubGlobal('location', new URL(url))
  await import('../src/preload-app.ts')
  expect(electron.contextBridge.exposeInMainWorld).toHaveBeenCalledWith('dshDesktop', { protocolVersion: 1 })
  expect(electron.ipcRenderer.on.mock.calls.some(([channel]) => channel === DESKTOP_IPC.browserOpenRequested)).toBe(false)
})

it('reads the local machine description only from the application main frame', async () => {
  const description = 'platform=darwin; os=15.6; app_arch=arm64; cpu=Apple M4; memory_gib=32.0'
  vi.stubGlobal('location', new URL('dsh-app://app/index.html'))
  electron.ipcRenderer.invoke.mockResolvedValue(description)
  await import('../src/preload-app.ts')
  const api = electron.contextBridge.exposeInMainWorld.mock.calls.find(([name]) => name === 'dshDesktop')?.[1] as DshDesktopProductApi
  await expect(api.deviceInfo()).resolves.toBe(description)
  expect(electron.ipcRenderer.invoke).toHaveBeenCalledExactlyOnceWith(DESKTOP_IPC.deviceInfo)
  vi.resetModules()
  electron.contextBridge.exposeInMainWorld.mockClear()
  vi.stubGlobal('process', { ...process, isMainFrame: false })
  await import('../src/preload-app.ts')
  expect(electron.contextBridge.exposeInMainWorld).toHaveBeenCalledWith('dshDesktop', { protocolVersion: 1 })
})

it('exposes asynchronous boot only to the local application document', async () => {
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  await import('../src/preload-app.ts')
  const api = electron.contextBridge.exposeInMainWorld.mock.calls.find(([name]) => name === 'dshDesktopBoot')?.[1] as { ready(): Promise<unknown>; failed(message: string): Promise<void> }
  await api.ready()
  await api.failed('client mount failed')
  expect(electron.ipcRenderer.invoke).toHaveBeenCalledWith(DESKTOP_IPC.bootFailed, 'client mount failed')
  expect(electron.ipcRenderer.invoke).toHaveBeenCalledWith(DESKTOP_IPC.boot)
  vi.resetModules()
  electron.contextBridge.exposeInMainWorld.mockClear()
  vi.stubGlobal('location', new URL('https://other.example/'))
  await import('../src/preload-app.ts')
  expect(electron.contextBridge.exposeInMainWorld.mock.calls.some(([name]) => name === 'dshDesktopBoot')).toBe(false)
})

it('exposes a directory picker only to the local application document', async () => {
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  await import('../src/preload-app.ts')
  const api = electron.contextBridge.exposeInMainWorld.mock.calls.find(([name]) => name === '__DSH_DIRECTORY_PICKER__')?.[1] as { pick(): Promise<string | null> }
  electron.ipcRenderer.invoke.mockResolvedValue('/workspace')
  await expect(api.pick()).resolves.toBe('/workspace')
  expect(electron.ipcRenderer.invoke).toHaveBeenCalledExactlyOnceWith(DESKTOP_IPC.directoryPick)
  for (const url of ['dsh-app://shell/startup.html', 'https://example.com/']) {
    vi.resetModules()
    electron.contextBridge.exposeInMainWorld.mockClear()
    vi.stubGlobal('location', new URL(url))
    await import('../src/preload-app.ts')
    expect(electron.contextBridge.exposeInMainWorld.mock.calls.some(([name]) => name === '__DSH_DIRECTORY_PICKER__')).toBe(false)
  }
})

it('reports host paths of picked files only to the local application document', async () => {
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  await import('../src/preload-app.ts')
  const api = electron.contextBridge.exposeInMainWorld.mock.calls.find(([name]) => name === '__DSH_HOST_PATHS__')?.[1] as { pathFor(file: File): string }
  const picked = new File(['x'], 'notes.md')
  electron.webUtils.getPathForFile.mockReturnValue('/Users/me/notes.md')
  expect(api.pathFor(picked)).toBe('/Users/me/notes.md')
  expect(electron.webUtils.getPathForFile).toHaveBeenCalledExactlyOnceWith(picked)
  for (const url of ['dsh-app://shell/startup.html', 'https://example.com/']) {
    vi.resetModules()
    electron.contextBridge.exposeInMainWorld.mockClear()
    vi.stubGlobal('location', new URL(url))
    await import('../src/preload-app.ts')
    expect(electron.contextBridge.exposeInMainWorld.mock.calls.some(([name]) => name === '__DSH_HOST_PATHS__')).toBe(false)
  }
})

it.each(['dsh-app://app/', 'dsh-app://shell/plugin-manager.html', 'https://example.com/'])(
  'installs Windows appearance only for the application document (%s)', async (url) => {
    vi.stubGlobal('location', new URL(url))
    await import('../src/preload-app.ts')
    expect(syncWindowsAppearance).toHaveBeenCalledTimes(url === 'dsh-app://app/' ? 1 : 0)
  },
)

it.each(['win32', 'darwin'] as const)('installs the embedded mandatory UI only in the Windows app document (%s)', async (platform) => {
  vi.stubGlobal('process', { ...process, platform })
  for (const url of ['dsh-app://app/', 'dsh-app://shell/mandatory-update.html', 'https://example.com/']) {
    vi.resetModules()
    vi.mocked(installMandatoryUpdateOverlay).mockClear()
    vi.stubGlobal('location', new URL(url))
    await import('../src/preload-app.ts')
    expect(installMandatoryUpdateOverlay).toHaveBeenCalledTimes(platform === 'win32' && url === 'dsh-app://app/' ? 1 : 0)
  }
})

it('exposes constrained shortcut operations and releases configuration subscriptions', async () => {
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  await import('../src/preload-app.ts')
  const api = electron.contextBridge.exposeInMainWorld.mock.calls.find(([name]) => name === 'dshDesktop')?.[1] as DshDesktopProductApi
  await api.shortcuts.get([])
  expect(api.shortcuts).not.toHaveProperty('reload')
  await api.shortcuts.recording(true)
  expect(electron.ipcRenderer.invoke).toHaveBeenCalledWith(DESKTOP_IPC.shortcutsGet, [])
  expect(electron.ipcRenderer.invoke).toHaveBeenCalledWith(DESKTOP_IPC.shortcutsRecording, true)
  const listener = vi.fn()
  const off = api.shortcuts.subscribe(listener)
  const handler = electron.ipcRenderer.on.mock.calls.find(([name]) => name === DESKTOP_IPC.shortcutsChanged)![1] as
    (event: unknown, state: unknown) => void
  handler({}, { status: 'ready' })
  expect(listener).toHaveBeenCalledWith({ status: 'ready' })
  off(); expect(electron.ipcRenderer.off).toHaveBeenCalledWith(DESKTOP_IPC.shortcutsChanged, handler)
})

it('withholds the product API from same-origin child frames', async () => {
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  vi.stubGlobal('process', { ...process, isMainFrame: false })
  await import('../src/preload-app.ts')
  expect(electron.contextBridge.exposeInMainWorld).toHaveBeenCalledWith('dshDesktop', { protocolVersion: 1 })
})

it('forwards only the focused product iframe and releases native input subscriptions', async () => {
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  await import('../src/preload-app.ts')
  const api = electron.contextBridge.exposeInMainWorld.mock.calls.find(([name]) => name === 'dshDesktop')?.[1] as DshDesktopProductApi
  const listener = vi.fn()
  const off = api.keyboard.subscribe(listener)
  const handler = electron.ipcRenderer.on.mock.calls.find(([name]) => name === DESKTOP_IPC.shortcutsInput)![1] as
    (event: unknown, state: unknown) => void
  const input = { kind: 'iframe', frameName: 'preview', revision: 'current' }
  handler({}, input)
  const frame = document.createElement('iframe')
  document.body.append(frame)
  frame.name = 'preview'
  frame.focus()
  handler({}, input)
  expect(listener).not.toHaveBeenCalled()
  frame.setAttribute('data-html-preview', '')
  handler({}, { ...input, frameName: 'stale' })
  handler({}, { ...input, frameName: '' })
  expect(listener).not.toHaveBeenCalled()
  handler({}, input)
  expect(listener).toHaveBeenCalledExactlyOnceWith(input)
  frame.remove()
  handler({}, input)
  expect(listener).toHaveBeenCalledTimes(1)
  const menu = { kind: 'menu', commandId: 'page.close', revision: 'current' }
  handler({}, menu)
  expect(listener).toHaveBeenLastCalledWith(menu)
  off()
  expect(electron.ipcRenderer.off).toHaveBeenCalledWith(DESKTOP_IPC.shortcutsInput, handler)
})

it('forwards browser guest input only for the focused live webview lease', async () => {
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  await import('../src/preload-app.ts')
  const api = electron.contextBridge.exposeInMainWorld.mock.calls.find(([name]) => name === 'dshDesktop')?.[1] as DshDesktopProductApi
  const listener = vi.fn()
  const off = api.keyboard.subscribe(listener)
  const handler = electron.ipcRenderer.on.mock.calls.find(([name]) => name === DESKTOP_IPC.shortcutsInput)![1] as
    (event: unknown, state: unknown) => void
  const input = { kind: 'webview', frameName: 'guest', revision: 'current' }
  const frame = document.createElement('webview')
  frame.tabIndex = 0
  frame.setAttribute('name', 'guest')
  document.body.append(frame)
  frame.focus()
  handler({}, input)
  expect(listener).not.toHaveBeenCalled()
  frame.setAttribute('data-sidebar-browser-frame', 'webview')
  handler({}, { ...input, frameName: '' })
  handler({}, { ...input, frameName: 'old' })
  expect(listener).not.toHaveBeenCalled()
  handler({}, input)
  expect(listener).toHaveBeenCalledExactlyOnceWith(input)
  const other = document.createElement('input')
  document.body.append(other)
  other.focus()
  handler({}, input)
  frame.remove()
  handler({}, input)
  expect(listener).toHaveBeenCalledOnce()
  off()
})

it('prepares original image bytes and starts native drags without renderer filesystem paths', async () => {
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  await import('../src/preload-app.ts')
  const api = electron.contextBridge.exposeInMainWorld.mock.calls.find(([name]) => name === 'dshDesktop')?.[1] as DshDesktopProductApi
  const bytes = new Uint8Array([137, 80, 78, 71])
  electron.ipcRenderer.invoke.mockResolvedValueOnce('image-handle').mockResolvedValueOnce(true).mockResolvedValueOnce(undefined)
  await expect(api.fileDrag.prepare({ kind: 'bytes', bytes, name: 'original.png', mediaType: 'image/png' }, 'request' as FileDragRequestId)).resolves.toBe('image-handle')
  await expect(api.fileDrag.start('image-handle' as FileDragHandle)).resolves.toBe(true)
  api.fileDrag.release('image-handle' as FileDragHandle)
  api.fileDrag.cancel('request' as FileDragRequestId)
  expect(electron.ipcRenderer.invoke.mock.calls).toEqual([
    [DESKTOP_IPC.fileDragPrepare, { kind: 'bytes', bytes, name: 'original.png', mediaType: 'image/png' }, 'request'],
    [DESKTOP_IPC.fileDragStart, 'image-handle'],
    [DESKTOP_IPC.fileDragRelease, 'image-handle'],
    [DESKTOP_IPC.fileDragCancel, 'request'],
  ])
})

// The Host and Client compiler faces share no runtime entry; this assignment checks their image protocol.
const imageProtocol = (value: import('../src/ipc.ts').DshDesktopProductApi['fileDrag']): DesktopFileDrag => value
const imageProtocolBack = (value: DesktopFileDrag): import('../src/ipc.ts').DshDesktopProductApi['fileDrag'] => value
void imageProtocol
void imageProtocolBack

it.each(['about:blank', 'about:blank#fragment'])('cancels %s before replacing the product document', async (url) => {
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  await import('../src/preload-app.ts')
  const event = Object.assign(new Event('navigate', { cancelable: true }), { destination: { url } })
  navigation.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(true)
})

it.each(['dsh-app://app/?next', 'dsh-app://app/#part', 'https://example.com/'])('leaves %s to normal navigation policy', async (url) => {
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  await import('../src/preload-app.ts')
  const event = Object.assign(new Event('navigate', { cancelable: true }), { destination: { url } })
  navigation.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(false)
})


it('exposes channel choices and scoped subscriptions without exposing updater objects', async () => {
  vi.stubGlobal('location', new URL('dsh-app://app/index.html'))
  await import('../src/preload-app.ts')
  const api = electron.contextBridge.exposeInMainWorld.mock.calls.find(([name]) => name === 'dshDesktop')?.[1] as DshDesktopProductApi
  await api.updates.channels.get()
  await api.updates.channels.set('stable')
  expect(electron.ipcRenderer.invoke.mock.calls).toEqual([[DESKTOP_IPC.updatesChannelGet], [DESKTOP_IPC.updatesChannelSet, 'stable']])
  const listener = vi.fn()
  const dispose = api.updates.channels.subscribe(listener)
  const handler = electron.ipcRenderer.on.mock.calls.find(([channel]) => channel === DESKTOP_IPC.updatesChannelChanged)?.[1] as
    (event: unknown, state: unknown) => void
  const state = { channel: 'stable', unlocked: false, changing: false }
  handler({}, state)
  expect(listener).toHaveBeenCalledWith(state)
  dispose()
  expect(electron.ipcRenderer.off).toHaveBeenCalledWith(DESKTOP_IPC.updatesChannelChanged, handler)
})


it('exposes nightly confirmation separately from public channel selection', async () => {
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  await import('../src/preload-app.ts')
  const api = electron.contextBridge.exposeInMainWorld.mock.calls.find(([name]) => name === 'dshDesktop')?.[1] as DshDesktopProductApi
  await api.updates.channels.set('develop')
  await api.updates.channels.unlockNightly()
  expect(electron.ipcRenderer.invoke.mock.calls).toEqual([
    [DESKTOP_IPC.updatesChannelSet, 'develop'], [DESKTOP_IPC.updatesChannelUnlock],
  ])
})
