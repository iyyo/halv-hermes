import { z } from 'zod'

const count = z.int().nonnegative()
const ratio = z.number().min(0).max(1)
export const auditPdfLocation = z.strictObject({
  page: z.int().positive().max(50),
  hash: z.string().regex(/^[a-f0-9]{64}$/u),
  bboxRatio: z.tuple([ratio, ratio, ratio, ratio]).refine(([x, y, width, height]) =>
    width > 0 && height > 0 && x + width <= 1 && y + height <= 1),
})
const auditIssue = z.object({
  category: z.enum(['dimension', 'error', 'warning', 'review']),
  title: z.string().min(1),
  detail: z.string(),
  location: z.string(),
  pdf: auditPdfLocation.optional(),
})

/** Display-only findings for a single verified drawing revision. */
export const drawingAudit = z.object({
  jobId: z.uuid(),
  name: z.string().min(1),
  version: z.string().min(1),
  completed: z.boolean(),
  localOnly: z.literal(true).optional(),
  missingReadback: z.literal(true).optional(),
  partial: z.boolean(),
  dimensions: count,
  anomalies: count,
  errors: count,
  warnings: count,
  candidates: count.nullable(),
  conflicts: count,
  review: count,
  duplicates: count,
  notes: z.array(z.string()),
  issues: z.array(auditIssue),
})

export type DrawingAudit = z.infer<typeof drawingAudit>
export type AuditIssue = z.infer<typeof auditIssue>
