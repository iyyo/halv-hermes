import { createHash } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { z } from 'zod'
import { cadRestoreJournalPath, readCadRestoreDraft } from './cad-restore-recognition-journal.ts'
import type { CadRestoreRecognition, CadRestoreRecognitionLimits } from './cad-restore-recognition.ts'

const sourceImage = z.object({ pageId: z.string().min(1), attachmentId: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  data: z.string().max(12 * 1024 * 1024), mediaType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
  bytes: z.int().positive().max(8 * 1024 * 1024), width: z.int().positive(), height: z.int().positive() })

function pathFor(directory: string, sessionId: string, jobId: string, pageId: string): string {
  const folder = cadRestoreJournalPath(directory, sessionId, jobId).replace(/\.json$/u, '-pages')
  return join(folder, createHash('sha256').update(pageId).digest('hex') + '.json')
}

/** Persist verified normalized page images supplied by the attachment service. */
export async function saveCadRestoreSourceImages(directory: string, sessionId: string, jobId: string,
  input: unknown, recognition: CadRestoreRecognition) {
  const images = z.array(sourceImage).max(4).parse(input ?? [])
  if (new Set(images.map(image => image.pageId)).size !== images.length) throw new Error('识别页图重复。')
  for (const image of images) {
    const page = recognition.pages.find(page => page.id === image.pageId)
    const data = Buffer.from(image.data, 'base64')
    if (!page || page.width !== image.width || page.height !== image.height || data.length !== image.bytes ||
      data.toString('base64') !== image.data || `sha256:${createHash('sha256').update(data).digest('hex')}` !== image.attachmentId) {
      throw new Error('识别页图与来源记录不一致。')
    }
    // The conversation attachment service decoded and verified these bytes before
    // the trusted Host supplied them. Main preserves that exact image and hash.
    const stored = Buffer.from(JSON.stringify(image))
    const path = pathFor(directory, sessionId, jobId, page.id)
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await withFileLock(path, async () => {
      let existing: Buffer | undefined
      try { existing = await readFile(path) } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error
      }
      if (existing && !existing.equals(stored)) throw new Error('已有识别页图与本次输入不同。')
      if (!existing) await writeFileAtomic(path, stored, { mode: 0o600, dirMode: 0o700 })
    })
  }
}

/** Serve one task-owned source image without accepting renderer-supplied filesystem paths. */
export async function readCadRestoreSourceImage(directory: string, sessionId: string, jobId: string, pageId: string,
  limits: CadRestoreRecognitionLimits) {
  const draft = await readCadRestoreDraft(directory, sessionId, jobId, limits)
  const page = draft?.snapshot.recognition.pages.find(page => page.id === pageId)
  if (!page) throw new Error('识别稿来源页不存在。')
  const image = sourceImage.parse(JSON.parse(await readFile(pathFor(directory, sessionId, jobId, pageId), 'utf8')))
  if (image.pageId !== pageId || image.width !== page.width || image.height !== page.height ||
      `sha256:${createHash('sha256').update(Buffer.from(image.data, 'base64')).digest('hex')}` !== image.attachmentId) {
    throw new Error('保存的原图预览校验失败。')
  }
  return { data: image.data, mediaType: image.mediaType, width: page.width, height: page.height }
}
