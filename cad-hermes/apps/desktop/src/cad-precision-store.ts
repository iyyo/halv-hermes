/** Only Main holds selected paths. All public operations are bound to the owner and conversation. */
import { mkdir } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { z } from 'zod'
import {
  inspectionPosition, precisionDecision, precisionItem, precisionReview, projectionCandidateId, projectionDecision,
  sectionBindingDecision, sectionRegionDecision, sourceCircle, sourcePathOf, viewDecision, viewportHandle,
  type FlangeChange,
} from './cad-precision-contract.ts'
import { precisionEvidence, precisionHash } from './cad-precision-evidence.ts'
import { precisionImage, viewImage } from './cad-precision-image.ts'
import { digest, originalPdf, read, retireRebuilds, reviewId, revokeConnectionDraft, write } from './cad-precision-record.ts'
import { rebuildFromReport, confirmedFlange, drawingRecipe } from './cad-precision-flange.ts'
import type { Draw } from './cad-local-redraw.ts'
import { projectionIds, sheetData } from './cad-precision-inspection.ts'
import { previewSheet, renderSheet, verifyInputs } from './cad-precision-output.ts'
import { PrecisionViewports } from './cad-precision-viewports.ts'
import { createConnectionRestore, precisionRestoreRequest } from './cad-precision-restore.ts'
import { listPrecisionReviews } from './cad-precision-list.ts'
import { savePrecisionReview } from './cad-precision-store-save.ts'

const sessionId = z.string().min(1).max(256)
const identity = { sessionId, jobId: precisionHash }
const request = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('precision-list'), sessionId }),
  precisionRestoreRequest,
  z.strictObject({ action: z.literal('precision-sheet-preview'), ...identity, revision: z.int().positive() }),
  z.strictObject({ action: z.literal('precision-viewport-save'), ...identity, revision: z.int().positive(),
    id: sourceCircle, viewport: viewportHandle.nullable() }),
  z.strictObject({ action: z.literal('precision-position-save'), ...identity, revision: z.int().positive(),
    id: precisionItem.shape.id, position: inspectionPosition.nullable() }),
  z.strictObject({ action: z.literal('precision-item-save'), ...identity, revision: z.int().positive(),
    id: z.string().min(1).max(2048), item: precisionItem.nullable(),
    additionalIds: z.array(sourceCircle).min(1).max(199).optional() }),
  z.strictObject({ action: z.literal('precision-sheet-export'), ...identity, revision: z.int().positive(),
    format: z.enum(['svg', 'xlsx']).default('svg') }),
  z.strictObject({ action: z.literal('precision-save'), ...identity, revision: z.int().positive(),
    decisions: z.array(precisionDecision).max(200) }),
  z.strictObject({ action: z.literal('precision-view-save'), ...identity, revision: z.int().positive(),
    id: viewDecision.shape.id, status: z.union([viewDecision.shape.status, z.literal('pending')]) }),
  z.strictObject({ action: z.literal('precision-section-binding-save'), ...identity, revision: z.int().positive(),
    handle: sectionBindingDecision.shape.handle, evidenceFingerprint: sectionBindingDecision.shape.evidenceFingerprint,
    status: z.enum(['accepted', 'rejected', 'pending']), candidateIndex: sectionBindingDecision.shape.candidateIndex }),
  z.strictObject({ action: z.literal('precision-section-region-save'), ...identity, revision: z.int().positive(),
    regionId: sectionRegionDecision.shape.regionId, evidenceFingerprint: sectionRegionDecision.shape.evidenceFingerprint,
    status: z.enum(['accepted', 'rejected', 'pending']), category: sectionRegionDecision.shape.category,
    candidateIndex: sectionRegionDecision.shape.candidateIndex }),
  z.strictObject({ action: z.literal('precision-projection-save'), ...identity, revision: z.int().positive(),
    id: projectionDecision.shape.id, evidenceFingerprint: projectionDecision.shape.evidenceFingerprint,
    status: z.enum(['accepted', 'rejected', 'pending']) }),
  z.strictObject({ action: z.literal('precision-image'), ...identity, pageId: z.string().regex(/^[1-9]\d{0,2}$/u) }),
  z.strictObject({ action: z.literal('precision-view-image'), ...identity, pageId: sourceCircle }),
])
export type PrecisionRequest = z.infer<typeof request>
type Publish = (session: string, jobId: string, opened: boolean) => void

