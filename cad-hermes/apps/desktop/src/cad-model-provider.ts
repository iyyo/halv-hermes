/** Exposes the managed model catalog to the desktop Host through a loopback provider. */
import { randomBytes } from 'node:crypto'
import { logCadRequest } from './cad-request-log.ts'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { requestCadManagement } from './cad-management.ts'
import { cadModelLabel, CAD_PRODUCT } from './cad-brand.ts'

/** @param origin - Activated management API origin.
 * @returns Host launch environment and a disposer for the local provider.
 */
export async function startCadModelProvider(origin: URL) {
  const catalog = await requestCadManagement(origin, '/cad/desktop/models')
  const document: unknown = await catalog.json()
  if (typeof document !== 'object' || document === null || !('code' in document) || document.code !== 200 ||
      !('data' in document) || !Array.isArray(document.data)) throw new Error(`${CAD_PRODUCT} 模型目录响应无效`)
  const models = document.data.map((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null || !('modelKey' in entry) || typeof entry.modelKey !== 'string' ||
        !entry.modelKey.trim() || !('displayName' in entry) || typeof entry.displayName !== 'string' ||
        !entry.displayName.trim()) throw new Error(`${CAD_PRODUCT} 模型配置无效`)
    return { id: entry.modelKey, name: cadModelLabel(entry.displayName), responses: 'protocol' in entry && entry.protocol === 'responses',
      input: 'supportsImages' in entry && entry.supportsImages === true ? ['text', 'image'] : ['text'] }
  })
  if (new Set(models.map(model => model.id)).size !== models.length) throw new Error(`${CAD_PRODUCT} 模型标识重复`)
  if (models.length === 0) return undefined

  const token = randomBytes(32).toString('hex')
  const server = createServer((request, response) => {
    const path = request.url
    if (request.method !== 'POST' || (path !== '/v1/chat/completions' && path !== '/v1/responses') ||
        request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(404).end()
      return
    }
    const abort = new AbortController()
    const started = performance.now()
    let requestId: string | undefined
    response.once('close', () => abort.abort())
    const forward = async () => {
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of request) {
        const bytes = Buffer.from(chunk)
        size += bytes.length
        if (size > 32 * 1024 * 1024) { response.writeHead(413).end(); return }
        chunks.push(bytes)
      }
      const upstream = await requestCadManagement(origin, '/cad/desktop' + path, {
        body: Buffer.concat(chunks).toString('utf8'), signal: abort.signal,
      })
      requestId = upstream.headers.get('x-request-id') ?? undefined
      response.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'application/json' })
      if (upstream.body === null) { response.end(); return }
      await pipeline(Readable.from(upstream.body, { objectMode: false }), response)
      logCadRequest('model_proxy_complete', { ...(requestId ? { requestId } : {}),
        durationMs: Math.round(performance.now() - started) })
    }
    void forward().catch((error: unknown) => {
      logCadRequest('model_proxy_failed', { ...(requestId ? { requestId } : {}),
        errorType: error instanceof Error ? error.name : 'unknown', durationMs: Math.round(performance.now() - started) })
      if (response.headersSent) response.destroy()
      else if (!response.destroyed) response.writeHead(502, { 'content-type': 'application/json' }).end(JSON.stringify({
        error: { message: `无法连接 ${CAD_PRODUCT} 管理服务，请检查连接后重试。` },
      }))
    })
  })
  const directory = await mkdtemp(join(tmpdir(), 'halv-models-'))
  const dispose = async () => {
    server.close()
    server.closeAllConnections()
    await rm(directory, { recursive: true, force: true })
  }
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const address = server.address()
  if (address === null || typeof address === 'string') throw new Error(`${CAD_PRODUCT} 模型代理启动失败`)
    const patch = join(directory, 'managed-models.yml')
    const providers = Object.fromEntries([false, true].flatMap(responses => {
      const entries = models.filter(model => model.responses === responses)
        .map(({ id, name, input }) => ({
          id, name, input,
          ...(responses ? { reasoningEfforts: { off: 'low', low: 'low', medium: 'medium', high: 'high' } } : {}),
        }))
      return entries.length === 0 ? [] : [[responses ? 'halv-responses' : 'halv-managed', {
        displayName: CAD_PRODUCT, api: responses ? 'openai-responses' : 'openai-completions',
        apiKeyEnv: 'HALV_DESKTOP_MODEL_TOKEN', baseURL: `http://127.0.0.1:${address.port}/v1`, models: entries,
      }]]
    }))
    const firstModel = models[0]!
    await writeFile(patch, JSON.stringify([{ id: 'llm-pi-ai', config: { providers } },
      { id: 'agent-default-model', config: { provider: firstModel.responses ? 'halv-responses' : 'halv-managed', model: firstModel.id } }]))
    return { environment: { HALV_DESKTOP_MODEL_PATCH: patch, HALV_DESKTOP_MODEL_TOKEN: token }, dispose }
  } catch (error) {
    await dispose()
    throw error
  }
}
