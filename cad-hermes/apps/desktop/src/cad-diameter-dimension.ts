/** Validate editable diameter callouts represented by a linear DIMENSION with an Ø prefix. */
import type { DrawingEntity } from './cad-local-drawing.ts'

type DiameterDimension = Extract<DrawingEntity, { type: 'diameter_dimension' }>

const epsilon = 1e-9

function checkGeometry(item: DiameterDimension) {
  const { center, start, end, expected } = item
  const first = [start[0] - center[0], start[1] - center[1]] as const
  const last = [end[0] - center[0], end[1] - center[1]] as const
  const firstLength = Math.hypot(...first)
  const lastLength = Math.hypot(...last)
  if (expected !== undefined && Number(expected.toFixed(8)) !== expected) {
    throw new Error('直径标注最多支持 8 位小数。')
  }
  if (firstLength <= epsilon || lastLength <= epsilon ||
      Math.abs(firstLength - lastLength) > epsilon ||
      Math.abs(first[0] * last[0] + first[1] * last[1] + firstLength * lastLength) > epsilon * firstLength * lastLength) {
    throw new Error('直径标注的两端须位于同一直径两侧。')
  }
  if (expected !== undefined && Math.abs(firstLength + lastLength - expected) > epsilon) {
    throw new Error('直径标注的两端距离与标注值不一致。')
  }
}

/** Called after the manifest has rejected duplicate entity IDs. */
export function validateDiameterDimensions(entities: readonly DrawingEntity[]) {
  const targets = new Set(entities.filter(item => item.type === 'circle' || item.type === 'arc')
    .map(item => item.id).filter(id => id))
  for (const item of entities) {
    if (item.type !== 'diameter_dimension') continue
    if (!targets.has(item.targetId) || item.targetId === item.id) {
      throw new Error('直径标注须关联本图中的圆或孔组图元。')
    }
    checkGeometry(item)
  }
}
