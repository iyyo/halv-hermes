import { readFile } from 'node:fs/promises'
import { expect, it, vi } from 'vitest'
import { requestCadManagement } from '../src/cad-management.ts'
import { startCadModelProvider } from '../src/cad-model-provider.ts'

vi.mock('../src/cad-management.ts', () => ({ requestCadManagement: vi.fn() }))

it('reports when the last managed model has been disabled', async () => {
  const origin = new URL('http://127.0.0.1:8080')
  const management = vi.mocked(requestCadManagement)
  management.mockClear()
  management.mockResolvedValueOnce(Response.json({ code: 200, data: [{ modelKey: 'cad', displayName: 'CAD' }] }))
  management.mockResolvedValueOnce(Response.json({ code: 200, data: [] }))

  const provider = await startCadModelProvider(origin)
  expect(provider).toBeDefined()
  try {
    await expect(startCadModelProvider(origin)).resolves.toBeUndefined()
    expect(management.mock.calls).toEqual([
      [origin, '/cad/desktop/models'],
      [origin, '/cad/desktop/models'],
    ])
  } finally {
    await provider?.dispose()
  }
})

it.each([
  { entries: [{ modelKey: '', displayName: 'CAD' }] },
  { entries: [{ modelKey: 'cad', displayName: ' ' }] },
  { entries: [{ modelKey: 'cad', displayName: 'CAD' }, { modelKey: 'cad', displayName: 'CAD 2' }] },
])('rejects invalid managed catalog entries before starting the proxy', async ({ entries }) => {
  vi.mocked(requestCadManagement).mockResolvedValueOnce(Response.json({ code: 200, data: entries }))
  await expect(startCadModelProvider(new URL('http://127.0.0.1:8080'))).rejects.toThrow(/HALV CAD/)
  vi.mocked(requestCadManagement).mockClear()
})

it('publishes the managed model and forwards chat through the activated desktop API', async () => {
  const origin = new URL('http://127.0.0.1:8080')
  const management = vi.mocked(requestCadManagement)
  const stream = 'data: {"choices":[{"delta":{"content":"hello"}}]}\n\ndata: [DONE]\n\n'
  management.mockResolvedValueOnce(Response.json({ code: 200, data: [{ modelKey: 'cad', displayName: 'CAD' }] }))
  management.mockResolvedValueOnce(new Response(stream, { headers: { 'content-type': 'text/event-stream' } }))
  management.mockResolvedValueOnce(Response.json({ error: { message: '模型不存在或已停用' } }, { status: 404 }))
  management.mockRejectedValueOnce(new TypeError('fetch failed'))

  const provider = await startCadModelProvider(origin)
  if (provider === undefined) throw new Error('Managed model catalog was empty')
  try {
    const [llm, defaultModel] = JSON.parse(await readFile(provider.environment.HALV_DESKTOP_MODEL_PATCH, 'utf8'))
    const managed = llm.config.providers['halv-managed']
    expect(managed.models).toEqual([{ id: 'cad', name: 'CAD', input: ['text'] }])
    expect(defaultModel.config).toEqual({ provider: 'halv-managed', model: 'cad' })
    const endpoint = `${managed.baseURL}/chat/completions`
    const body = JSON.stringify({ model: 'cad', stream: true, messages: [{ role: 'user', content: 'hello' }] })
    const headers = { authorization: `Bearer ${provider.environment.HALV_DESKTOP_MODEL_TOKEN}` }
    expect((await fetch(endpoint, { method: 'POST' })).status).toBe(404)
    expect(management).toHaveBeenCalledTimes(1)

    const response = await fetch(endpoint, { method: 'POST', headers, body })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/event-stream')
    expect(await response.text()).toBe(stream)
    expect(management).toHaveBeenLastCalledWith(origin, '/cad/desktop/v1/chat/completions', {
      body, signal: expect.any(AbortSignal),
    })

    const disabled = await fetch(endpoint, { method: 'POST', headers, body })
    expect(disabled.status).toBe(404)
    expect(await disabled.json()).toEqual({ error: { message: '模型不存在或已停用' } })

    const unavailable = await fetch(endpoint, { method: 'POST', headers, body })
    expect(unavailable.status).toBe(502)
    expect(await unavailable.json()).toEqual({ error: { message: '无法连接 HALV CAD 管理服务，请检查连接后重试。' } })
  } finally {
    await provider.dispose()
  }
})

it('publishes configured image support and forwards image content intact', async () => {
  const origin = new URL('http://127.0.0.1:8080')
  const management = vi.mocked(requestCadManagement)
  management.mockClear()
  management.mockResolvedValueOnce(Response.json({ code: 200, data: [
    { modelKey: 'vision', displayName: '图片模型', supportsImages: true },
    { modelKey: 'text', displayName: '文本模型', supportsImages: false },
    { modelKey: 'legacy', displayName: '旧模型' },
  ] }))
  management.mockResolvedValueOnce(Response.json({ choices: [] }))
  const provider = await startCadModelProvider(origin)
  if (!provider) throw new Error('Managed model catalog was empty')
  try {
    const [llm] = JSON.parse(await readFile(provider.environment.HALV_DESKTOP_MODEL_PATCH, 'utf8'))
    const managed = llm.config.providers['halv-managed']
    expect(managed.models.map((model: { input: string[] }) => model.input))
      .toEqual([['text', 'image'], ['text'], ['text']])
    const body = JSON.stringify({ model: 'vision', messages: [{ role: 'user', content: [
      { type: 'text', text: '根据图纸绘图' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,aGVsbG8=' } },
    ] }] })
    const response = await fetch(`${managed.baseURL}/chat/completions`, {
      method: 'POST', headers: { authorization: `Bearer ${provider.environment.HALV_DESKTOP_MODEL_TOKEN}` }, body,
    })
    expect(response.status).toBe(200)
    expect(management).toHaveBeenLastCalledWith(origin, '/cad/desktop/v1/chat/completions', {
      body, signal: expect.any(AbortSignal),
    })
  } finally {
    await provider.dispose()
  }
})
