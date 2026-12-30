/** Explicit machining inputs shared by desktop drawing and revision controls. */
import { z } from 'zod'

function microns(mm: number) {
  return Math.round(mm * 1000)
}

const precise = (value: number) => microns(value) / 1000 === value
export const stemSize = z.number().positive().max(1e6).refine(precise, '尺寸精度须为整微米。')
const original = z.string().trim().min(1).max(500).optional()
const centerHole = z.strictObject({
  form: z.literal('B'),
  diameter: stemSize,
  seatDiameter: stemSize,
  outerDiameter: stemSize,
  depth: stemSize,
  tipDepth: stemSize,
  original,
})
export type StemCenterHole = z.infer<typeof centerHole>

/** Depth starts at the end face and includes the 120° protective and 60° working cones. */
function centerHoleIssue(hole: StemCenterHole, shaftDiameter: number, length: number) {
  const { diameter, seatDiameter, outerDiameter, depth, tipDepth } = hole
  if (outerDiameter >= shaftDiameter) return '中心孔保护锥大径须小于所在段轴径。'
  if (!(diameter < seatDiameter && seatDiameter < outerDiameter)) {
    return '中心孔工作锥大径须大于小径且小于保护锥大径。'
  }
  const guard = (outerDiameter - seatDiameter) / (2 * Math.sqrt(3))
  const seat = (seatDiameter - diameter) * Math.sqrt(3) / 2
  if (depth <= guard + seat) return '端面至圆柱末端深度须大于两段锥面的轴向总长，请保留圆柱段。'
  if (microns(depth) + microns(tipDepth) >= microns(length)) {
    return '中心孔端面至圆柱末端深度与钻尖深度之和须小于所在段长。'
  }
}
const threadSize = {
  diameter: stemSize, pitch: stemSize, hand: z.enum(['right', 'left']), length: stemSize, original,
}
const thread = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('internal'), ...threadSize,
    grade: z.string().trim().regex(/^(?:[1-9][A-Z]){1,2}$/u, '请核对内螺纹精度代号及大写字母。'),
    drillDiameter: stemSize, drillDepth: stemSize,
    tipDepth: z.number().nonnegative().max(1e6).refine(precise, '钻尖深度须为整微米。'),
  }),
  z.strictObject({
    kind: z.literal('external'), ...threadSize,
    grade: z.string().trim().regex(/^(?:[1-9][a-z]){1,2}$/u, '请核对外螺纹精度代号及小写字母。'),
    rootDiameter: stemSize,
  }),
])
const slot = z.strictObject({
  width: stemSize, totalLength: stemSize, depth: stemSize, offset: stemSize, face: z.literal('front'), original,
})
const square = z.strictObject({
  side: stemSize, length: stemSize, angleDegrees: z.number().min(0).lt(90), original,
})
const chamfer = z.strictObject({
  size: stemSize, angleDegrees: z.literal(45), original,
})
export const surfaceSpecification = z.strictObject({
  parameter: z.enum(['Ra', 'Rz']),
  value: z.number().positive().max(1e6).refine(n => Number(n.toFixed(6)) === n, '粗糙度值最多保留六位小数。'),
  unit: z.literal('μm'),
  removal: z.enum(['unspecified', 'required', 'prohibited']).default('unspecified'),
})
const roughness = surfaceSpecification.extend({ original })

export type StemRoughness = z.infer<typeof roughness>
export type StemThread = z.infer<typeof thread>
export type StemSlot = z.infer<typeof slot>
export type StemSquare = z.infer<typeof square>
export const stemFeatureFields = {
  centerHole: centerHole.optional(),
  chamfer: chamfer.optional(),
  thread: thread.optional(), slot: slot.optional(), square: square.optional(), roughness: roughness.optional(),
}
export const stemFeatureChanges = {
  centerHole: centerHole.nullish(),
  chamfer: chamfer.nullish(),
  thread: thread.nullish(), slot: slot.nullish(), square: square.nullish(), roughness: roughness.nullish(),
}

type Segment = { diameter: number; length: number } & z.infer<z.ZodObject<typeof stemFeatureFields>>

/** Validate the cut against the selected shaft segment, including dimensions inherited on revision. */
export function stemFeatureIssue(segment: Segment, terminal: boolean) {
  const { thread, square, slot, centerHole, chamfer, diameter, length } = segment
  if ([thread, square, slot, centerHole, chamfer].filter(Boolean).length > 1) return '同段复合加工需要单独确认，请核对轴段与加工位置。'
  if (chamfer) {
    if (!terminal) return '外圆倒角须位于首段或末段。'
    if (chamfer.size >= length) return '倒角尺寸须小于所在段长。'
    if (chamfer.size >= diameter / 2) return '倒角尺寸须小于轴段半径。'
  }
  if (centerHole) {
    if (!terminal) return '中心孔须位于首段或末段。'
    return centerHoleIssue(centerHole, diameter, length)
  }
  if (!terminal && (thread || square)) return '方头和端部螺纹须位于首段或末段。'
  if (thread) {
    if (thread.pitch >= thread.diameter) return '请核对螺距与螺纹公称直径。'
    if (thread.kind === 'internal') {
      if (thread.diameter >= diameter) return '内螺纹公称直径须小于轴径。'
      if (thread.drillDiameter >= thread.diameter) return '底孔直径须小于螺纹公称直径。'
      if (thread.length >= thread.drillDepth) return '螺纹有效深度须小于底孔圆柱深度。'
      if (microns(thread.drillDepth) + microns(thread.tipDepth) >= microns(length)) {
        return '底孔圆柱深度与钻尖深度之和须小于所在段长。'
      }
    } else {
      if (thread.diameter !== diameter) return '外螺纹公称直径须与所在段轴径一致。'
      if (thread.rootDiameter >= diameter) return '外螺纹小径须小于公称直径。'
      if (thread.length >= length) return '外螺纹有效长度须小于所在段长。'
    }
  }
  if (square) {
    if (square.side * Math.SQRT2 >= diameter) return '方头对角线须小于轴径，请减小对边尺寸。'
    if (square.length >= length) return '方头长度须小于所在段长。'
  }
  if (slot) {
    if (slot.totalLength <= slot.width) return '长圆槽总长须大于槽宽。'
    if (microns(slot.offset) + microns(slot.totalLength) >= microns(length)) return '槽左边距与槽总长之和须小于所在段长。'
    if (slot.depth >= diameter / 2) return '槽深须小于轴段半径。'
    if (Math.hypot(slot.width, diameter - 2 * slot.depth) >= diameter) return '槽底两角须在轴段圆内，请核对槽宽和槽深。'
  }
}
