/** An explicit square-end requirement on a single work operation. */
import { z } from 'zod'

const code = z.string().trim().min(1).max(64).refine(value => !/\p{Cc}/u.test(value))

export const ruleScope = z.strictObject({
  series: code, operation: code, end: z.enum(['left', 'right']),
})
export const squareRule = ruleScope.extend({
  releaseId: z.uuid(),
  version: z.int().positive(),
  side: z.number().positive().max(10000).refine(mm => Math.round(mm * 1000) / 1000 === mm),
  location: z.string().trim().min(1).max(2000),
  validFrom: z.iso.date(),
  validUntil: z.iso.date().nullable(),
}).refine(value => !value.validUntil || value.validUntil >= value.validFrom)

export type RuleScope = z.infer<typeof ruleScope>
export type SquareRule = z.infer<typeof squareRule>
