/** U08 使用图纸的模型空间坐标。编号、工序与气泡位置独立于测量结果。 */
import { z } from 'zod'
import { inspectionSheet } from './cad-inspection-contract.ts'

const coordinate = z.number().min(-1e8).max(1e8)
const name = z.string().trim().min(1)
const number = z.int().min(1).max(999999)
const identity = { key: name.max(1024), number, signature: name.max(128) }
export const balloonPoint = z.tuple([coordinate, coordinate])
export const balloonBox = z.strictObject({ left: coordinate, bottom: coordinate, right: coordinate, top: coordinate })
  .refine(box => box.left <= box.right && box.bottom <= box.top)
export const balloonMode = z.enum(['group', 'hole'])
export const balloonLine = z.strictObject({
  ...identity, center: balloonPoint.nullable(), locked: z.boolean(), retired: z.boolean(),
}).refine(row => !row.locked || row.center !== null)
export const balloonTarget = z.strictObject({ jobId: z.uuid(), operation: name.max(64), mode: balloonMode })
// 省略时检查全图。明确选取的特性必须保留其全部测点。
const scope = z.array(name.max(512)).min(1).max(2048).refine(ids => new Set(ids).size === ids.length)
export const balloonPlan = balloonTarget.extend({
  itemIds: scope.optional(),
  revision: z.int().nonnegative(), rows: z.array(balloonLine).max(2048).refine(rows =>
    new Set(rows.map(row => row.key)).size === rows.length && new Set(rows.map(row => row.number)).size === rows.length),
})
const item = inspectionSheet.shape.characteristics.element
export const balloonCandidate = z.strictObject({
  ...identity, item, positions: item.shape.positions, anchor: balloonPoint.nullable(),
  holeId: name.optional(),
  change: z.enum(['new', 'recheck', 'same', 'initial']),
})
export const balloonMark = balloonLine.safeExtend({ issue: name.nullable(), leader: balloonPoint.optional() })
export const balloonScene = z.strictObject({
  box: balloonBox.refine(box => box.left < box.right && box.bottom < box.top),
  radius: z.number().positive(),
  obstacles: z.array(balloonBox),
  outlines: z.array(balloonBox).optional(),
  flange: z.strictObject({ center: balloonPoint, radius: z.number().positive() }).optional(),
  positionDatumDimensions: z.array(name.max(128)).max(3).optional(),
  paths: z.array(z.strictObject({ d: z.string(), layer: z.string() })),
  texts: z.array(z.strictObject({
    at: balloonPoint, text: z.string(), height: z.number().positive(), angle: z.number(), bounds: balloonBox.optional(),
  })),
  anchors: z.record(z.string(), balloonPoint),
  lineAnchors: z.record(z.string(), balloonPoint).optional(),
})
export const balloonSource = z.strictObject({
  sheet: inspectionSheet, parentId: z.uuid().nullable(), scene: balloonScene,
  legacyThreadSignatures: z.record(name, name.max(128)).optional(),
})
export const balloonPlans = z.strictObject({
  current: balloonPlan, parent: balloonPlan.nullable(), parentUnavailable: z.literal(true).optional(),
})

const sessionId = name.max(256)
export const balloonRequest = z.discriminatedUnion('action', [
  z.strictObject({ sessionId, jobId: z.uuid(), action: z.literal('balloon-source') }),
  balloonTarget.extend({ sessionId, action: z.literal('balloon-read') }),
  balloonPlan.extend({
    sessionId, action: z.literal('balloon-save'), requestId: z.uuid(),
    // 首次排号的本地校验依据。保存后由 rows 中的原号决定次序。
    initialOrder: scope.optional(),
  }),
])

export type BalloonPoint = z.infer<typeof balloonPoint>
export type BalloonBox = z.infer<typeof balloonBox>
export type BalloonMode = z.infer<typeof balloonMode>
export type BalloonLine = z.infer<typeof balloonLine>
export type BalloonTarget = z.infer<typeof balloonTarget>
export type BalloonPlan = z.infer<typeof balloonPlan>
export type BalloonCandidate = z.infer<typeof balloonCandidate>
export type BalloonMark = z.infer<typeof balloonMark>
export type BalloonScene = z.infer<typeof balloonScene>
export type BalloonSource = z.infer<typeof balloonSource>
export type BalloonPlans = z.infer<typeof balloonPlans>
