/** Explicitly saved flange feedback. The workspace owns edits and in-flight submissions. */
import { z } from 'zod'
import { feedbackAttachment, feedbackHole, feedbackRegion } from '../cad-feedback-contract.ts'

const id = z.string().max(256).refine(value => value.trim().length > 0)
const scopeSchema = z.object({
  ownerId: id,
  sessionId: id,
  jobId: z.uuid(),
  featureId: z.string().max(128).refine(value => feedbackHole(value) !== undefined),
})

const fields = z.strictObject({
  requestId: z.uuid(),
  category: z.enum(['孔位', '尺寸', '公差', '结构', '标注', '其他']),
  description: z.string().max(2000),
  expected: z.string().max(500),
  region: feedbackRegion.optional(),
  attachment: feedbackAttachment.optional(),
  issue: z.boolean(),
})
const liveDraft = fields.extend({
  sending: z.boolean().optional(),
  error: z.string().optional(),
  ticket: z.uuid().optional(),
})
const recordSchema = z.strictObject({
  version: z.literal(1),
  scope: z.strictObject(scopeSchema.shape),
  mode: z.enum(['manual', 'pending']),
  draft: fields,
}).refine(({ mode, draft }) => {
  if (draft.description.trim()) return true
  return mode === 'manual' && Boolean(draft.expected.trim() || draft.region || draft.attachment)
})

/** Main supplies an opaque account/tenant namespace. Until it is available persistence is disabled. */
export type FlangeDraftScope = Omit<z.infer<typeof scopeSchema>, 'ownerId'> & { ownerId: string | undefined }

/** Compatible with the region form's string-valued category selector. */
export type FlangeDraft = Omit<z.infer<typeof fields>, 'category'> & {
  category: string
  sending?: boolean
  ticket?: string
  error?: string | undefined
}

function storageKey(scope: z.infer<typeof scopeSchema>) {
  return 'halv.cad.flange-draft.v1.' + JSON.stringify([scope.ownerId, scope.sessionId, scope.jobId, scope.featureId])
}

function storedRecord(raw: string, key: string) {
  const data: unknown = JSON.parse(raw)
  const result = recordSchema.safeParse(data)
  if (result.success && storageKey(result.data.scope) === key) return result.data
  return undefined
}

/**
 * Restore a manual save or an unsent retry without replaying a request or its server error.
 * @param scope The current account, session, drawing version and physical hole.
 * @param onFailure Report inaccessible or invalid storage separately from an empty slot.
 * @returns A validated form value, or undefined for absent, invalid or inaccessible storage.
 */
export function readFlangeDraft(scope: FlangeDraftScope, onFailure?: () => void): FlangeDraft | undefined {
  const parsed = scopeSchema.safeParse(scope)
  if (!parsed.success) return undefined
  const key = storageKey(parsed.data)
  try {
    const raw = window.localStorage.getItem(key)
    if (raw === null) return undefined
    const record = storedRecord(raw, key)
    if (!record) {
      onFailure?.()
      return undefined
    }
    if (record.mode !== 'pending') return record.draft
    const lang = document.documentElement.lang
    const error = !lang || lang.startsWith('zh') ? '上次提交未收到工单号，请重试。' : 'No ticket was received. Try again.'
    return { ...record.draft, error }
  } catch (_invalidOrUnavailable) {
    onFailure?.()
    return undefined
  }
}

/**
 * Remove a discarded draft or the one acknowledged by a matching receipt.
 * @param scope The original submission target, even after a version switch.
 * @param requestId Original submission id for receipts. Omit only for explicit user discard.
 * @returns False for a different request, invalid scope or storage failure.
 */
export function clearFlangeDraft(scope: FlangeDraftScope, requestId?: string): boolean {
  const parsed = scopeSchema.safeParse(scope)
  if (!parsed.success) return false
  const key = storageKey(parsed.data)
  try {
    const storage = window.localStorage
    if (requestId !== undefined) {
      const raw = storage.getItem(key)
      if (raw === null) return true
      if (storedRecord(raw, key)?.draft.requestId !== requestId) return false
    }
    storage.removeItem(key)
    return true
  } catch (_invalidOrUnavailable) {
    return false
  }
}

/**
 * Persist only intentional saves and failed submissions. A ticket removes its matching draft.
 * @param scope Account and target captured with the form.
 * @param draft Current form state, including the request id to reuse on retry.
 * @param mode Manual save or failed submission awaiting user retry.
 * @returns Whether the write or matching receipt cleanup succeeded. Keep the form in memory on failure.
 */
export function saveFlangeDraft(scope: FlangeDraftScope, draft: FlangeDraft, mode: 'manual' | 'pending'): boolean {
  const target = scopeSchema.safeParse(scope)
  const input = liveDraft.safeParse(draft)
  if (!target.success || !input.success) return false
  const { sending, ticket, error, ...values } = input.data
  if (ticket) return clearFlangeDraft(scope, values.requestId)
  if (sending) return false
  const record = recordSchema.safeParse({
    version: 1, scope: target.data, mode: error ? 'pending' : mode, draft: values,
  })
  if (!record.success) return false
  try {
    window.localStorage.setItem(storageKey(target.data), JSON.stringify(record.data))
    return true
  } catch (_unavailable) {
    return false
  }
}
