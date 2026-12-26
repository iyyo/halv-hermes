import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { z } from 'zod'
import { parseCadRestoreRecognition, type CadRestoreRecognitionLimits, type CadRestoreReviewEventData } from './cad-restore-recognition.ts'
import { parseCadRestoreReviewJournal, serializeCadRestoreReviewJournal } from './cad-restore-review-state.ts'

/** Locate one task under its conversation's private directory. */
export function cadRestoreJournalPath(directory: string, sessionId: string, jobId: string): string {
  if (!sessionId || sessionId.length > 128 || !z.uuid().safeParse(jobId).success) throw new Error('识别稿任务标识无效。')
  return join(directory, createHash('sha256').update(sessionId).digest('hex'), `${jobId}.json`)
}

/** Read one owned task. Missing journals are distinct from invalid stored contents. */
export async function readCadRestoreDraft(directory: string, sessionId: string, jobId: string, limits: CadRestoreRecognitionLimits) {
  const path = cadRestoreJournalPath(directory, sessionId, jobId)
  let contents: Buffer
  try {
    if ((await stat(path)).size > limits.maxJournalBytes) throw new Error('识别稿超出存储限制。')
    contents = await readFile(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return undefined
    throw error
  }
  const result = parseCadRestoreReviewJournal(contents, limits)
  if (result.snapshot.sessionId !== sessionId || result.snapshot.jobId !== jobId) throw new Error('识别稿会话归属不匹配。')
  return result
}

/** List summaries from validated journals in exactly one conversation. */
export async function listCadRestoreDrafts(directory: string, sessionId: string, limits: CadRestoreRecognitionLimits) {
  const folder = dirname(cadRestoreJournalPath(directory, sessionId, '00000000-0000-4000-8000-000000000000'))
  let entries
  try { entries = await readdir(folder, { withFileTypes: true }) } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return []
    throw error
  }
  const results = []
  for (const entry of entries) {
    const jobId = entry.name.replace(/\.json$/u, '')
    if (!entry.isFile() || !entry.name.endsWith('.json') || !z.uuid().safeParse(jobId).success) continue
    const result = await readCadRestoreDraft(directory, sessionId, jobId, limits)
    if (result) results.push(result.snapshot)
  }
  return results.reverse()
}

/** Save the first recognition event once for an authenticated Host request. */
export async function saveCadRestoreDraft(directory: string, sessionId: string, requestId: string, input: unknown,
  limits: CadRestoreRecognitionLimits) {
  const envelope = z.strictObject({ sourceEventSeq: z.int().positive(), recognition: z.unknown() }).parse(input)
  const recognition = parseCadRestoreRecognition(envelope.recognition, limits)
  const path = cadRestoreJournalPath(directory, sessionId, requestId)
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  return withFileLock(path, async () => {
    const existing = await readCadRestoreDraft(directory, sessionId, requestId, limits)
    if (existing) {
      const first = existing.events[0]!
      if (first.data.type !== 'recognition_ready' || first.data.sourceEventSeq !== envelope.sourceEventSeq ||
          !isDeepStrictEqual(first.data.recognition, recognition)) throw new Error('同一请求已保存另一份识别稿。')
      return { ...existing.snapshot, duplicate: true }
    }
    const event = { sessionId, jobId: requestId, seq: 1, time: Date.now(),
      data: { type: 'recognition_ready' as const, requestId, sourceEventSeq: envelope.sourceEventSeq, recognition } }
    await writeFileAtomic(path, serializeCadRestoreReviewJournal([event], limits), { mode: 0o600, dirMode: 0o700 })
    return { jobId: requestId, revision: 1, state: 'awaiting_review' as const, lastSeq: 1, duplicate: false }
  })
}

/** Append a revision only after Main has authenticated the user action and checked active writes. */
export async function appendCadRestoreReviewEvent(directory: string, sessionId: string, jobId: string,
  expectedRevision: number, data: Exclude<CadRestoreReviewEventData, { type: 'recognition_ready' }>, limits: CadRestoreRecognitionLimits,
  beforeAppend?: () => Promise<void>) {
  const path = cadRestoreJournalPath(directory, sessionId, jobId)
  return withFileLock(path, async () => {
    await beforeAppend?.()
    const existing = await readCadRestoreDraft(directory, sessionId, jobId, limits)
    if (!existing) throw new Error('识别稿不存在。')
    if (existing.snapshot.revision !== expectedRevision) throw new Error('stale_revision')
    const event = { sessionId, jobId, seq: existing.snapshot.lastSeq + 1, time: Date.now(), data }
    const contents = serializeCadRestoreReviewJournal([...existing.events, event], limits)
    await writeFileAtomic(path, contents, { mode: 0o600, dirMode: 0o700 })
    return parseCadRestoreReviewJournal(Buffer.from(contents), limits).snapshot
  })
}
