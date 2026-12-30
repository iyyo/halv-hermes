import type { FlangeHoleGroup, FlangeRecipe } from './cad-flange.ts'

/** Index within one pitch circle, independent of display numbering. */
export function flangeInstanceId(index: number, count: number) {
  let divisor = count
  let remainder = index
  while (remainder) {
    const next = divisor % remainder
    divisor = remainder
    remainder = next
  }
  return 'hole-' + String(index / divisor) + '-of-' + String(count / divisor)
}

type Pattern = Omit<FlangeHoleGroup, 'id'>

/** A 1:N taper changes the diameter by the base thickness divided by N. */
export function taperPinDiameters({ holeDiameter, thickness, taperPin }: Pick<FlangeRecipe, 'holeDiameter' | 'thickness' | 'taperPin'>) {
  if (!taperPin || thickness === undefined) return { small: holeDiameter, large: holeDiameter }
  const change = thickness / taperPin.ratio
  return taperPin.datum === 'small'
    ? { small: holeDiameter, large: holeDiameter + change }
    : { small: holeDiameter - change, large: holeDiameter }
}

export function flangeCenters(group: Pattern) {
  const step = (group.direction === 'clockwise' ? -1 : 1) * 2 * Math.PI / group.holeCount
  const start = (group.startAngleDegrees % 360) * Math.PI / 180
  const radius = group.pitchDiameter / 2
  return Array.from({ length: group.holeCount }, (_, index) => {
    const angle = start + step * index
    return [radius * Math.cos(angle), radius * Math.sin(angle)] as const
  })
}

export function standaloneGroup(base: FlangeRecipe, group: FlangeHoleGroup): FlangeRecipe {
  const { units, outerDiameter, boreDiameter, kind, raisedFace, thickness } = base
  const { holeCount, holeDiameter, pitchDiameter, startAngleDegrees, direction, blindHole, counterbore, countersink, taperPin } = group
  return { units, outerDiameter, boreDiameter, kind, raisedFace, thickness,
    holeCount, holeDiameter, pitchDiameter, startAngleDegrees, direction, blindHole, counterbore, countersink, taperPin }
}

function separateFaces(a: Pattern, b: Pattern, thickness: number | undefined) {
  const left = a.blindHole
  const right = b.blindHole
  if (!left || !right || !thickness || left.face === right.face) return false
  const depth = (hole: typeof left) => Math.round(hole.depth * 1000) + Math.round(hole.tipDepth * 1000)
  return (depth(left) + depth(right)) / 1000 < thickness
}

/** Axial distance from the machining face to the cylindrical through hole, using the full included angle. */
export function countersinkDepth(sink: NonNullable<FlangeRecipe['countersink']>, holeDiameter: number): number {
  const radial = (sink.diameter - holeDiameter) / 2
  return sink.angleDegrees === 90 ? radial : radial / Math.tan(sink.angleDegrees * Math.PI / 360)
}

function recessDepth(group: Pattern) {
  if (group.countersink) return countersinkDepth(group.countersink, group.holeDiameter)
  return group.counterbore?.depth ?? 0
}

function minimumSpacing(a: Pattern, b: Pattern, thickness: number | undefined) {
  const left = a.counterbore ?? a.countersink
  const right = b.counterbore ?? b.countersink
  // Opposite mouths may overlap in the end view while a solid web separates their shoulders.
  if (left && right && left.face !== right.face && thickness && recessDepth(a) + recessDepth(b) < thickness) {
    return Math.max(left.diameter + b.holeDiameter, right.diameter + a.holeDiameter) / 2
  }
  return ((left?.diameter ?? a.holeDiameter) + (right?.diameter ?? b.holeDiameter)) / 2
}

