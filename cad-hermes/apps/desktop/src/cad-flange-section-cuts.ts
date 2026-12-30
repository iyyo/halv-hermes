import { taperPinDiameters, type FlangeRecipe } from './cad-flange.ts'
import { blindHoleCut } from './cad-flange-blind-section.ts'
import { sectionCenters } from './cad-flange-groups.ts'
import { recessCut, type SectionCut, type SectionWall as Wall, type ThroughGap } from './cad-flange-section-recess.ts'

type Axis = { holeId: string; x: number }
type Cut = Axis & { centered: boolean } & SectionCut

/** Resolve each pattern against the primary diametral plane, in section coordinates. */
export function additionalCuts(recipe: FlangeRecipe, frontY: number, backY: number) {
  const cuts: Cut[] = []
  for (const group of recipe.additionalGroups ?? []) {
    const recess = group.counterbore ?? group.countersink
    const { small, large } = taperPinDiameters({ ...group, thickness: recipe.thickness })
    const diameter = recess?.diameter ?? large
    const envelope = { ...group, holeDiameter: diameter }
    for (const { x, offset, centered, holeId } of sectionCenters(envelope, recipe.startAngleDegrees)) {
      const distance = centered ? 0 : offset
      const profile = group.blindHole
        ? { drill: blindHoleCut(group.blindHole, group.holeDiameter / 2, [{ x }], frontY, backY, distance) }
        : recessCut(group, x, distance, frontY, backY, small, diameter)
      cuts.push({ holeId, x, centered, ...profile })
    }
  }
  return cuts.sort((a, b) => a.x - b.x)
}

function boundaryOf(start: Wall, end: Wall, outer: number, bore: number) {
  const edges = [Math.abs(start.front), Math.abs(end.front)]
  if (edges.includes(outer)) return 'outer' as const
  if (bore && edges.includes(bore)) return 'bore' as const
  return 'neither' as const
}

/** Split only at through holes. Each blind cut belongs to the web containing its centre. */
export function splitSpan(cuts: Cut[], start: Wall, end: Wall, primary: Axis[], outer: number, bore: number) {
  const sign = Math.sign(end.front - start.front)
  const inside = cuts.filter(({ x }) => (x - start.front) * sign > 0 && (end.front - x) * sign > 0)
  if (sign < 0) inside.reverse()
  const gaps = inside.filter((cut): cut is Cut & ThroughGap => !cut.drill)
  const first = primary[0]
  const retain = first ? gaps.filter(gap => (first.x - gap.x) * sign > 0).length : gaps.length
  const spans = []
  let from = start
  let next = 0
  for (let index = 0; index <= gaps.length; index++) {
    const before = gaps[index - 1]
    const after = gaps[index]
    let to = end
    if (after) to = sign > 0 ? after.left : after.right
    const ids = primary.filter(({ x }) => (!before || (x - before.x) * sign > 0) &&
      (!after || (after.x - x) * sign > 0)).map(axis => axis.holeId)
    if (before) ids.push(before.holeId)
    const drills = []
    while (next < inside.length) {
      const cut = inside[next++]
      if (!cut || !cut.drill) break
      ids.push(cut.holeId)
      drills.push(cut.drill)
    }
    if (after) ids.push(after.holeId)
    // Keep the original ID on the web touching the primary hole. Each new gap owns one extra web.
    let owner
    if (index < retain) owner = after
    if (index > retain) owner = before
    spans.push({
      start: from, end: to, ids, drills,
      id: owner?.holeId.replace('-hole-', '-section-hole-'),
      hatchId: owner?.holeId.replace('-hole-', '-hatch-hole-'),
      boundary: gaps.length ? boundaryOf(from, to, outer, bore) : undefined,
    })
    if (after) from = sign > 0 ? after.right : after.left
  }
  return spans
}
