/** Shared by the local CAD writer, section preview and inspection balloon geometry. */
import { z } from 'zod'
import { frameCells } from './cad-frame-cells.ts'
import { simpleHatchBoundary } from './cad-hatch-boundary.ts'
import { surfaceSpecification } from './cad-stem-features.ts'

export const coordinate = z.number().min(-1e6).max(1e6)
const point = z.tuple([coordinate, coordinate])
const radius = z.number().positive().max(1e6)
const requiredId = z.string().trim().min(1).max(128)
const base = {
  id: z.string().max(128).optional(), layer: z.string().regex(/^[\p{L}\p{N}_ -]{1,64}$/u).optional(), source: z.unknown().optional(),
}
const leader = {
  ...base, id: requiredId, layer: z.literal('DIMENSIONS').default('DIMENSIONS'), targetId: requiredId,
  edgeIndex: z.int().min(0).max(1999).optional(), point, base: point, height: radius,
}
export const drawingEntity = z.discriminatedUnion('type', [
  z.strictObject({ ...leader, type: z.literal('leader'), annotationId: requiredId }),
  z.strictObject({ ...leader, type: z.literal('datum_feature'), datum: z.string().regex(/^[A-Z]{1,2}$/) }),
  z.strictObject({ ...leader, type: z.literal('surface_finish'), ...surfaceSpecification.shape }),
  z.object({ ...base, type: z.literal('line'), start: point, end: point }),
  z.object({ ...base, type: z.literal('circle'), center: point, radius }),
  z.object({ ...base, type: z.literal('arc'), center: point, radius, start_angle: coordinate, end_angle: coordinate }),
  z.object({ ...base, type: z.literal('polyline'), points: z.array(point).min(2).max(2000), closed: z.boolean().default(false) }),
  z.strictObject({ ...base, type: z.literal('hatch'), points: z.array(point).min(3).max(128)
    .refine(simpleHatchBoundary, '剖面填充边界须为无自交、无重叠的单个闭合区域。') }),
  z.object({ ...base, type: z.literal('spline'), points: z.array(point).min(3).max(2000) }),
  z.object({ ...base, type: z.literal('text'), insert: point, text: z.string().min(1).max(2000), height: radius, rotation: coordinate.optional() }),
  z.object({ ...base, type: z.literal('linear_dimension'), start: point, end: point, base: point, angle: coordinate.default(0),
    expected: z.number().positive().optional() }),
  z.strictObject({ ...base, type: z.literal('diameter_dimension'), id: requiredId,
    layer: z.literal('DIMENSIONS').default('DIMENSIONS'), targetId: requiredId, center: point,
    start: point, end: point, base: point, angle: coordinate.default(0), expected: z.number().positive().optional() }),
  z.strictObject({ ...base, type: z.literal('angular_dimension'), center: point, start: point, end: point,
    base: point, height: radius, expected: z.number().gt(0).lt(180) }),
  z.strictObject({ ...base, type: z.literal('radius_dimension'), id: requiredId, layer: z.literal('DIMENSIONS').default('DIMENSIONS'),
    targetId: requiredId, center: point, point, base: point, height: radius, expected: radius, reference: z.boolean().default(false) }),
  z.object({ ...base, type: z.literal('feature_control_frame'), insert: point, height: radius, cells: frameCells(radius, false) }),
])
export type DrawingEntity = z.infer<typeof drawingEntity>
