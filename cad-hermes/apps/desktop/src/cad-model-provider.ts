/** Exposes the managed model catalog to the desktop Host through a loopback provider. */
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { requestCadManagement } from './cad-management.ts'

/** The management service has no enabled desktop model. */
export class CadModelCatalogEmpty extends Error {
  constructor() {
    super('当前没有可用模型，请联系管理员启用模型后重试。')
  }
}

/** @param origin - Activated management API origin.
 * @returns Host launch environment and a disposer for the local provider.
 */
export async function startCadModelProvider(origin: URL) {
  const catalog = await requestCadManagement(origin, '/cad/desktop/models')
  const document: unknown = await catalog.json()
  if (typeof document !== 'object' || document === null || !('code' in document) || document.code !== 200 ||
      !('data' in document) || !Array.isArray(document.data)) throw new Error('HALV CAD 模型目录响应无效')
  const models = document.data.map((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null || !('modelKey' in entry) || typeof entry.modelKey !== 'string' ||
        !entry.modelKey.trim() || !('displayName' in entry) || typeof entry.displayName !== 'string' ||
        !entry.displayName.trim()) throw new Error('HALV CAD 模型配置无效')
    return { id: entry.modelKey, name: entry.displayName }
  })
  if (new Set(models.map(model => model.id)).size !== models.length) throw new Error('HALV CAD 模型标识重复')
  if (models.length === 0) throw new CadModelCatalogEmpty()

  const token = randomBytes(32).toString('hex')
  const server = createServer((request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions' || request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(404).end()
      return
    }
    const abort = new AbortController()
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
      const upstream = await requestCadManagement(origin, '/cad/desktop/v1/chat/completions', {
        body: Buffer.concat(chunks).toString('utf8'), signal: abort.signal,
      })
      response.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'application/json' })
      if (upstream.body === null) { response.end(); return }
      await pipeline(Readable.from(upstream.body, { objectMode: false }), response)
    }
    void forward().catch(() => {
      if (response.headersSent) response.destroy()
      else if (!response.destroyed) response.writeHead(502, { 'content-type': 'application/json' }).end(JSON.stringify({
        error: { message: '无法连接 HALV CAD 管理服务，请检查连接后重试。' },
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
    if (address === null || typeof address === 'string') throw new Error('HALV CAD 模型代理启动失败')
    const patch = join(directory, 'managed-models.yml')
    await writeFile(patch, JSON.stringify([{ id: 'llm-pi-ai', config: { providers: { 'halv-managed': {
      displayName: 'HALV CAD', api: 'openai-completions', apiKeyEnv: 'HALV_DESKTOP_MODEL_TOKEN',
      baseURL: `http://127.0.0.1:${address.port}/v1`, models,
    } } } }, { id: 'agent-default-model', config: { provider: 'halv-managed', model: models[0]!.id } }]))
    return { environment: { HALV_DESKTOP_MODEL_PATCH: patch, HALV_DESKTOP_MODEL_TOKEN: token }, dispose }
  } catch (error) {
    await dispose()
    throw error
  }
}