/** Store the latest confirmed evidence for each exact input pair. */
export class PrecisionStore {
  private readonly viewportReader: PrecisionViewports

  constructor(private readonly directory: string, private readonly owner: () => string | undefined,
    private readonly publish: Publish, private readonly drawingScript?: string,
    private readonly chooseSheet?: (format: 'svg' | 'xlsx') => Promise<string | undefined>, activeSkills?: string) {
    this.viewportReader = new PrecisionViewports(activeSkills)
  }

  private scope(session: string) {
    return digest(JSON.stringify([this.owner() ?? null, sessionId.parse(session)]))
  }

  uploadOrigin(session: string, dwg: string, turn: number, pdf?: string) {
    return digest(JSON.stringify([this.scope(session), dwg, turn, ...(pdf ? [pdf] : [])]))
  }

  /** Capture a picker selection or a verified attachment from the active conversation. */
  async capture(session: string, owner: string | undefined, input: unknown, dwgPath: string, pdfPath?: string,
    signal?: AbortSignal, change?: FlangeChange, uploadTurn?: number, target?: string) {
    signal?.throwIfAborted()
    if (!session) return
    if (owner !== this.owner()) throw new Error('账号已变化，请重新读图。')
    const { rows, units, dwg, pdf, titles, pdfPageSizes, tableEvidence, connectionGeometry, matches, inspectionEvidence, incomplete, scale,
      tableAmbiguous, previousSectionRows, partEvidence, positionGroups, hasBalloonReadings,
      connectionDraft: eligible } = precisionEvidence(input)
    const balloonSource = (hasBalloonReadings || positionGroups?.length) && !scale
      ? { id: 'sha256:' + dwg, name: basename(dwgPath), groups: positionGroups ?? [] } : undefined
    const scope = this.scope(session)
    const evidence = precisionReview.shape.rows.parse(rows)
    const rebuild = change && !scale && !pdfPath && !pdf && !incomplete && !titles?.incomplete && !rows.length && !matches?.length
      ? rebuildFromReport(input, change, target) : undefined
    const connectionDraft = eligible && !rebuild ? true : undefined
    const jobId = reviewId(scope, dwg, pdf, evidence, rebuild, scale)
    const folder = join(this.directory, scope)
    await mkdir(folder, { recursive: true, mode: 0o700 })
    const path = join(folder, jobId + '.json')
    const save = () => withFileLock(path, async () => {
      const existing = await read(path, scope, jobId)
      signal?.throwIfAborted()
      if (existing?.review.inspectionItems?.length && (incomplete || titles?.incomplete || !titles?.dwg.length)) {
        throw new Error('本次读图依据不完整，已保留上次检验表，请重新读图。')
      }
      if (!rows.length && !matches?.length && !rebuild && !scale && !tableEvidence && !tableAmbiguous && !connectionGeometry &&
          !titles?.pdfPageText && !balloonSource) {
        // Keep the revision across disappearance and reappearance of a view-only job.
        if (existing && !existing.retired) {
          if (this.scope(session) !== scope) throw new Error('账号已变化，请重新读图。')
          const retired = { ...existing.review, revision: existing.review.revision + 1,
            viewDecisions: [], inspectionItems: [], inspectionPositions: undefined, inspectionViewports: undefined }
          await write(path, { ...existing, retired: true, review: retired })
          return null
        }
        return
      }
      const name = [basename(dwgPath), pdfPath && basename(pdfPath)].filter(Boolean).join(' · ')
      const titleEvidence = matches?.length ? titles : titles ?? existing?.review.titleEvidence
      const viewMatches = matches?.length ? matches : undefined
      const ids = projectionIds(viewMatches)
      const viewDecisions = existing?.review.viewDecisions?.filter(item => ids.has(item.id))
      const sectionBindings = new Map(
        connectionGeometry?.pdfSectionEvidence?.bindings.map(item => [item.handle, item.evidenceFingerprint]) ?? [],
      )
      const sectionBindingDecisions = existing?.review.sectionBindingDecisions?.filter(item =>
        sectionBindings.get(item.handle) === item.evidenceFingerprint)
      const sectionRegions = new Map(
        connectionGeometry?.pdfSectionEvidence?.regionBindings?.map(item => [item.regionId, item.evidenceFingerprint]) ?? [],
      )
      const sectionRegionDecisions = existing?.review.sectionRegionDecisions?.filter(item =>
        sectionRegions.get(item.regionId) === item.evidenceFingerprint)
      const projections = new Map(
        connectionGeometry?.projectionCandidates.map(item => [projectionCandidateId(item), item.evidenceFingerprint]) ?? [],
      )
      const projectionDecisions = existing?.review.projectionDecisions?.filter(item =>
        projections.get(item.id) === item.evidenceFingerprint)
      const changed = existing && (existing.retired || ((rebuild || connectionDraft) && existing.uploadTurn !== uploadTurn)
        || existing.review.connectionDraft !== connectionDraft
        || !isDeepStrictEqual(existing.review.titleEvidence, titleEvidence)
        || !isDeepStrictEqual(existing.review.tableEvidence, tableEvidence)
        || existing.review.tableAmbiguous !== tableAmbiguous
        || !isDeepStrictEqual(existing.review.connectionGeometry, connectionGeometry)
        || !isDeepStrictEqual(existing.pdfPageSizes, pdfPageSizes)
        || !isDeepStrictEqual(existing.review.inspectionEvidence, inspectionEvidence)
        || !isDeepStrictEqual(existing.review.viewMatches, viewMatches))
      // A new assembly list updates the preview without invalidating independently verified inspection data.
      const partsChanged = existing && existing.review.partEvidence?.evidenceFingerprint !== partEvidence?.evidenceFingerprint
      const balloonSourceChanged = existing && !isDeepStrictEqual(existing.review.balloonSource, balloonSource)
      const locationsChanged = existing && !isDeepStrictEqual(existing.review.rows, evidence)
      const revision = (existing?.review.revision ?? 1) + (changed || partsChanged || balloonSourceChanged || locationsChanged ? 1 : 0)
      const next = precisionReview.parse({ jobId, rows, units, name, revision, titleEvidence, tableEvidence, tableAmbiguous, partEvidence,
        connectionGeometry, connectionDraft, viewMatches, rebuild, balloonSource,
        flangeScale: scale,
        decisions: existing?.review.decisions ?? [], viewDecisions, sectionBindingDecisions, sectionRegionDecisions,
        projectionDecisions, inspectionEvidence,
        inspectionItems: changed ? undefined : existing?.review.inspectionItems,
        inspectionPositions: changed ? undefined : existing?.review.inspectionPositions,
        inspectionViewports: changed ? undefined : existing?.review.inspectionViewports,
        inspectionNumbers: existing?.review.inspectionNumbers })
      if (this.scope(session) !== scope) throw new Error('账号已变化，请重新读图。')
      const bindSource = rebuild || connectionDraft || balloonSource
      await write(path, { scope, dwg, dwgPath: viewMatches || bindSource ? dwgPath : undefined,
        pdf, pdfPath, pdfPageSizes, openedAt: Date.now(), review: next, uploadTurn: bindSource ? uploadTurn : undefined })
      return next
    })
    const captureCurrent = async () => {
      const current = await save()
      if (!previousSectionRows.length || rows.length || incomplete || titles?.incomplete) return current
      const previousId = reviewId(scope, dwg, pdf, precisionReview.shape.rows.parse(previousSectionRows))
      const previousPath = join(folder, previousId + '.json')
      return withFileLock(previousPath, async () => {
        const data = await read(previousPath, scope, previousId)
        if (!data || data.retired || data.review.decisions.length || data.review.viewMatches?.length ||
            data.review.inspectionItems?.length) return current
        signal?.throwIfAborted()
        if (this.scope(session) !== scope) throw new Error('账号已变化，请重新读图。')
        await write(previousPath, { ...data, retired: true, review: { ...data.review, revision: data.review.revision + 1 } })
        return current ?? null
      })
    }
    const review = await withFileLock(join(folder, dwg + '.upload'), async () => {
      const check = () => {
        signal?.throwIfAborted()
        if (this.scope(session) !== scope) throw new Error('账号已变化，请重新读图。')
      }
      const retired = (change || uploadTurn !== undefined) && await retireRebuilds(folder, scope, dwg, jobId, check)
      await revokeConnectionDraft(folder, scope, dwg, pdf, jobId, check)
      const current = await captureCurrent()
      return retired && !current ? null : current
    })
    if (this.scope(session) !== scope) throw new Error('账号已变化，请重新读图。')
    signal?.throwIfAborted()
    if (review !== undefined) this.publish(session, jobId, review !== null)
    return review ?? undefined
  }

