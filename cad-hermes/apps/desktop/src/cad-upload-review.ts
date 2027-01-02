import { basename, extname, isAbsolute } from 'node:path'
import type { CadHistoryChannel } from './cad-history-channel.ts'
import type { PrecisionStore } from './cad-precision-store.ts'
import { drawingFormat, precisionSizeIssue, reviewUploadedDwg } from './cad-local-precision.ts'
import { z } from 'zod'
import { flangeChange, requestedGroup, sectionChange } from './cad-precision-contract.ts'
import { precisionHash } from './cad-precision-evidence.ts'
import type { MatchFlange } from './cad-local-queries.ts'

const upload = z.strictObject({ digest: precisionHash, change: flangeChange, target: requestedGroup.optional() })
  .refine(item => !item.target || !sectionChange(item.change))
const pair = z.strictObject({ digest: precisionHash, pdfDigest: precisionHash })
  .refine(source => source.digest !== source.pdfDigest)

const request = z.union([upload, pair])

function parseUpload(input: unknown): z.infer<typeof request> | { digest: string } | undefined {
  if (typeof input !== 'string' || input.length > 512) return
  if (precisionHash.safeParse(input).success) return { digest: input }
  try {
    return request.safeParse(JSON.parse(input)).data
  } catch {
    return
  }
}

export interface UploadReview {
  parent?: (session: string, digest: string, turn: number, pdfDigest?: string) => ReturnType<MatchFlange>
  history: Pick<CadHistoryChannel, 'read'>
  progress(sessionId: string, jobId: string, reading: boolean): void
}

/** Resolve the digest from committed user attachments only. Never accept paths from a drawing request. */
export async function runUploadReview(input: unknown, sessionId: string, requestId: string, script: string,
  owner: () => string | undefined, store: PrecisionStore | undefined, review: UploadReview | undefined,
  signal: AbortSignal, stopped: () => boolean) {
  const source = parseUpload(input)
  if (!review || !store || !sessionId.trim() || sessionId.length > 256 || !source) throw new Error('请重新上传一份 DWG 或 DXF 原图。')
  const identity = owner()
  function checkSession() {
    if (signal.aborted || stopped() || owner() !== identity) throw new Error('原图审阅已停止，请在原会话重试。')
  }
  checkSession()
  review.progress(sessionId, requestId, true)
  try {
    const { uploads } = await review.history.read(sessionId)
    checkSession()
    const file = uploads.findLast(item => item.id.toLowerCase() === 'sha256:' + source.digest &&
      isAbsolute(item.path) && basename(item.path) === item.name && drawingFormat(item.name))
    if (!file) throw new Error('当前会话找不到原图。')
    let reference: { path: string; digest: string } | undefined
    if ('pdfDigest' in source) {
      const { pdfDigest } = source
      const sameTurn = uploads.filter(item => item.turn === file.turn)
      const pdf = sameTurn.find(item => item.id.toLowerCase() === 'sha256:' + pdfDigest)
      if (sameTurn.length !== 2 || !pdf || !isAbsolute(pdf.path) || basename(pdf.path) !== pdf.name ||
          extname(pdf.name).toLowerCase() !== '.pdf') throw new Error('请选择同轮上传的配套 PDF。')
      reference = { path: pdf.path, digest: pdfDigest }
    }
    const issue = await precisionSizeIssue(file.path, reference?.path)
    checkSession()
    if (issue) return JSON.stringify({ issue })
    const args = [script, file.path, source.digest, sessionId, identity, store, signal] as const
    const edit = 'change' in source ? source : undefined
    const summary = reference
      ? await reviewUploadedDwg(...args, undefined, file.turn, undefined, reference)
      : await reviewUploadedDwg(...args, edit?.change, file.turn, edit?.target)
    checkSession()
    return JSON.stringify(summary)
  } catch {
    checkSession()
    throw new Error('无法核对上传的图纸，请重新上传原图后重试。')
  } finally {
    review.progress(sessionId, requestId, false)
  }
}
