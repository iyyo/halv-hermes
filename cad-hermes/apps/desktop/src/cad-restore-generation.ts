import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readFile, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { z } from 'zod'
import { LocalDrawingDeliveryError } from './cad-local-delivery.ts'
import type { LocalCadChannel } from './cad-local-drawing.ts'

const file = z.object({ path: z.string(), bytes: z.int().positive(), sha256: z.string().regex(/^[a-f0-9]{64}$/u) })
const calibrationSchema = z.object({
  mode: z.enum(['model_calibrated', 'estimated']), baselineDimensionId: z.string().optional(),
  transforms: z.array(z.object({ pageId: z.string(), matrix: z.array(z.number()).length(9) })),
  residuals: z.array(z.object({ dimensionId: z.string(), expected: z.number().positive(), actual: z.number().positive(),
    absoluteError: z.number().nonnegative() })),
})
type Calibration = z.infer<typeof calibrationSchema>
const receiptSchema = z.object({
  version: z.literal(1), sessionId: z.string(), jobId: z.uuid(), revision: z.int().positive(), attempt: z.int().positive(),
  state: z.enum(['generating', 'completed', 'failed', 'reconciling']),
  summary: z.string(), error: z.string().optional(), updatedAt: z.int().nonnegative(),
  artifacts: z.object({ dwg: file, pdf: file.optional() }).optional(),
  calibration: calibrationSchema.optional(),
})
type Receipt = z.infer<typeof receiptSchema>

async function artifact(path: string) {
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(path) as AsyncIterable<Buffer>) hash.update(bytes)
  return { path, bytes: (await stat(path)).size, sha256: hash.digest('hex') }
}

/** Persist write intent before starting CAD and preserve unknown outcomes across restarts. */
export class CadRestoreGeneration {
  readonly #active = new Set<string>()
  constructor(private readonly directory: string, private readonly draw: LocalCadChannel['draw'],
    private readonly publish: (sessionId: string, jobId: string) => void) {}

  /** Include Main-owned restoration writes in quit and updater inspections. */
  get active(): boolean { return this.#active.size > 0 }

  /** Return the last write outcome without dispatching a drawing. */
  async read(sessionId: string, jobId: string): Promise<Receipt | undefined> {
    let contents: string
    try { contents = await readFile(this.#path(sessionId, jobId), 'utf8') } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
    const receipt = receiptSchema.parse(JSON.parse(contents))
    if (receipt.sessionId !== sessionId || receipt.jobId !== jobId) throw new Error('还原写入记录归属不匹配。')
    if (receipt.state === 'generating' && !this.#active.has(this.#path(sessionId, jobId))) {
      return { ...receipt, state: 'reconciling', error: '上次写入已中断，请核对 CAD 中的文档和本机产物。' }
    }
    return receipt
  }

  /** Start once for a reviewed revision. A known clean failure may be retried explicitly. */
  async start(sessionId: string, jobId: string, revision: number, manifest: string, summary: string,
    calibration?: Calibration, featureSheet?: string) {
    const path = this.#path(sessionId, jobId)
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    return withFileLock(path, async () => {
      const previous = await this.read(sessionId, jobId)
      if (previous && previous.state !== 'failed') return { jobId, state: previous.state }
      const initial: Receipt = { version: 1, sessionId, jobId, revision, attempt: (previous?.attempt ?? 0) + 1,
        state: 'generating', summary, updatedAt: Date.now(), ...(calibration ? { calibration: calibrationSchema.parse(calibration) } : {}) }
      this.#active.add(path)
      try {
        await writeFileAtomic(path, JSON.stringify(initial), { mode: 0o600, dirMode: 0o700 })
      } catch (error) { this.#active.delete(path); throw error }
      void this.#execute(path, initial, manifest, featureSheet)
      return { jobId, state: 'generating' as const }
    })
  }

  async #execute(path: string, initial: Receipt, manifest: string, featureSheet?: string): Promise<void> {
    try {
      const result = await this.draw(manifest, initial.sessionId, initial.jobId, initial.summary,
        featureSheet === undefined ? undefined : { featureSheet })
      const [dwg, pdf] = await Promise.all([artifact(result.dwgPath), result.pdfPath && artifact(result.pdfPath)])
      const summary = pdf ? initial.summary : initial.summary + ' PDF 导出失败，已保留 DWG。'
      await writeFileAtomic(path, JSON.stringify({ ...initial, summary, state: 'completed', artifacts: { dwg, pdf }, updatedAt: Date.now() }),
        { mode: 0o600, dirMode: 0o700 })
    } catch (error) {
      const state = error instanceof LocalDrawingDeliveryError && !error.mayHaveWritten ? 'failed' : 'reconciling'
      try {
        await writeFileAtomic(path, JSON.stringify({ ...initial, state,
          error: error instanceof Error ? error.message : '图纸写入结果需要核对。', updatedAt: Date.now() }),
        { mode: 0o600, dirMode: 0o700 })
      } catch { console.error('cad_restore_receipt_write_failed') }
    } finally {
      this.#active.delete(path)
      try { this.publish(initial.sessionId, initial.jobId) } catch { console.error('cad_restore_notification_failed') }
    }
  }

  #path(sessionId: string, jobId: string): string {
    if (!sessionId || sessionId.length > 256 || !z.uuid().safeParse(jobId).success) throw new Error('还原任务标识无效。')
    return join(this.directory, createHash('sha256').update(sessionId).digest('hex'), `${jobId}.json`)
  }
}
