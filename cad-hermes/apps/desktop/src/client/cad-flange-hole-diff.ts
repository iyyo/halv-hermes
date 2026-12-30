import type { FlangeHoleGroup, FlangeRecipe } from '../cad-flange.ts'
import type { holesOf } from './cad-flange-sketch.tsx'
import { positionChanged } from './cad-flange-position-draft.ts'

export type Hole = ReturnType<typeof holesOf>[number]
export type HoleDiff = {
  before?: Hole
  after?: Hole
  kind: 'added' | 'removed' | 'changed' | 'kept'
  reasons: string[]
}

type Pattern = Omit<FlangeHoleGroup, 'id'>

/** Map the selected comparison row to the same geometry used for inspection. */
export function changedHoleFeatures(row: HoleDiff | undefined, before: FlangeRecipe | undefined, after: FlangeRecipe) {
  if (!before || row?.kind !== 'changed' || !row.before || !row.after) return
  const old = row.before.group ?? before
  const next = row.after.group ?? after
  const prefix = row.after.group ? row.after.group.id + '-' : ''
  const features: string[] = []
  if (row.reasons.includes('位置度')) features.push('position')
  if (old.holeDiameter !== next.holeDiameter) features.push(prefix + 'holes')
  if (old.pitchDiameter !== next.pitchDiameter) features.push(prefix + 'pitch')
  if (old.counterbore && next.counterbore && (old.counterbore.depth !== next.counterbore.depth ||
    old.counterbore.diameter !== next.counterbore.diameter)) features.push(prefix + 'counterbores')
  return features.length ? features : undefined
}

function holeType(pattern: Pattern) {
  if (pattern.blindHole) return '盲孔'
  if (pattern.counterbore) return '圆柱沉孔'
  if (pattern.countersink) return '锥形沉孔'
  if (pattern.taperPin) return '锥销孔'
  return '通孔'
}

function machiningChanges(before: FlangeRecipe, after: FlangeRecipe, old: Hole, next: Hole) {
  const a = old.group ?? before
  const b = next.group ?? after
  const reasons: string[] = []
  const id = next.group?.id ?? 'g1'
  if ((id === before.position?.groupId || id === after.position?.groupId) && positionChanged(before.position, after.position)) {
    reasons.push('位置度')
  }
  if (a.pitchDiameter !== b.pitchDiameter) reasons.push('分度圆')
  if (a.holeDiameter !== b.holeDiameter) reasons.push('孔径')
  if (holeType(a) !== holeType(b)) {
    reasons.push('孔类型')
    return reasons
  }

  const first = a.blindHole ?? a.counterbore ?? a.countersink ?? a.taperPin
  const second = b.blindHole ?? b.counterbore ?? b.countersink ?? b.taperPin
  if (first?.face !== second?.face) reasons.push('加工面')
  if (a.blindHole?.depth !== b.blindHole?.depth) reasons.push('圆柱深度')
  if (a.blindHole?.tipDepth !== b.blindHole?.tipDepth) reasons.push('钻尖深度')
  if (a.counterbore?.diameter !== b.counterbore?.diameter) reasons.push('沉孔直径')
  if (a.counterbore?.depth !== b.counterbore?.depth) reasons.push('沉孔深度')
  if (a.countersink?.diameter !== b.countersink?.diameter) reasons.push('锥形沉孔大径')
  if (a.countersink?.angleDegrees !== b.countersink?.angleDegrees) reasons.push('锥角')
  if (a.taperPin?.datum !== b.taperPin?.datum) reasons.push('标称径基准')
  if (a.taperPin?.ratio !== b.taperPin?.ratio) reasons.push('锥度')
  if (a.taperPin?.specification !== b.taperPin?.specification) reasons.push('引用规格')
  if (!a.blindHole && before.thickness !== after.thickness) reasons.push('贯穿深度')
  return reasons
}

// Scale the grid to the pitch circle. Even at 1994 holes, adjacent centres
// are far more than one cell apart. Cartesian coordinates wrap through 0°.
function cell(hole: Hole, recipe: FlangeRecipe) {
  const pitch = (hole.group ?? recipe).pitchDiameter
  const step = pitch * 1e-10
  const [x, y] = hole.center
  const prefix = `${hole.group?.id ?? 'g1'}:${pitch}:`
  return { prefix, x: Math.floor(x / step), y: Math.floor(y / step), step }
}

function takePosition(positions: Map<string, Hole>, hole: Hole, recipe: FlangeRecipe) {
  const { prefix, x, y, step } = cell(hole, recipe)
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const key = `${prefix}${x + dx}:${y + dy}`
      const old = positions.get(key)
      if (!old) continue
      if (Math.hypot(old.center[0] - hole.center[0], old.center[1] - hole.center[1]) > step) continue
      positions.delete(key)
      return old
    }
  }
}

function instanceKey(hole: Hole) {
  return `${hole.group?.id ?? 'g1'}:${hole.id}`
}

export function flangeHoleDiff(before: FlangeRecipe, after: FlangeRecipe, previous: Hole[], holes: Hole[]): HoleDiff[] {
  const positions = new Map<string, Hole>()
  const remaining = new Map<string, Hole>()
  for (const old of previous) {
    const { prefix, x, y } = cell(old, before)
    positions.set(`${prefix}${x}:${y}`, old)
    remaining.set(instanceKey(old), old)
  }

  // Reserve every geometric match before any earlier row can claim its ID.
  const matches = holes.map((hole) => {
    const old = takePosition(positions, hole, after)
    if (old) remaining.delete(instanceKey(old))
    return old
  })
  const rows = holes.map((hole, index): HoleDiff => {
    const match = matches[index]
    const old = match ?? remaining.get(instanceKey(hole))
    if (!old) return { after: hole, kind: 'added', reasons: [] }
    const reasons = machiningChanges(before, after, old, hole)
    if (!match) {
      remaining.delete(instanceKey(old))
      reasons.push('位置')
    }
    return { before: old, after: hole, kind: reasons.length ? 'changed' : 'kept', reasons }
  })
  for (const old of remaining.values()) rows.push({ before: old, kind: 'removed', reasons: [] })
  return rows
}