export function sectionCenters(group: FlangeHoleGroup, primaryAngle: number) {
  const startAngleDegrees = group.startAngleDegrees % 360 - primaryAngle % 360
  const tolerance = 16 * Number.EPSILON * group.pitchDiameter
  const radius = group.holeDiameter / 2
  return flangeCenters({ ...group, startAngleDegrees }).flatMap(([x, y], index) => {
    const offset = Math.abs(y)
    const centered = offset <= tolerance
    if (!centered && offset >= radius - tolerance) return []
    const holeId = group.id + '-' + flangeInstanceId(index, group.holeCount)
    return [{ x, offset, centered, holeId }]
  })
}

export function groupIssue(recipe: FlangeRecipe, validate: (group: FlangeRecipe) => string | undefined) {
  const groups = recipe.additionalGroups
  if (!groups?.length) return
  const ids = new Set(['g1'])
  let total = recipe.holeCount
  for (const group of groups) {
    if (!/^g[1-9]\d{0,5}$/u.test(group.id) || ids.has(group.id)) return '孔组编号重复或无效。'
    ids.add(group.id)
    total += group.holeCount
    if (total > 1994) return '全部孔组合计不能超过 1994 个孔。'
    const issue = validate(standaloneGroup(recipe, group))
    if (issue) return group.id.toUpperCase() + ' 孔组：' + issue
  }
  const patterns = [{ ...recipe, id: 'g1' }, ...groups]
  const placed: { pattern: Pattern & { id: string }; centers: ReturnType<typeof flangeCenters> }[] = []
  for (const pattern of patterns) {
    const group = pattern.taperPin
      ? { ...pattern, holeDiameter: taperPinDiameters({ ...pattern, thickness: recipe.thickness }).large }
      : pattern
    const centers = flangeCenters(group)
    for (const { pattern: other, centers: previous } of placed) {
      const gap = minimumSpacing(group, other, recipe.thickness)
      const tolerance = 8 * Number.EPSILON * Math.max(group.pitchDiameter, other.pitchDiameter)
      if (Math.abs(group.pitchDiameter - other.pitchDiameter) / 2 > gap + tolerance ||
          separateFaces(group, other, recipe.thickness)) continue
      for (const [a, [x, y]] of centers.entries()) {
        const b = previous.findIndex(([u, v]) => Math.hypot(x - u, y - v) <= gap + tolerance)
        if (b >= 0) {
          return `${group.id.toUpperCase()} 第 ${a + 1} 孔与 ${other.id.toUpperCase()} 第 ${b + 1} 孔重叠或相切，请调整孔径、分度圆或首孔角。`
        }
      }
    }
    placed.push({ pattern: group, centers })
  }
}

export function revisedGroups(previous: FlangeHoleGroup[] | undefined, next: FlangeHoleGroup[] | undefined) {
  if (!next) return previous
  if (!next.length) return undefined
  const original = new Map(previous?.map(group => [group.id, group]))
  return next.map((group) => {
    const prior = original.get(group.id)
    const pin = prior?.taperPin?.original
    if (group.taperPin && pin) {
      if (group.taperPin.original && group.taperPin.original !== pin) throw new Error('改图须保留各组锥销孔原注法。')
      return { ...group, taperPin: { ...group.taperPin, original: pin } }
    }
    const bore = prior?.counterbore?.original
    if (group.counterbore && bore) {
      if (group.counterbore.original && group.counterbore.original !== bore) throw new Error('改图须保留各组圆柱沉孔原注法。')
      return { ...group, counterbore: { ...group.counterbore, original: bore } }
    }
    const sink = prior?.countersink?.original
    if (group.countersink && sink) {
      if (group.countersink.original && group.countersink.original !== sink) throw new Error('改图须保留各组锥形沉孔原注法。')
      return { ...group, countersink: { ...group.countersink, original: sink } }
    }
    const note = prior?.blindHole?.original
    if (!note || !group.blindHole) return group
    if (group.blindHole.original && group.blindHole.original !== note) throw new Error('改图须保留各组盲孔原注法。')
    return { ...group, blindHole: { ...group.blindHole, original: note } }
  })
}