  async drawFlange(input: unknown, channel: { draw: Draw }) {
    const action = confirmedFlange.parse(input)
    const scope = this.scope(action.sessionId)
    const path = join(this.directory, scope, action.jobId + '.json')
    return withFileLock(path, async () => {
      const data = await read(path, scope, action.jobId)
      if (!data || data.retired || data.review.revision !== action.revision) {
        throw new Error('法兰依据已变化，请重新读图。')
      }
      const flange = drawingRecipe(data.review, action)
      const focusGroupId = 'selections' in action && action.targetIndex !== undefined && action.targetIndex > 0
        ? flange.additionalGroups?.[action.targetIndex - 1]?.id : undefined
      await verifyInputs(data)
      if (this.scope(action.sessionId) !== scope) throw new Error('账号已变化，请重新打开会话。')
      const reviewOrigin = data.uploadTurn === undefined ? undefined
        : this.uploadOrigin(action.sessionId, data.dwg, data.uploadTurn, data.pdf)
      await channel.draw(JSON.stringify({ flange }), action.sessionId, action.requestId, undefined,
        { retryFromReview: true, ...(reviewOrigin && { reviewOrigin }), ...(focusGroupId && { focusGroupId }) })
      return { jobId: action.requestId }
    })
  }

  /** Resolve only the original selected in this account and conversation. */
  async balloonOriginal(session: string, jobId: string, id: string, name: string) {
    const scope = this.scope(session)
    const path = join(this.directory, scope, precisionHash.parse(jobId) + '.json')
    const data = await read(path, scope, jobId)
    if (!data?.dwgPath || data.retired || this.scope(session) !== scope ||
        data.review.balloonSource?.id !== id || id !== 'sha256:' + data.dwg ||
        data.review.balloonSource.name !== name || basename(data.dwgPath) !== name) {
      throw new Error('图纸审阅依据已变化，请重新读图。')
    }
    return { path: data.dwgPath, turn: data.uploadTurn }
  }

