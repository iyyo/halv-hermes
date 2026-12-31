import { randomUUID } from 'node:crypto'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { z } from 'zod'
import { parseLocalDrawing } from './cad-local-drawing.ts'
import { restoreManifest } from './cad-restore-manifest.ts'
import { CadRestoreGeneration } from './cad-restore-generation.ts'
import { appendCadRestoreReviewEvent, cadRestoreJournalPath, listCadRestoreDrafts, readCadRestoreDraft } from './cad-restore-recognition-journal.ts'
import { cadRestoreFeatureAssociationSchema, type CadRestoreRecognitionLimits, type CadRestoreReviewChange } from './cad-restore-recognition.ts'
import { cadRestorePartReviewState } from './cad-restore-parts.ts'
import type { CadRestoreReviewSnapshot } from './cad-restore-review-state.ts'

const identity = { sessionId: z.string().min(1).max(128), jobId: z.uuid() }
const units = z.enum(['mm', 'cm', 'in', 'unknown'])
const featureAssociationRequest = z.strictObject({ itemType: z.enum(['entity', 'dimension']), itemId: z.string().min(1),
  association: cadRestoreFeatureAssociationSchema.nullable() })
const reviewRequest = z.strictObject({ action: z.literal('restore-review'), ...identity, revision: z.int().positive(), units,
  notToScalePageIds: z.array(z.string().min(1).max(128)).optional(),
  dimensions: z.array(z.strictObject({ id: z.string(), value: z.number().positive(), unit: units, accepted: z.boolean() })).max(2000),
  entityReviews: z.record(z.string(), z.enum(['accepted', 'ignored'])).optional(),
  partReviews: z.record(z.string(), cadRestorePartReviewState).optional(),
  featureAssociations: z.array(featureAssociationRequest).max(2000).optional() })
const generateRequest = z.strictObject({ action: z.literal('restore-generate'), ...identity, revision: z.int().positive(),
  mode: z.enum(['model_calibrated', 'estimated']), baselineDimensionId: z.string().optional() })

/** Trusted desktop actions own reviewed revisions and asynchronously dispatched CAD writes. */
export class CadRestoreController {
  constructor(private readonly directory: string, private readonly limits: CadRestoreRecognitionLimits,
    private readonly generation: CadRestoreGeneration, private readonly publish: (sessionId: string, jobId: string) => void) {}

  /** Dispatch only the restore-specific actions accepted from the owned desktop renderer. */
  async handle(input: unknown): Promise<unknown> {
    const request = z.object({ action: z.string(), sessionId: identity.sessionId }).parse(input)
    switch (request.action) {
      case 'restore-drafts': {
        const snapshots = await listCadRestoreDrafts(this.directory, request.sessionId, this.limits)
        return Promise.all(snapshots.map(async (snapshot) => {
          const view = await this.#view(snapshot)
          return { jobId: view.jobId, revision: view.revision, state: view.state,
            name: view.recognition.sourceFiles.map(item => item.name).join('、'),
            entityCount: view.recognition.entities.length, dimensionCount: view.recognition.dimensions.length }
        }))
      }
      case 'restore-draft': {
        const { sessionId, jobId } = z.object(identity).parse(input)
        return this.#view(await this.#snapshot(sessionId, jobId))
      }
      case 'restore-review': return this.#review(reviewRequest.parse(input))
      case 'restore-generate': return this.#generate(generateRequest.parse(input))
      default: throw new Error('图纸还原操作无效。')
    }
  }

  async #snapshot(sessionId: string, jobId: string) {
    const result = await readCadRestoreDraft(this.directory, sessionId, jobId, this.limits)
    if (!result) throw new Error('当前会话中没有这份识别稿。')
    return result.snapshot
  }

  async #view(snapshot: CadRestoreReviewSnapshot) {
    const stored = await this.generation.read(snapshot.sessionId, snapshot.jobId)
    const receipt = stored?.revision === snapshot.revision ? stored : undefined
    return { ...snapshot, state: receipt?.state ?? snapshot.state, error: receipt?.error,
      calibrationMode: receipt?.calibration?.mode ?? snapshot.calibrationMode }
  }

  async #review(request: z.infer<typeof reviewRequest>) {
    const { sessionId, jobId, revision } = request
    await this.#snapshot(sessionId, jobId)
    const changes: CadRestoreReviewChange[] = [{ type: 'set-units', units: request.units }]
    if (new Set(request.dimensions.map(item => item.id)).size !== request.dimensions.length) throw new Error('尺寸编号重复。')
    for (const item of request.dimensions) {
      changes.push(item.accepted
        ? { type: 'confirm-dimension', dimensionId: item.id, value: item.value, unit: item.unit }
        : { type: 'ignore-dimension', dimensionId: item.id })
    }
    for (const [entityId, state] of Object.entries(request.entityReviews ?? {})) changes.push({ type: 'set-entity-review', entityId, state })
    for (const [partId, state] of Object.entries(request.partReviews ?? {})) changes.push({ type: 'set-part-review', partId, state })
    const associationKeys = new Set<string>()
    for (const item of request.featureAssociations ?? []) {
      const key = `${item.itemType}:${item.itemId}`
      if (associationKeys.has(key)) throw new Error('特征关联对象重复。')
      associationKeys.add(key)
      changes.push({ type: 'set-feature-association', itemType: item.itemType, itemId: item.itemId, association: item.association })
    }
    const confirmation = { kind: 'desktop-review' as const, sessionId, actionId: randomUUID(), confirmedAt: Date.now() }
    const result = await appendCadRestoreReviewEvent(this.directory, sessionId, jobId, revision,
      { type: 'review_updated', revision: revision + 1, changes, confirmation,
        notToScalePageIds: request.notToScalePageIds }, this.limits, async () => {
        const receipt = await this.generation.read(sessionId, jobId)
        if (receipt && receipt.state !== 'failed') throw new Error('图纸正在生成或已有产物，请创建新识别稿后修订。')
      })
    this.publish(sessionId, jobId)
    return this.#view(result)
  }

  async #generate(request: z.infer<typeof generateRequest>) {
    const { sessionId, jobId, revision } = request
    await this.#snapshot(sessionId, jobId)
    const path = cadRestoreJournalPath(this.directory, sessionId, jobId)
    return withFileLock(path, async () => {
      const snapshot = await this.#snapshot(sessionId, jobId)
      if (snapshot.revision !== revision) throw new Error('stale_revision')
      if (snapshot.state !== 'reviewed') throw new Error('请先保存并确认识别结果。')
      const drawing = restoreManifest(snapshot, request.mode, request.baselineDimensionId, jobId)
      const manifest = JSON.stringify(parseLocalDrawing(JSON.stringify(drawing.manifest)))
      const featureSheet = JSON.stringify({ versionId: jobId,
        restore: { sessionId, jobId, revision, mode: request.mode }, drawing: drawing.manifest }, null, 2)
      const result = await this.generation.start(sessionId, jobId, revision, manifest, drawing.summary,
        { mode: request.mode, transforms: drawing.transforms, residuals: drawing.residuals,
          ...(request.mode === 'model_calibrated' ? { baselineDimensionId: request.baselineDimensionId } : {}) }, featureSheet)
      this.publish(sessionId, jobId)
      return result
    })
  }
}
