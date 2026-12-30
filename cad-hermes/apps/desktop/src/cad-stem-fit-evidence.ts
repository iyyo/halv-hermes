import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { inspectionSheet } from './cad-inspection-contract.ts'

const raw = z.unknown().default(null)
const evidence = inspectionSheet.shape.characteristics.element.pick({
  id: true, dimensionId: true, featureId: true, statement: true, nominal: true, unit: true, lowerLimit: true, upperLimit: true,
}).extend({
  designation: z.string().nullable().default(null),
  source: raw, tolerance: raw, lowerDeviation: raw, upperDeviation: raw,
})
const snapshot = z.object({ characteristics: z.array(evidence) })

function diameters(input: unknown) {
  return snapshot.parse(input).characteristics.filter(row => /^segment-.+-diameter$/u.test(row.dimensionId))
    .sort((a, b) => a.dimensionId.localeCompare(b.dimensionId))
}

/** 在展示层裁剪公差规则前比对轴径项，兼容历史加工详图的不同注法。 */
export function checkShaftFits(actual: unknown, expected: unknown) {
  if (!isDeepStrictEqual(diameters(actual), diameters(expected))) {
    throw new Error('轴径配合、原注法或公差依据与当前轴段不匹配。')
  }
}
