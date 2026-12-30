/** Version-specific inspection data exposed to the renderer, without filesystem paths. */
import { z } from 'zod'

const label = z.string().trim().min(1)
const point = z.tuple([z.number(), z.number()])
const position = z.object({
  id: label,
  instanceId: label.nullable(),
  label,
  holeId: label.optional(),
  projections: z.array(z.object({
    viewId: label, name: label, kind: z.enum(['end', 'axis', 'offset', 'detail']),
    entityIds: z.array(label).min(1),
  })).optional(),
  sectionMissed: z.boolean().optional(),
  center: point.optional(),
  angleDegrees: z.number().optional(),
})

const item = z.object({
  id: label, featureId: label, name: label, statement: label, unit: label, nominal: z.number(),
  reference: z.boolean(), designation: label.nullable(),
  lowerLimit: z.number().nullable(), upperLimit: z.number().nullable(),
  source: z.object({ path: label, original: label.nullable(), status: label }),
  review: label, toleranceSource: label.nullable(), views: z.array(label).min(1),
  dimensionId: label,
  textOnly: z.literal(true).optional(),
  readback: z.object({ handle: label, value: z.number(), anchor: point }).nullable(),
  positions: z.array(position),
})

export const inspectionSheet = z.object({
  versionId: label,
  drawingId: label,
  part: z.enum(['stem', 'flange']),
  ruleVersion: label,
  characteristics: z.array(item).min(1),
})

export type InspectionSheet = z.infer<typeof inspectionSheet>
export type InspectionItem = z.infer<typeof item>
export type InspectionPosition = z.infer<typeof position>

/** 形位框标的是公差，不沿用线性尺寸的名义值和上下限。 */
export function controlLabel(part: string, dimensionId: string) {
  if (part !== 'flange') return
  if (dimensionId === 'flatness-dimension') return '平面度公差'
  if (dimensionId === 'position-dimension') return '位置度公差带直径'
}
