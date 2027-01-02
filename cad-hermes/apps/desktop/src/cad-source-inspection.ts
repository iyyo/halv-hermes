import { z } from 'zod'

/** Keep the engineer's signed decimal text, including significant trailing zeros. */
const decimal = /^[+-]?\d{1,12}(?:\.\d{1,12})?$/u
const limit = z.string().trim().regex(decimal, '请输入十进制数，整数和小数各最多 12 位。')
const label = z.string().trim().min(1, '请填写名称。').regex(/^[^\p{Cc}]+$/u, '名称含无效字符。')
const name = label.max(64)
export const sourcePointLimit = 2000
const ratio = z.number().min(0).max(1)
export const sourcePoint = z.strictObject({ x: ratio, y: ratio })

export function distinctPoints(points: z.infer<typeof sourcePoint>[]) {
  return new Set(points.map(({ x, y }) => `${x},${y}`)).size === points.length
}

export const positionGroups = z.array(sourcePoint.extend({
  text: label.max(160).startsWith('位置度 '), group: z.string().regex(/^G[1-9]\d{0,2}$/u),
  holes: z.array(sourcePoint).min(2).max(64).refine(distinctPoints),
})).max(32)

/** Integer representation of a validated decimal at the chosen number of places. */
export function scaledReading(value: string, places: number) {
  const [whole = '', fraction = ''] = value.split('.')
  return BigInt(whole + fraction.padEnd(places, '0'))
}

export const sourceInspection = z.strictObject({
  name, point: name, count: z.int().min(1).max(200),
  unit: z.enum(['mm', '°', 'μm']),
  locations: z.array(sourcePoint).min(1).max(200).refine(distinctPoints, '测点位置重复。').optional(),
  instrument: name.optional(),
  lowerLimit: limit.optional(), upperLimit: limit.optional(),
  toleranceSource: label.max(160).optional(),
}).superRefine(({ lowerLimit, upperLimit, toleranceSource, locations, count }, context) => {
  if (locations && locations.length !== count) {
    context.addIssue({ code: 'custom', path: ['count'], message: '请先清除原图位置，再修改测点数。' })
  }
  if (lowerLimit && upperLimit && decimal.test(lowerLimit) && decimal.test(upperLimit) &&
      scaledReading(lowerLimit, 12) > scaledReading(upperLimit, 12)) {
    context.addIssue({ code: 'custom', path: ['upperLimit'], message: '上限尺寸须大于或等于下限尺寸。' })
  }
  if (Boolean(lowerLimit || upperLimit) !== Boolean(toleranceSource)) {
    const message = toleranceSource ? '请填写对应的下限或上限尺寸。' : '请注明公差依据。'
    context.addIssue({ code: 'custom', path: ['toleranceSource'], message })
  }
})

export type SourceInspection = z.infer<typeof sourceInspection>

export function sourcePointCount(marks: { inspection?: SourceInspection | undefined }[]) {
  return marks.reduce((total, mark) => total + (mark.inspection?.count ?? 0), 0)
}
