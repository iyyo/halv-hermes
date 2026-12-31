import { cadRestoreReviewJournalSchema, parseCadRestoreRecognition, type CadRestoreRecognition,
  type CadRestoreRecognitionLimits, type CadRestoreReviewEvent } from './cad-restore-recognition.ts'
import { buildCadRestoreParts, type CadRestorePartReviewState } from './cad-restore-parts.ts'

type ReviewState = 'needs_review' | 'accepted' | 'ignored'
export interface CadRestoreReviewSnapshot {
  jobId: string
  sessionId: string
  revision: number
  lastSeq: number
  sourceEventSeq: number
  state: 'awaiting_review' | 'reviewed'
  recognition: CadRestoreRecognition
  notToScalePageIds: string[]
  dimensionReviews: Record<string, ReviewState>
  entityReviews: Record<string, ReviewState>
  partReviews: Record<string, CadRestorePartReviewState>
  calibrationMode: 'unknown' | 'model_calibrated' | 'sheet_scale_only' | 'estimated'
}

function syncPartReviews(state: CadRestoreReviewSnapshot, recognition: CadRestoreRecognition) {
  const previous = state.partReviews
  state.partReviews = Object.fromEntries(buildCadRestoreParts(recognition).map(part => [
    part.id, previous[part.id] ?? (part.needsConfirmation ? 'needs_review' : 'accepted'),
  ]))
}

/** Rebuild one owned recognition revision from its validated append-only review history. */
export function restoreReviewSnapshot(events: readonly CadRestoreReviewEvent[],
  limits: CadRestoreRecognitionLimits): CadRestoreReviewSnapshot {
  const first = events[0]
  if (!first || events.length > limits.maxEvents) throw new Error('识别稿事件数量无效。')
  if (first.seq !== 1 || first.data.type !== 'recognition_ready') throw new Error('识别稿缺少来源事件。')
  const recognition = parseCadRestoreRecognition(structuredClone(first.data.recognition), limits)
  const state: CadRestoreReviewSnapshot = { jobId: first.jobId, sessionId: first.sessionId, revision: 1, lastSeq: 1,
    sourceEventSeq: first.data.sourceEventSeq, state: 'awaiting_review', recognition, notToScalePageIds: [],
    dimensionReviews: Object.fromEntries(recognition.dimensions.map(item => [item.id, 'needs_review'])),
    entityReviews: Object.fromEntries(recognition.entities.map(item => [item.id, 'needs_review'])),
    partReviews: {}, calibrationMode: 'unknown' }
  syncPartReviews(state, recognition)
  let lastUserEvent = state.sourceEventSeq
  let lastTime = first.time
  const actions = new Set<string>()
  for (const event of events.slice(1)) {
    if (event.sessionId !== state.sessionId || event.jobId !== state.jobId || event.seq !== state.lastSeq + 1 ||
        event.time < lastTime || event.data.type === 'recognition_ready') throw new Error('识别稿事件顺序或归属无效。')
    const { data } = event
    const { confirmation } = data
    if (confirmation.sessionId !== state.sessionId || confirmation.confirmedAt > event.time) throw new Error('识别稿确认记录无效。')
    if (confirmation.kind === 'user-message') {
      if (confirmation.userEventSeq <= lastUserEvent) throw new Error('识别稿需要更新的用户确认。')
      lastUserEvent = confirmation.userEventSeq
    } else {
      if (actions.has(confirmation.actionId)) throw new Error('识别稿确认动作重复。')
      actions.add(confirmation.actionId)
    }
    if (data.type === 'review_updated') {
      if (data.revision !== state.revision + 1 || data.changes.length > limits.maxReviewChangesPerEvent) throw new Error('stale_revision')
      if (data.notToScalePageIds !== undefined) {
        const selected = new Set(data.notToScalePageIds)
        const pages = recognition.pages.filter(page => selected.has(page.id))
        if (pages.length !== data.notToScalePageIds.length) throw new Error('非比例图页码重复或不存在，请重新核对。')
        state.notToScalePageIds = pages.map(page => page.id)
      }
      for (const change of data.changes) {
        switch (change.type) {
          case 'set-units': recognition.units = change.units; break
          case 'set-entity-review':
            if (!Object.hasOwn(state.entityReviews, change.entityId)) throw new Error('识别稿图元不存在。')
            state.entityReviews[change.entityId] = change.state; break
          case 'confirm-dimension': {
            const dimension = recognition.dimensions.find(item => item.id === change.dimensionId)
            if (!dimension || change.unit === 'unknown') throw new Error('识别稿尺寸或单位无效。')
            dimension.value = change.value
            dimension.unit = change.unit
            state.dimensionReviews[dimension.id] = 'accepted'
            break
          }
          case 'ignore-dimension':
            if (!Object.hasOwn(state.dimensionReviews, change.dimensionId)) throw new Error('识别稿尺寸不存在。')
            state.dimensionReviews[change.dimensionId] = 'ignored'; break
          case 'add-user-baseline':
            if (recognition.entities.some(item => item.id === change.dimension.id) ||
                Object.hasOwn(state.dimensionReviews, change.dimension.id)) {
              throw new Error('基准尺寸编号重复。')
            }
            recognition.dimensions.push(change.dimension)
            state.dimensionReviews[change.dimension.id] = 'needs_review'
            break
          case 'set-part-review':
            syncPartReviews(state, recognition)
            if (!Object.hasOwn(state.partReviews, change.partId)) throw new Error('识别稿部件不存在。')
            state.partReviews[change.partId] = change.state
            break
          case 'set-feature-association': {
            const items = change.itemType === 'entity' ? recognition.entities : recognition.dimensions
            const item = items.find(value => value.id === change.itemId)
            if (!item) throw new Error('识别稿特征关联对象不存在。')
            if (change.association) item.featureAssociation = change.association
            else delete item.featureAssociation
            syncPartReviews(state, recognition)
            break
          }
        }
      }
      parseCadRestoreRecognition(recognition, limits)
      syncPartReviews(state, recognition)
      state.revision = data.revision
      state.state = 'reviewed'
      state.calibrationMode = 'unknown'
    } else {
      if (data.revision !== state.revision || state.state !== 'reviewed') throw new Error('stale_revision')
      state.calibrationMode = data.calibration.mode
    }
    state.lastSeq = event.seq
    lastTime = event.time
  }
  return state
}

/** Validate the persisted version and every review transition before exposing a snapshot. */
export function parseCadRestoreReviewJournal(contents: Uint8Array, limits: CadRestoreRecognitionLimits) {
  if (contents.byteLength > limits.maxJournalBytes) throw new Error('识别稿超出存储限制。')
  const { events } = cadRestoreReviewJournalSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(contents)))
  const snapshot = restoreReviewSnapshot(events, limits)
  return { events, snapshot }
}

/** Serialize after validating the same transitions used by the restart reader. */
export function serializeCadRestoreReviewJournal(events: readonly CadRestoreReviewEvent[], limits: CadRestoreRecognitionLimits): string {
  const contents = JSON.stringify({ version: 1, events })
  parseCadRestoreReviewJournal(Buffer.from(contents), limits)
  return contents
}
