import { z } from 'zod'

export const differences = z.array(z.strictObject({
  label: z.string().trim().min(1).max(80).regex(/^[\p{L}\p{N} _().（）·°ΦØ-]+$/u),
  expected: z.number(),
  actual: z.number(),
  unit: z.enum(['个', 'mm', '°', 'μm']),
})).min(1).max(20)

export type ReadbackDiff = z.infer<typeof differences>[number]
