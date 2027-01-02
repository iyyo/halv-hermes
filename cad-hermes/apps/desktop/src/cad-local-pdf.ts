/** Re-export only the preview from the verified source of one local revision. */
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'
import { drawingFileHash, existingPdfError, publishLocalPdf, runDrawingStage, type LocalDrawingFiles } from './cad-local-delivery.ts'
import { type CadLocalResultStore, pdfStatus } from './cad-local-result-store.ts'
import { validateLocalPdf } from './cad-restore-result.ts'

const requestSchema = z.strictObject({
  action: z.literal('local-retry-pdf'), sessionId: z.string().min(1).max(256), jobId: z.uuid(),
})
type Receipt = { jobId: string; summary: string; hasPdf: true }
type Options = {
  script: string
  store: CadLocalResultStore
  register: (path: string) => void
  owner: () => string | undefined
  archive: (sessionId: string, jobId: string, drawing: string, preview: string, files: LocalDrawingFiles) => Promise<void>
}

async function retry(options: Options, sessionId: string, jobId: string): Promise<Receipt> {
  const { store, script, register } = options
  const result = await store.read(sessionId, jobId)
  if (!result || result.jobId !== jobId) throw new Error('图纸记录已失效。')
  if (result.pdfPath) {
    if (!result.pdfHash || await drawingFileHash(result.pdfPath) !== result.pdfHash) throw existingPdfError()
    register(result.pdfPath)
    return { jobId, hasPdf: true, summary: result.summary }
  }
  if (!result.pdfSource) throw new Error('当前版本缺少 DWG 校验记录。')
  const reader = process.env.HALV_CAD_DWGREAD
  if (!reader || !isAbsolute(reader)) throw new Error('请配置 DWG 回读工具。')
  const { dwgHash, bounds } = result.pdfSource
  const input = bounds ? { sheet: { bounds } } : {}
  const folder = await mkdtemp(join(tmpdir(), 'halv-preview-'))
  const drawing = join(folder, 'drawing.dwg')
  const preview = join(folder, 'drawing.pdf')
  const pdfPath = result.dwgPath.replace(/\.dwg$/iu, '.pdf')
  try {
    await copyFile(result.dwgPath, drawing)
    if (await drawingFileHash(drawing) !== dwgHash) throw new Error('DWG 已修改，请核对原图。')
    await writeFile(join(folder, 'input.json'), JSON.stringify(input), { flag: 'wx' })
    await runDrawingStage(script, folder, 'drawing', 'render-existing', ['--reader', reader])
    await validateLocalPdf(drawing, preview)
    const current = await store.read(sessionId, jobId)
    if (current?.dwgPath !== result.dwgPath || await drawingFileHash(result.dwgPath) !== dwgHash) {
      throw new Error('导出期间原图已变化，请重新核对。')
    }
    const pdfHash = await publishLocalPdf(preview, pdfPath, hash =>
      store.bindPdf(sessionId, jobId, result.dwgPath, pdfPath, hash))
    register(pdfPath)
    const { summary } = pdfStatus(result, true)
    const owner = result.pdfSource.owner
    if (owner && owner === options.owner()) {
      await options.archive(sessionId, jobId, drawing, preview, { ...result, pdfPath, pdfHash }).catch(() => {
        console.error('cad_local_pdf_archive_failed')
      })
    }
    return { jobId, summary, hasPdf: true }
  } finally {
    await rm(folder, { recursive: true, force: true }).catch(() => { console.warn('cad_pdf_cleanup_failed') })
  }
}

/** Coalesce concurrent clicks in multiple windows without changing the active drawing. */
export function createPdfRetry(options: Options) {
  const pending = new Map<string, Promise<Receipt>>()
  return (request: unknown) => {
    const { sessionId, jobId } = requestSchema.parse(request)
    const key = JSON.stringify([sessionId, jobId])
    const active = pending.get(key)
    if (active) return active
    const task = retry(options, sessionId, jobId).finally(() => { pending.delete(key) })
    pending.set(key, task)
    return task
  }
}
