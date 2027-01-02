import { createHash } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { basename, join, normalize } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { z } from 'zod'
import { validateLocalDwg, validateLocalPdf } from './cad-restore-result.ts'
import type { DrawingRoot } from './cad-output-folder.ts'
import { flangeVersion, type FlangeVersion } from './cad-flange-manifest.ts'
import { stemVersion } from './cad-part-version.ts'
import { pdfSourceSchema, type LocalDrawingFiles } from './cad-local-delivery.ts'
import { readFeatureSheet } from './cad-feature-sheet.ts'
import { drawingInputHash } from './cad-drawing-replay.ts'
import { validatedInspectionDrawing } from './cad-inspection-read.ts'

const pdfBinding = z.object({
  pdfPath: z.string().min(1).max(4096),
  pdfHash: z.string().regex(/^[a-f0-9]{64}$/u),
})

const recordSchema = z.strictObject({
  version: z.literal(1),
  sessionId: z.string().min(1).max(256),
  reviewOrigin: z.string().regex(/^[a-f0-9]{64}$/u).optional(),
  jobId: z.uuid(),
  dwgPath: z.string().min(1).max(4096),
  ...pdfBinding.partial().shape,
  summary: z.string().min(1).max(2000),
  auditSummary: z.string().min(1).max(512).optional(),
  flange: flangeVersion.optional(),
  focusGroupId: z.string().optional(),
  stem: stemVersion.optional(),
  inputHash: z.string().regex(/^[a-f0-9]{64}$/u).optional(),
  pdfSource: pdfSourceSchema.optional(),
  featureHash: z.string().regex(/^[a-f0-9]{64}$/u).optional(),
}).refine(({ flange, focusGroupId }) => focusGroupId === undefined ||
  flange?.recipe.additionalGroups?.some(group => group.id === focusGroupId))

type LocalCadResult = Omit<z.infer<typeof recordSchema>, 'version' | 'sessionId'>
const archiveSchema = z.strictObject({ version: z.literal(2), records: z.array(recordSchema) })
type HistoricalDrawing = { dwgPath: string; pdfPath?: string | undefined; turn: number }
type FlangeMatch = { jobId: string; flange: FlangeVersion }

/** Only explicit parent links can carry an upload binding to the latest version. */
function reviewChain(records: LocalCadResult[], latest: LocalCadResult, origin: string) {
  const positions = new Map<string, number>()
  // A duplicate ID cannot identify a unique parent, even if only one copy precedes the child.
  for (const [index, { jobId }] of records.entries()) {
    positions.set(jobId, positions.has(jobId) ? -1 : index)
  }
  const chain = [latest]
  let version = latest
  let index = records.length - 1
  if (positions.get(latest.jobId) === -1) throw new Error('图版编号重复。')
  while (!version.reviewOrigin) {
    const parentId = version.flange?.parentId
    const prior = parentId ? positions.get(parentId) : undefined
    if (prior === undefined) {
      // A broken link to a reviewed drawing must not authorize fallback to an older chat delivery.
      if (records.some(item => item.reviewOrigin && item.flange?.drawingId === latest.flange?.drawingId)) {
        throw new Error('审阅图版的父版缺失。')
      }
      return
    }
    const parent = records[prior]
    if (prior < 0 || prior >= index || !parent?.flange || parent.flange.drawingId !== latest.flange?.drawingId) {
      throw new Error('审阅图版的父版不匹配。')
    }
    chain.push(parent)
    version = parent
    index = prior
  }
  if (version.reviewOrigin !== origin) throw new Error('请重新核对原版。')
  return chain
}

/** Derive the status from disk so an older revision never needs to be appended again. */
export function pdfStatus(record: LocalCadResult, hasPdf: boolean) {
  const summary = hasPdf ? record.summary.replace(' PDF 导出失败，已保留 DWG。', '') : record.summary
  const canRetryPdf = !hasPdf && Boolean(record.pdfSource)
  return { summary, hasPdf, ...(canRetryPdf && { canRetryPdf }) }
}

/** Both new and restored revisions can show local evidence without a saved kernel report. */
export function canReviewDrawing(record: LocalCadResult) {
  const { auditSummary, featureHash, flange, stem } = record
  return Boolean(auditSummary || (featureHash && ((flange && record.pdfHash) || flange?.recipe.flatness || flange?.recipe.position ||
    stem?.ruleScope || stem?.recipe.segments.some(segment => segment.thread))))
}

function auditAction(record: LocalCadResult) {
  return canReviewDrawing(record) ? { hasAudit: true } : {}
}

