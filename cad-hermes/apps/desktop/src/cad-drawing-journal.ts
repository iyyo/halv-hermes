/** Validate persisted drawing history before exposing any snapshot. */
import { createHash } from 'node:crypto'
import { extname, isAbsolute } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { applyDrawingEvent, type DrawingEvent, type DrawingSnapshot } from './cad-drawing-events.ts'
import { flangeBatches, type FlangeBatch, type FlangeRecipe } from './cad-flange.ts'

const windowsDeviceName = /^(?:con|prn|aux|nul|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/iu

/** @returns Whether a destination is an absolute DWG file path. */
export function isDrawingSavePath(path: string): boolean {
  if (!isAbsolute(path) || extname(path).toLowerCase() !== '.dwg' || /[\u0000-\u001f]/u.test(path)) return false
  if (process.platform !== 'win32') return true
  const windowsPath = path.replaceAll('/', '\\')
  const root = /^(?:[a-z]:\\|\\\\[^\\]+\\[^\\]+\\)/iu.exec(windowsPath)?.[0]
  if (!root || /^\\\\[?.]\\/u.test(windowsPath) || /[<>:"|?*]/u.test(windowsPath.replace(/^[a-z]:/iu, ''))) return false
  // UNC server and share names are part of the root, outside the file and directory path.
  return windowsPath.slice(root.length).split('\\').every(segment =>
    !windowsDeviceName.test(segment) && (segment === '.' || segment === '..' || !/[. ]$/u.test(segment)))
}

const id = z.string().min(1).regex(/^[^\u0000-\u001f]+$/u)
const ordinal = z.int().positive()
const hash = z.string().regex(/^[a-f0-9]{64}$/u)
const recipe = z.strictObject({
  units: z.literal('mm'), outerDiameter: z.number().positive(), boreDiameter: z.number().positive(),
  holeCount: ordinal, holeDiameter: z.number().positive(), pitchDiameter: z.number().positive(),
  startAngleDegrees: z.number(), direction: z.enum(['clockwise', 'counterclockwise']),
}).partial().transform(value => value as Partial<FlangeRecipe>) // JSON cannot contain undefined values.
const point = z.tuple([z.number(), z.number()])
const operation = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('circle'), id, center: point, radius: z.number().positive() }),
  z.strictObject({ type: z.literal('dimension'), id, start: point, end: point, offset: z.number(), axis: z.enum(['x', 'y']) }),
])
const save = z.strictObject({ attemptId: id, jobId: id, documentId: id, path: z.string().refine(isDrawingSavePath) })
const event = z.strictObject({ jobId: id, seq: ordinal, time: z.int().nonnegative(), data: z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('recipe'), revision: ordinal, recipe, sourceJobId: id.optional() }),
  z.strictObject({ type: z.literal('text_delta'), revision: ordinal, text: z.string() }),
  z.strictObject({ type: z.literal('planning'), stage: z.enum(['binding', 'accepted', 'planning', 'failed', 'ready', 'missing']),
    profileVersion: ordinal.optional(), error: z.string().optional(), message: z.string().optional() }),
  z.strictObject({ type: z.literal('confirmed'), revision: ordinal }),
  z.strictObject({ type: z.literal('draft_pending') }),
  z.strictObject({ type: z.literal('draft_checked'), documentId: z.string().regex(/^[\w-]{1,128}$/u).optional() }),
  z.strictObject({ type: z.literal('batch_dispatched'), documentId: id, sequence: ordinal, payloadHash: hash }),
  z.strictObject({ type: z.literal('batch_applied'), entityCount: ordinal,
    batch: z.strictObject({ id: z.enum(['outline', 'holes', 'dimensions']), operations: z.array(operation) }) }),
  z.strictObject({ type: z.literal('reconciliation_required'), reason: z.literal('save_timeout').optional() }),
  z.strictObject({ type: z.literal('save_started'), save }),
  z.strictObject({ type: z.enum(['dispatch_cleared', 'cancellation_requested', 'cancelled', 'save_failed', 'completed']) }),
]) })
const journal = z.strictObject({ version: z.literal(1), events: z.array(event) })

function validateTransition(before: DrawingSnapshot | undefined, data: DrawingEvent['data'], batch: FlangeBatch | undefined): void {
  switch (data.type) {
    case 'planning':
    case 'text_delta':
      if (before?.phase !== 'waiting_confirmation' || (data.type === 'text_delta' && data.revision !== before.revision)) throw new Error('invalid_planning_event')
      break
    case 'batch_dispatched':
      if (!batch || before?.phase !== 'drawing' || data.payloadHash !== createHash('sha256').update(JSON.stringify(batch.operations)).digest('hex')) {
        throw new Error('invalid_cad_dispatch')
      }
      break
    case 'batch_applied':
      // Version 1 predates dispatch records. Only an unbound legacy draft can lack one.
      if (!batch || (before?.documentId && !before.pending) || data.entityCount !== batch.operations.length ||
          !isDeepStrictEqual(data.batch, JSON.parse(JSON.stringify(batch)))) throw new Error('invalid_cad_checkpoint')
      break
    case 'cancellation_requested':
    case 'reconciliation_required':
      if ((!before?.pending && !before?.pendingSave && !before?.pendingDraft) || (data.type === 'reconciliation_required' && data.reason && !before.pendingSave) ||
          (data.type === 'cancellation_requested' && before.cancellationRequested)) throw new Error('invalid_recovery_event')
      break
    case 'cancelled':
      if (before?.pending || before?.pendingSave || before?.pendingDraft) throw new Error('invalid_cancellation_event')
      break
  }
}

/** Decode version 1 and verify every event against the preceding durable state. */
export function parseDrawingJournal(contents: Uint8Array, maxHoles: number): readonly DrawingEvent[] {
  try {
    const raw: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(contents))
    if (raw && typeof raw === 'object' && 'version' in raw && Number.isSafeInteger(raw.version) && raw.version !== 1) {
      throw new Error('unsupported_cad_journal')
    }
    const { events } = journal.parse(raw)
    const snapshots = new Map<string, DrawingSnapshot>()
    const plans = new Map<string, readonly FlangeBatch[]>()
    const attempts = new Set<string>()
    for (const entry of events) {
      const { jobId, seq, data } = entry
      const before = snapshots.get(jobId)
      if (seq !== (before?.lastSeq ?? 0) + 1) throw new Error('drawing_event_gap')
      if (data.type === 'recipe' && data.sourceJobId && (before || !snapshots.has(data.sourceJobId))) throw new Error('invalid_drawing_source')
      if (data.type === 'save_started') {
        if (attempts.has(data.save.attemptId)) throw new Error('duplicate_cad_save_attempt')
        attempts.add(data.save.attemptId)
      }
      validateTransition(before, data, plans.get(jobId)?.[before?.batches.length ?? 0])
      const snapshot = applyDrawingEvent(before, entry)
      if (data.type === 'confirmed') plans.set(jobId, flangeBatches(snapshot.recipe, maxHoles))
      snapshots.set(jobId, snapshot)
    }
    return events
  } catch (error) {
    if (error instanceof Error && error.message === 'unsupported_cad_journal') throw error
    throw new Error('invalid_cad_journal', { cause: error })
  }
}