  async createConnectionRestore(input: unknown) {
    return createConnectionRestore(this.directory, this.scope.bind(this), input)
  }

  /** Validate the request and recheck account ownership after asynchronous reads. */
  async handle(input: unknown) {
    const action = request.parse(input)
    const scope = this.scope(action.sessionId)
    const result = await this.execute(action, scope)
    if (this.scope(action.sessionId) !== scope) throw new Error('账号已变化，请重新打开会话。')
    return result
  }

  private async execute(action: z.infer<typeof request>, scope: string) {
    const folder = join(this.directory, scope)
    if (action.action === 'precision-list') return listPrecisionReviews(this.directory, scope)
    if (action.action === 'precision-restore-draft') throw new Error('连接端识别稿需要通过桌面入口创建。')
    const path = join(folder, action.jobId + '.json')
    const load = async () => {
      const data = await read(path, scope, action.jobId)
      if (!data || data.retired) throw new Error('当前会话没有这份读图记录。')
      if (data.review.flangeScale && action.action !== 'precision-image') throw new Error('比例依据仅供原图审阅，请核对原始尺寸。')
      if (action.action !== 'precision-image' && action.action !== 'precision-section-binding-save' &&
          action.action !== 'precision-section-region-save' && action.action !== 'precision-projection-save' &&
          (data.review.titleEvidence?.pdfPageText || data.review.balloonSource) &&
          !data.review.rows.length && !data.review.viewMatches?.length) throw new Error('图签对照仅供原图审阅。')
      return data
    }
    if (action.action === 'precision-view-image') {
      const data = await load()
      const match = data.review.viewMatches?.find(item => [...item.insertPath, item.circleHandle].join('/') === action.pageId)
      if (!match || !data.dwgPath || !this.drawingScript) throw new Error('当前图纸没有该对照图，请重新读图。')
      return viewImage(this.drawingScript, data.dwgPath, data.dwg, match)
    }
    if (action.action === 'precision-image') {
      const data = await load()
      const page = Number(action.pageId)
      const pages = data.review.titleEvidence?.pdfPageText ?? data.review.flangeScale?.pdfPageText
      if (page > (pages?.length ?? 0) && !data.review.rows.some(row => row.options.some(option => option.page === page)) &&
          !data.review.viewMatches?.some(match => match.pdfLocation?.page === page)) {
        throw new Error('当前图纸没有此来源页。')
      }
      return precisionImage(await originalPdf(data), page)
    }
    if (action.action === 'precision-sheet-preview' || action.action === 'precision-sheet-export') {
      const snapshot = { ...await load(), viewportReader: this.viewportReader }
      if (snapshot.review.revision !== action.revision) throw new Error('请重新载入审阅记录。')
      const verifyCurrent = async () => {
        const current = await load()
        if (!isDeepStrictEqual(current.review, snapshot.review)) throw new Error('审阅记录已变化，请重新导出。')
        await verifyInputs(current)
        if (this.scope(action.sessionId) !== scope) throw new Error('账号已变化，请重新打开会话。')
      }
      if (action.action === 'precision-sheet-preview') {
        const preview = await previewSheet(snapshot, this.drawingScript)
        await withFileLock(path, verifyCurrent)
        return preview
      }
      if (!this.chooseSheet) throw new Error('请重新载入审阅记录。')
      sheetData(snapshot.review)
      const target = await this.chooseSheet(action.format)
      if (!target) return { saved: false }
      if (extname(target).toLowerCase() !== '.' + action.format) throw new Error('请选择 .' + action.format + ' 文件。')
      const output = await renderSheet(snapshot, this.drawingScript, action.format)
      return withFileLock(path, async () => {
        await verifyCurrent()
        await writeFileAtomic(target, output, { mode: 0o600 })
        return { saved: true }
      })
    }
    if (action.action === 'precision-viewport-save' && action.viewport !== null) {
      const snapshot = { ...await load(), viewportReader: this.viewportReader }
      if (snapshot.review.revision !== action.revision) throw new Error('尺寸依据已有更新，请重新载入。')
      if (!snapshot.review.inspectionItems?.some(item => item.id === action.id)) throw new Error('找不到该检验特性。')
      const preview = await previewSheet(snapshot, this.drawingScript)
      if (preview.viewportWarning) throw new Error(preview.viewportWarning)
      const choice = preview.viewportChoices?.find(item => item.path === sourcePathOf(action.id))
      if (!choice?.options.some(option => option.handle === action.viewport)) throw new Error('所选视口已失效，请重新选择。')
    }
    const saved = await savePrecisionReview({ action, path, scope, load, currentScope: session => this.scope(session) })
    if (this.scope(action.sessionId) !== scope) throw new Error('账号已变化，请重新打开会话。')
    this.publish(action.sessionId, action.jobId, false)
    return saved
  }
}