/** Public fields shared by the completion event and a restored result. */
export function localResultView(record: LocalCadResult) {
  const { jobId, flange, stem, focusGroupId } = record
  return { jobId, ...pdfStatus(record, Boolean(record.pdfPath)), flange, stem, ...(focusGroupId && { focusGroupId }),
    ...auditAction(record) }
}

// Older versions stored the DWG digest in the verified feature sheet.
async function recoverSource(record: LocalCadResult, dwgPath: string) {
  if (record.pdfSource || !record.featureHash || !(record.stem || record.flange)) return record.pdfSource
  const { jobId, featureHash, stem, flange } = record
  const { drawing, readback } = await readFeatureSheet({
    dwgPath, jobId, featureHash, ...(stem && { stem }), ...(flange && { flange }),
  })
  if (!readback) return undefined
  const sheet = z.object({ bounds: pdfSourceSchema.shape.bounds })
  const data = z.object({ sheet: sheet.optional() }).parse(drawing)
  return { dwgHash: readback.dwgSha256.toLowerCase(), bounds: data.sheet?.bounds }
}

/** Keep all deliveries for the session, including the original single-record format. */
export class CadLocalResultStore {
  readonly #latest = new Map<string, LocalCadResult>()
  readonly #recovered = new Map<string, Map<string, LocalCadResult>>()
  // An immutable feature digest can rule out a DWG, never authenticate a hit.
  readonly #dwgByFeature = new Map<string, string>()
  constructor(private readonly directory: string, private readonly drawingsRoot: DrawingRoot) {}

  /** Keep the latest completed drawing available even when persistence fails. */
  current(sessionId: string) {
    return this.#latest.get(sessionId)
  }

  /** Resolve a re-upload only against verified, persisted versions in this session. */
  async matchFlange(sessionId: string, digest: string): Promise<FlangeMatch | null> {
    if (!sessionId.trim() || sessionId.length > 256) return null
    if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/u.test(digest)) return null
    const saved = await this.#records(sessionId)
    let match: FlangeMatch | null = null
    // Each verification may read a large feature sheet and stream a DWG.
    for (const record of saved) {
      const { jobId, flange, featureHash, pdfSource, inputHash } = record
      if (!flange || record.stem || !featureHash) continue
      if (pdfSource && pdfSource.dwgHash !== digest) continue
      const known = this.#dwgByFeature.get(featureHash)
      if (known && known !== digest) continue
      try {
        const dwgPath = await validateLocalDwg(this.drawingsRoot, record.dwgPath)
        const snapshot = await readFeatureSheet({ dwgPath, jobId, flange, featureHash })
        if (!snapshot.readback) continue
        const actual = snapshot.readback.dwgSha256.toLowerCase()
        if (this.#dwgByFeature.size >= 512) this.#dwgByFeature.clear()
        this.#dwgByFeature.set(featureHash, actual)
        if (actual !== digest) continue
        if (inputHash && drawingInputHash(snapshot.drawing, { flange }) !== inputHash) continue
        validatedInspectionDrawing(snapshot)
      } catch {
        // A missing or modified historical delivery cannot supply a recipe.
        continue
      }
      if (match || saved.some(other => other !== record && other.jobId === jobId)) return null
      match = { jobId, flange }
    }
    // A save during the scan may have superseded the selection or added a second match.
    return match && isDeepStrictEqual(saved, await this.#records(sessionId)) ? match : null
  }

  async #verifyReviewVersion(record: LocalCadResult) {
    const { jobId, flange, featureHash, inputHash } = record
    if (!flange || record.stem || !featureHash || !inputHash) throw new Error('请重新核对原版。')
    const dwgPath = await validateLocalDwg(this.drawingsRoot, record.dwgPath)
    const snapshot = await readFeatureSheet({ dwgPath, jobId, flange, featureHash })
    if (!snapshot.readback || drawingInputHash(snapshot.drawing, { flange }) !== inputHash) throw new Error('重建图版已变化。')
    validatedInspectionDrawing(snapshot)
  }

