import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { CadDrawingIpc } from '../src/cad-drawing-ipc.ts'
import { createDrawingPlanner } from '../src/cad-drawing-planner.ts'

it.each(['approved', 'unknown', 'changed', 'unconfigured', 'unsupported'] as const)('gates the managed review through drawing IPC when %s', async scenario => {
  const directory = mkdtempSync(join(tmpdir(), 'halv-cad-tool-'))
  const recipe = { units: 'mm', outerDiameter: 200, boreDiameter: 100, holeCount: 4,
    holeDiameter: 18, pitchDiameter: 150, startAngleDegrees: 0, direction: 'counterclockwise' }
  const invocations: Array<{ url: string; headers: Headers; body: object }> = []
  const fetch = vi.fn(async (url: URL, init: RequestInit) => {
    if (url.pathname === '/cad/desktop/drawing-jobs') {
      const toolIds = scenario === 'unconfigured' ? [] : [scenario === 'unsupported' ? 2 : 1]
      return Response.json({ code: 200, data: { protocolVersion: 1, profileVersion: 3, toolIds } })
    }
    if (url.pathname.endsWith('/chat/completions')) {
      const proposal = scenario === 'changed' ? { ...recipe, outerDiameter: 201 } : recipe
      const frame = { choices: [{ delta: { tool_calls: [{ index: 0, function: {
        name: 'propose_flange_dimensions', arguments: JSON.stringify(proposal),
      } }] }, finish_reason: 'tool_calls' }] }
      return new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
    }
    invocations.push({ url: url.pathname, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) })
    if (scenario === 'unknown' && invocations.length === 1) throw new TypeError('connection lost')
    return Response.json({ code: 200, data: { approved: true } })
  })
  vi.stubGlobal('fetch', fetch)
  try {
    const planner = createDrawingPlanner(async () => ({ origin: 'https://desktop.test', key: 'key', device: 'device' }), () => '1.2.3')
    const ipc = new CadDrawingIpc(directory, { current: () => 'cad' }, 10, () => true, planner)
    const sessionId = 'managed-review'
    const jobId = await ipc.invoke({ action: 'start', sessionId, recipe })
    if (typeof jobId !== 'string') throw new Error('missing job ID')
    const read = () => ipc.invoke({ action: 'read', sessionId, jobId, afterSeq: 0 })
    const errors = { changed: 'cad_model_changed_dimensions', unknown: 'cad_tool_result_unknown', unsupported: 'invalid_cad_binding' }
    const expected = scenario === 'approved' || scenario === 'unconfigured' ? { stage: 'ready' } : {
      stage: 'failed', error: errors[scenario],
    }
    await vi.waitFor(async () => expect(await read()).toMatchObject({ snapshot: { planning: expected } }))
    if (scenario !== 'approved' && scenario !== 'unknown') {
      expect(invocations).toHaveLength(0)
      return
    }
    expect(invocations).toHaveLength(1)
    expect(invocations[0]?.url).toBe(`/cad/desktop/drawing-jobs/${jobId}/tools/1/invoke`)
    expect(invocations[0]?.headers.get('x-cad-desktop-device')).toBe('device')
    expect(invocations[0]?.body).toEqual({ invocationId: expect.any(String), arguments: {
      outerDiameter: 200, boreDiameter: 100, holeDiameter: 18, pitchDiameter: 150, holeCount: 4,
    } })
    if (scenario === 'unknown') {
      await ipc.invoke({ action: 'retry', sessionId, jobId })
      await vi.waitFor(async () => expect(await read()).toMatchObject({ snapshot: { planning: { stage: 'ready' } } }))
      expect(invocations).toHaveLength(2)
      expect(invocations[1]?.body).toEqual(invocations[0]?.body)
    }
  } finally {
    vi.unstubAllGlobals()
    rmSync(directory, { recursive: true })
  }
})
