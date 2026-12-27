import { createHash } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { basename, join, normalize } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { z } from 'zod'
import { validateLocalDwg, validateLocalPdf } from './cad-restore-result.ts'
import type { DrawingRoot } from './cad-output-folder.ts'

const recordSchema = z.strictObject({
  version: z.literal(1),
  sessionId: z.string().min(1).max(256),
  jobId: z.uuid(),
  dwgPath: z.string().min(1).max(4096),
  pdfPath: z.string().min(1).max(4096).optional(),
  summary: z.string().min(1).max(2000),
})

type LocalCadResult = Omit<z.infer<typeof recordSchema>, 'version' | 'sessionId'>
const archiveSchema = z.strictObject({ version: z.literal(2), records: z.array(recordSchema) })
type HistoricalDrawing = { dwgPath: string; pdfPath?: string | undefined; turn: number }

/** Keep all deliveries for the session, including the original single-record format. */
export class CadLocalResultStore {
  readonly #latest = new Map<string, LocalCadResult>()
  readonly #recovered = new Map<string, Map<string, LocalCadResult>>()
  constructor(private readonly directory: string, private readonly drawingsRoot: DrawingRoot) {}

  /** Keep the latest completed drawing available even when persistence fails. */
  current(sessionId: string) {
    return this.#latest.get(sessionId)
  }

  /** Save a result after the writer has verified the DWG. */
  async save(sessionId: string, result: LocalCadResult): Promise<void> {
    const record = recordSchema.parse({ ...result, sessionId, version: 1 })
    this.#latest.set(sessionId, result)
    const path = this.#path(sessionId)
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    await withFileLock(path, async () => {
      const records = (await this.#records(sessionId)).filter(item => item.jobId !== record.jobId)
      records.push(record)
      await writeFileAtomic(path, JSON.stringify({ version: 2, records }), { mode: 0o600 })
    })
  }

  async #records(sessionId: string): Promise<z.infer<typeof recordSchema>[]> {
    try {
      const data: unknown = JSON.parse(await readFile(this.#path(sessionId), 'utf8'))
      const saved = z.union([recordSchema, archiveSchema]).parse(data)
      const records = saved.version === 1 ? [saved] : saved.records
      if (records.some(record => record.sessionId !== sessionId)) throw new Error('还原记录与当前会话不匹配。')
      return records
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }

  /** Never accept a path from the renderer. Resolve a selected job again on each open. */
  async list(sessionId: string, drawings: HistoricalDrawing[]) {
    const saved = await this.#records(sessionId)
    const latest = this.current(sessionId) ?? saved.at(-1)
    const byPath = new Map<string, LocalCadResult>()
    for (const record of saved) byPath.set(normalize(record.dwgPath), record)
    if (latest) byPath.set(normalize(latest.dwgPath), latest)
    const recovered = new Map<string, LocalCadResult>()
    const turns = new Map<string, number>()
    const results: LocalCadResult[] = []
    for (const entry of drawings) {
      const path = normalize(entry.dwgPath)
      if (turns.has(path)) continue
      turns.set(path, entry.turn)
      const known = byPath.get(path)
      if (known) {
        results.push(known)
        byPath.delete(path)
      } else {
        const jobId = createHash('sha256').update(sessionId).update('\0').update(path).digest('hex')
        const result = { jobId, dwgPath: path, pdfPath: entry.pdfPath, summary: basename(path) }
        recovered.set(jobId, result)
        results.push(result)
      }
    }
    if (recovered.size) this.#recovered.set(sessionId, recovered)
    results.push(...byPath.values())
    return Promise.all(results.map(async (record) => {
      const hasPdf = Boolean(record.pdfPath) || await this.#siblingPdf(record.dwgPath)
      return {
        jobId: record.jobId, name: basename(record.dwgPath), summary: record.summary,
        hasPdf, turn: turns.get(normalize(record.dwgPath)),
      }
    }))
  }

  async #siblingPdf(path: string) {
    try {
      const dwg = await validateLocalDwg(this.drawingsRoot, path)
      await validateLocalPdf(dwg, dwg.replace(/\.dwg$/iu, '.pdf'))
      return true
    } catch {
      return false
    }
  }

  /** Recover one job or the latest result. A missing record has no result. */
  async read(sessionId: string, requested?: string): Promise<LocalCadResult | undefined> {
    try {
      let record = this.current(sessionId)
      if (requested !== undefined && record?.jobId !== requested) record = this.#recovered.get(sessionId)?.get(requested)
      if (!record) {
        const saved = await this.#records(sessionId)
        record = requested === undefined ? this.current(sessionId) ?? saved.at(-1) : saved.find(item => item.jobId === requested)
        if (!record) return undefined
      }
      const { jobId, summary } = record
      const dwgPath = await validateLocalDwg(this.drawingsRoot, record.dwgPath)
      // Older vector jobs persisted only the DWG despite exporting a sibling PDF.
      const candidate = record.pdfPath ?? dwgPath.replace(/\.dwg$/iu, '.pdf')
      const pdfPath = await validateLocalPdf(dwgPath, candidate).catch(() => undefined)
      if (requested === undefined && this.current(sessionId) && this.current(sessionId) !== record) return await this.read(sessionId)
      return { jobId, summary, dwgPath, ...(pdfPath ? { pdfPath } : {}) }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
  }

  #path(sessionId: string): string {
    if (sessionId.length === 0 || sessionId.length > 256) throw new Error('会话标识无效。')
    const filename = createHash('sha256').update(sessionId).digest('hex') + '.json'
    return join(this.directory, filename)
  }
}
