import { drawingPath, type DrawingRoot } from './cad-output-folder.ts'
import type { CadLocalResultStore } from './cad-local-result-store.ts'
import type { UploadReview } from './cad-upload-review.ts'
import { z } from 'zod'

export type MatchFlange = CadLocalResultStore['matchFlange']

const hash = z.string().regex(/^[a-f0-9]{64}$/u)
const attachment = z.strictObject({ digest: hash, turn: z.int().nonnegative(), pdfDigest: hash.optional() })
  .refine(source => source.digest !== source.pdfDigest)

async function resolveReview(input: unknown, session: string, parent: UploadReview['parent']) {
  if (!parent || typeof input !== 'string' || input.length > 208) throw new Error('无法核对原图。')
  const { digest, turn, pdfDigest } = attachment.parse(JSON.parse(input))
  return pdfDigest === undefined ? parent(session, digest, turn) : parent(session, digest, turn, pdfDigest)
}

export function localCadQuery(message: object, root: DrawingRoot, sessionId: string,
  owner: () => string | undefined, match: MatchFlange | undefined,
  reply: (result: { value: string } | { error: string }) => void, parent?: UploadReview['parent']) {
  if (!('operation' in message)) return false
  if (message.operation === 'output-roots') {
    reply({ value: JSON.stringify(typeof root === 'string' ? [root] : root.roots) })
    return true
  }
  if (message.operation === 'output-root') {
    void drawingPath(root).then((value) => { reply({ value }) }, (error: unknown) => {
      reply({ error: error instanceof Error ? error.message : '读取图纸保存位置失败。' })
    })
    return true
  }
  if (message.operation !== 'match-flange' && message.operation !== 'review-parent') return false
  const digest = 'input' in message ? message.input : undefined
  const review = message.operation === 'review-parent'
  if (!sessionId.trim() || sessionId.length > 256) {
    reply(review ? { error: '会话无效。' } : { value: 'null' })
    return true
  }
  const identity = owner()
  let lookup: ReturnType<MatchFlange>
  if (review) lookup = resolveReview(digest, sessionId, parent)
  else if (match && typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest)) lookup = match(sessionId, digest)
  else {
    reply({ value: 'null' })
    return true
  }
  void lookup.then((result) => {
    if (identity !== owner()) {
      reply({ error: '账号已切换，请重新上传原图。' })
      return
    }
    reply({ value: JSON.stringify(result && { jobId: result.jobId, flange: result.flange }) })
  }, () => { reply({ error: '原图版本核对失败，请重新上传原图。' }) })
  return true
}
