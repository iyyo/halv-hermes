/** Validate a native radius against its actual circle or visible arc. */
import type { DrawingEntity } from './cad-local-drawing.ts'

type Target = Extract<DrawingEntity, { type: 'circle' | 'arc' }>
type RadiusDimension = Extract<DrawingEntity, { type: 'radius_dimension' }>

const epsilon = 1e-9

function normalized(angle: number) {
  return (angle % 360 + 360) % 360
}

export function onArc(arc: Extract<Target, { type: 'arc' }>, x: number, y: number) {
  const sweep = normalized(arc.end_angle - arc.start_angle)
  const offset = normalized(Math.atan2(y, x) * 180 / Math.PI - arc.start_angle)
  return sweep > 0 && (offset <= sweep + epsilon || offset >= 360 - epsilon)
}

function checkGeometry(item: RadiusDimension, target: Target) {
  const { center, point, base, expected } = item
  if (Number(expected.toFixed(8)) !== expected) throw new Error('半径标注最多支持 8 位小数。')
  if (Math.hypot(center[0] - target.center[0], center[1] - target.center[1]) > epsilon ||
      Math.abs(target.radius - expected) > epsilon) throw new Error('半径标注的圆心或半径与目标轮廓不一致。')
  const x = point[0] - center[0]
  const y = point[1] - center[1]
  const length = Math.hypot(x, y)
  if (Math.abs(length - expected) > epsilon) throw new Error('半径标注的箭头须落在目标轮廓上。')
  if (target.type === 'arc' && !onArc(target, x, y)) {
    throw new Error('半径标注的箭头须落在有效圆弧范围内。')
  }
  const dx = base[0] - center[0]
  const dy = base[1] - center[1]
  if (Math.abs(x * dy - y * dx) > epsilon * length || (x * dx + y * dy) / length <= length + epsilon) {
    throw new Error('半径标注的文字定位点须沿箭头方向引至圆外。')
  }
}

/** Called after the manifest has rejected duplicate entity IDs. */
export function validateRadiusDimensions(entities: readonly DrawingEntity[]) {
  const targets = new Map<string, Target>()
  for (const item of entities) {
    if (item.id && (item.type === 'arc' || item.type === 'circle')) targets.set(item.id, item)
  }
  for (const item of entities) {
    if (item.type !== 'radius_dimension') continue
    const target = targets.get(item.targetId)
    if (!target) throw new Error('半径标注须关联本图中的圆或圆弧。')
    checkGeometry(item, target)
  }
}