  /** Only the latest delivery can be returned, even when its upload was confirmed on an ancestor. */
  async reviewParent(sessionId: string, origin: string): Promise<FlangeMatch | null> {
    const cached = this.current(sessionId)
    const saved = await this.#records(sessionId)
    const persisted = saved.at(-1)
    const latest = persisted ?? cached
    if (!latest) return null
    if (cached && persisted) {
      const current = recordSchema.parse({ ...cached, sessionId, version: 1 })
      if (JSON.stringify(current) !== JSON.stringify(persisted)) throw new Error('会话图版已变化。')
    }
    if (!latest.flange) {
      if (latest.reviewOrigin) throw new Error('请重新核对原版。')
      return null
    }
    const chain = reviewChain(saved, latest, origin)
    if (!chain) return null
    for (const record of chain.reverse()) await this.#verifyReviewVersion(record)
    if (!isDeepStrictEqual(saved, await this.#records(sessionId)) || cached !== this.current(sessionId)) {
      throw new Error('会话图版已变化。')
    }
    return { jobId: latest.jobId, flange: latest.flange }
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

  /** Bind a retry in place so exporting a historical revision never makes it the latest. */
  async bindPdf(sessionId: string, jobId: string, dwgPath: string, pdfPath: string, pdfHash: string): Promise<void> {
    const binding = pdfBinding.parse({ pdfPath, pdfHash })
    const update = (item: LocalCadResult) => ({ ...binding, summary: pdfStatus(item, true).summary || item.summary })
    const path = this.#path(sessionId)
    await withFileLock(path, async () => {
      const records = await this.#records(sessionId)
      const matches = records.filter(item => item.jobId === jobId)
      const [record] = matches
      if (matches.length !== 1 || !record || record.dwgPath !== dwgPath) throw new Error('图纸记录已变化，请重新核对。')
      Object.assign(record, update(record))
      await writeFileAtomic(path, JSON.stringify({ version: 2, records }), { mode: 0o600 })
      const latest = this.current(sessionId)
      if (latest?.jobId === jobId && latest.dwgPath === dwgPath) {
        this.#latest.set(sessionId, { ...latest, ...update(latest) })
      }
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
      const status = await this.#fileStatus(record)
      return {
        jobId: record.jobId, name: basename(record.dwgPath), ...status,
        ...auditAction(record),
        ...(record.flange && { flange: record.flange }),
        ...(record.focusGroupId && { focusGroupId: record.focusGroupId }),
        ...(record.stem && { stem: record.stem }),
        turn: turns.get(normalize(record.dwgPath)),
      }
    }))
  }

  async #fileStatus(record: LocalCadResult) {
    try {
      const dwg = await validateLocalDwg(this.drawingsRoot, record.dwgPath)
      const candidate = record.pdfPath ?? dwg.replace(/\.dwg$/iu, '.pdf')
      const pdf = await validateLocalPdf(dwg, candidate).catch(() => undefined)
      if (pdf) return pdfStatus(record, true)
      return pdfStatus({ ...record, pdfSource: await recoverSource(record, dwg) }, false)
    } catch {
      return { summary: record.summary, hasPdf: false }
    }
  }

  /** Recover one job or the latest result. A missing record has no result. */
  async read(sessionId: string, requested?: string): Promise<(LocalDrawingFiles & { jobId: string; summary: string }) | undefined> {
    try {
      let record = this.current(sessionId)
      if (requested !== undefined && record?.jobId !== requested) record = this.#recovered.get(sessionId)?.get(requested)
      if (!record) {
        const saved = await this.#records(sessionId)
        record = requested === undefined ? this.current(sessionId) ?? saved.at(-1) : saved.find(item => item.jobId === requested)
        if (!record) return undefined
      }
      const { jobId } = record
      const dwgPath = await validateLocalDwg(this.drawingsRoot, record.dwgPath)
      // Older vector jobs persisted only the DWG despite exporting a sibling PDF.
      const candidate = record.pdfPath ?? dwgPath.replace(/\.dwg$/iu, '.pdf')
      const pdfPath = await validateLocalPdf(dwgPath, candidate).catch(() => undefined)
      if (requested === undefined && this.current(sessionId) && this.current(sessionId) !== record) return await this.read(sessionId)
      const { summary } = pdfStatus(record, Boolean(pdfPath))
      const pdfSource = !pdfPath && await recoverSource(record, dwgPath).catch(() => undefined)
      return { jobId, summary, dwgPath, ...(pdfSource && { pdfSource }),
        ...(record.auditSummary && { auditSummary: record.auditSummary }),
        ...(record.reviewOrigin && { reviewOrigin: record.reviewOrigin }),
        ...(record.focusGroupId && { focusGroupId: record.focusGroupId }),
        ...(record.flange && { flange: record.flange }),
        ...(record.stem && { stem: record.stem }),
        ...(record.featureHash && { featureHash: record.featureHash }),
        ...(record.pdfHash && { pdfHash: record.pdfHash }),
        ...(record.inputHash && { inputHash: record.inputHash }), ...(pdfPath ? { pdfPath } : {}) }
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
