import { z } from 'zod'

const count = z.int().nonnegative()
const auditIssue = z.object({
  category: z.enum(['dimension', 'error', 'warning', 'review']),
  title: z.string().min(1),
  detail: z.string(),
  location: z.string(),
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
