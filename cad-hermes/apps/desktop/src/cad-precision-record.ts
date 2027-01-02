import { createHash } from 'node:crypto'
import { open, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { z } from 'zod'
import { precisionReview, projectionCandidateId, type PrecisionDecision, type PrecisionReview, type ViewDecision,
  type SectionBindingDecision, type SectionRegionDecision, type ProjectionDecision } from './cad-precision-contract.ts'
import { precisionHash } from './cad-precision-evidence.ts'
import { blockedPage } from './cad-precision-pair.ts'
import { projectionIds } from './cad-precision-inspection.ts'

export function reviewId(scope: string, dwg: string, pdf: string | undefined, rows: PrecisionReview['rows'],
  rebuild?: PrecisionReview['rebuild'], scale?: PrecisionReview['flangeScale']) {
  // Read-only PDF locations can be added on a rescan without orphaning saved decisions.
  const evidence = rows.map(row => ({ ...row, options: row.options.filter(option => !option.outline) }))
  return digest(JSON.stringify([scope, dwg, pdf, evidence, ...(rebuild ? [rebuild] : []), ...(scale ? [scale] : [])]))
}

const record = z.object({
  uploadTurn: z.int().nonnegative().optional(),
  scope: precisionHash, dwg: precisionHash, pdf: precisionHash.optional(), pdfPath: z.string().optional(),
  dwgPath: z.string().optional(),
  pdfPageSizes: z.array(z.strictObject({
    page: z.int().positive(), width: z.number().positive(), height: z.number().positive(),
  })).max(50).optional(),
  openedAt: z.number(), review: precisionReview, retired: z.boolean().optional(),
})
export type RecordData = z.infer<typeof record>

export function digest(value: string | Buffer) {
  return createHash('sha256').update(value).digest('hex')
}

export function verify(review: PrecisionReview, decisions: PrecisionDecision[], saving = false) {
  const rows = new Map(review.rows.map(row => [row.id, row]))
  for (const decision of decisions) {
    const row = rows.get(decision.id)
    if (!row) throw new Error('有重复或未知的尺寸，请重新核对。')
    rows.delete(decision.id)
    const option = row.options.find(item => item.id === decision.source)
    if (decision.pdfView && !option?.page) throw new Error('仅 PDF 候选可关联原页视图。')
    if (decision.source === 'manual') {
      if (decision.value <= 0 || !decision.reason) throw new Error('请填写正数和更正依据。')
    } else {
      if (!option || option.value !== decision.value) throw new Error('所选依据与原图读数不符，请重新核对。')
      if (option.outline) throw new Error('PDF 轮廓读数仅供定位，请核对原图后选择其他依据。')
      if (saving && option.page) {
        const previous = review.decisions.find(item => item.id === decision.id)
        if (isDeepStrictEqual(previous, decision)) continue
        if (blockedPage(review.titleEvidence, option.page)) throw new Error('图号或版次冲突，请重新选择同版图纸。')
        if (!decision.pdfView) throw new Error('请填写 PDF 视图及特性位置。')
      }
    }
  }
}

function verifyViews(review: PrecisionReview, decisions: ViewDecision[]) {
  const ids = projectionIds(review.viewMatches)
  for (const decision of decisions) {
    if (!ids.delete(decision.id)) throw new Error('有重复或未知的投影，请重新核对。')
  }
}

export function verifyProjectionDecisions(review: PrecisionReview, decisions: ProjectionDecision[]) {
  const candidates = new Map((review.connectionGeometry?.projectionCandidates ?? [])
    .filter(item => item.evidenceFingerprint).map(item => [projectionCandidateId(item), item]))
  const seen = new Set<string>()
  for (const decision of decisions) {
    if (seen.has(decision.id)) throw new Error('有重复的投影确认，请重新核对。')
    seen.add(decision.id)
    const candidate = candidates.get(decision.id)
    if (!candidate || candidate.evidenceFingerprint !== decision.evidenceFingerprint) {
      throw new Error('投影依据已变化，请重新读图。')
    }
  }
}

export function canAcceptSectionCandidate(binding: { status: string; candidateIndices: readonly number[] }, candidateIndex?: number) {
  if (binding.status === 'unmatched') return false
  return binding.candidateIndices.length === 1 ||
    (candidateIndex !== undefined && binding.candidateIndices.includes(candidateIndex))
}

export function verifySectionBindings(review: PrecisionReview, decisions: SectionBindingDecision[]) {
  const bindings = new Map(review.connectionGeometry?.pdfSectionEvidence?.bindings.map(item => [item.handle, item]) ?? [])
  const seen = new Set<string>()
  for (const decision of decisions) {
    if (seen.has(decision.handle)) throw new Error('有重复的剖视绑定确认，请重新核对。')
    seen.add(decision.handle)
    const binding = bindings.get(decision.handle)
    if (!binding || binding.evidenceFingerprint !== decision.evidenceFingerprint) {
      throw new Error('剖视绑定依据已变化，请重新读图。')
    }
    if (decision.candidateIndex !== undefined && !binding.candidateIndices.includes(decision.candidateIndex)) {
      throw new Error('剖视候选编号已变化，请重新读图。')
    }
    if (decision.status === 'accepted' && !canAcceptSectionCandidate(binding, decision.candidateIndex)) {
      throw new Error('歧义或未匹配的剖视候选不能直接确认。')
    }
  }
}

export function verifySectionRegions(review: PrecisionReview, decisions: SectionRegionDecision[]) {
  const bindings = new Map(review.connectionGeometry?.pdfSectionEvidence?.regionBindings
    ?.map(item => [item.regionId, item]) ?? [])
  const regions = new Map(review.connectionGeometry?.sectionView.regions?.map(item => [item.id, item]) ?? [])
  const seen = new Set<string>()
  for (const decision of decisions) {
    if (seen.has(decision.regionId)) throw new Error('有重复的剖面区域确认，请重新核对。')
    seen.add(decision.regionId)
    const binding = bindings.get(decision.regionId)
    if (!binding || binding.evidenceFingerprint !== decision.evidenceFingerprint) {
      throw new Error('剖面区域依据已变化，请重新读图。')
    }
    if (decision.candidateIndex !== undefined && !binding.candidateIndices.includes(decision.candidateIndex)) {
      throw new Error('剖面区域候选编号已变化，请重新读图。')
    }
    if (decision.status === 'accepted' && !canAcceptSectionCandidate(binding, decision.candidateIndex)) {
      throw new Error('歧义或未匹配的剖面区域不能直接确认。')
    }
    if (decision.status === 'accepted' && regions.get(decision.regionId)?.category !== undefined &&
        (!decision.category || decision.category === 'unknown')) {
      throw new Error('剖面区域类别未确认，不能生成正式识别稿。')
    }
  }
}

export async function read(path: string, scope: string, jobId: string) {
  let contents: string
  try {
    contents = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw new Error('读取尺寸确认记录失败。')
  }
  const data = record.parse(JSON.parse(contents))
  if (data.scope !== scope || data.review.jobId !== jobId) throw new Error('尺寸记录归属不符。')
  if (reviewId(scope, data.dwg, data.pdf, data.review.rows, data.review.rebuild, data.review.flangeScale) !== jobId) {
    throw new Error('尺寸依据已变化，请重新读图。')
  }
  verify(data.review, data.review.decisions)
  verifyViews(data.review, data.review.viewDecisions ?? [])
  verifyProjectionDecisions(data.review, data.review.projectionDecisions ?? [])
  verifySectionBindings(data.review, data.review.sectionBindingDecisions ?? [])
  verifySectionRegions(data.review, data.review.sectionRegionDecisions ?? [])
  return data
}

export async function write(path: string, data: RecordData) {
  await writeFileAtomic(path, JSON.stringify(data), { mode: 0o600, dirMode: 0o700 })
}

/** Connection drafts always use the empty-row identity of this exact CAD/PDF pair. */
export async function revokeConnectionDraft(folder: string, scope: string, dwg: string, pdf: string | undefined,
  keep: string, check: () => void) {
  const id = reviewId(scope, dwg, pdf, [])
  if (id === keep) return
  const path = join(folder, id + '.json')
  await withFileLock(path, async () => {
    const data = await read(path, scope, id)
    if (!data?.review.connectionDraft || data.retired) return
    check()
    const review = { ...data.review, connectionDraft: undefined, revision: data.review.revision + 1 }
    await write(path, { ...data, review })
  })
}

/** A later instruction for the same attachment supersedes even an unconfirmed valid target. */
export async function retireRebuilds(folder: string, scope: string, dwg: string, keep: string, check: () => void) {
  let retired = false
  for (const file of await readdir(folder)) {
    if (!/^[a-f0-9]{64}\.json$/u.test(file) || file === keep + '.json') continue
    const id = file.slice(0, -5)
    const path = join(folder, file)
    const previous = await read(path, scope, id)
    if (!previous?.review.rebuild || previous.retired || previous.dwg !== dwg) continue
    await withFileLock(path, async () => {
      const data = await read(path, scope, id)
      if (!data || data.retired) return
      check()
      await write(path, { ...data, retired: true, review: { ...data.review, revision: data.review.revision + 1 } })
      retired = true
    })
  }
  return retired
}

export async function originalPdf(data: Pick<RecordData, 'pdf' | 'pdfPath'>) {
  if (!data.pdfPath || !data.pdf) throw new Error('原 PDF 不可用。')
  const file = await open(data.pdfPath, 'r').catch(() => { throw new Error('原 PDF 已移走，请重新选择图纸。') })
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > 32 * 1024 * 1024) throw new Error('原 PDF 不可用。')
    const bytes = await file.readFile()
    if (digest(bytes) !== data.pdf) throw new Error('原 PDF 已变化，请重新读图后核对。')
    return bytes
  } finally {
    await file.close()
  }
}
