import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { z } from 'zod'
import { validateLocalDwg, validateLocalPdf } from './cad-restore-result.ts'

const recordSchema = z.strictObject({
  version: z.literal(1),
  sessionId: z.string().min(1).max(256),
  jobId: z.uuid(),
  dwgPath: z.string().min(1).max(4096),
  pdfPath: z.string().min(1).max(4096).optional(),
  summary: z.string().min(1).max(2000),
})

type LocalCadResult = Omit<z.infer<typeof recordSchema>, 'version' | 'sessionId'>

/** Remembers the latest verified restore for each local conversation. */
export class CadLocalResultStore {
  readonly #latest = new Map<string, LocalCadResult>()
  constructor(private readonly directory: string, private readonly drawingsRoot: string) {}

  /** Keep the latest completed drawing available even when persistence fails. */
  current(sessionId: string) {
    return this.#latest.get(sessionId)
  }

  /** Save a result after the writer has verified the DWG. */
  async save(sessionId: string, result: LocalCadResult): Promise<void> {
    const record = recordSchema.parse({ ...result, sessionId, version: 1 })
    this.#latest.set(sessionId, result)
    await writeFileAtomic(this.#path(sessionId), JSON.stringify(record), { mode: 0o600, dirMode: 0o700 })
  }

  /** Recover the session's result after restart. A missing record has no result. */
  async read(sessionId: string): Promise<LocalCadResult | undefined> {
    try {
      let record = this.current(sessionId)
      if (!record) {
        const data = await readFile(this.#path(sessionId), 'utf8')
        const saved = recordSchema.parse(JSON.parse(data))
        if (saved.sessionId !== sessionId) throw new Error('还原记录与当前会话不匹配。')
        record = this.current(sessionId) ?? saved
      }
      const { jobId, summary } = record
      const dwgPath = await validateLocalDwg(this.drawingsRoot, record.dwgPath)
      // Older vector jobs persisted only the DWG despite exporting a sibling PDF.
      const candidate = record.pdfPath ?? dwgPath.replace(/\.dwg$/iu, '.pdf')
      const pdfPath = await validateLocalPdf(dwgPath, candidate).catch(() => undefined)
      if (this.current(sessionId) && this.current(sessionId) !== record) return this.read(sessionId)
      return { jobId, summary, dwgPath, ...(pdfPath ? { pdfPath } : {}) }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return undefined
      throw error
    }
  }

  #path(sessionId: string): string {
    if (sessionId.length === 0 || sessionId.length > 256) throw new Error('会话标识无效。')
    const filename = createHash('sha256').update(sessionId).digest('hex') + '.json'
    return join(this.directory, filename)
  }
}
