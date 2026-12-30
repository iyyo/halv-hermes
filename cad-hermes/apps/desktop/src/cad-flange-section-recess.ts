/** A-A intersections of additional through holes, including tapered walls and recesses. */
import { countersinkDepth, type FlangeHoleGroup, type FlangeRecipe } from './cad-flange.ts'

type Point = [number, number]
export type SectionWall = { front: number; back: number; transition?: Point[] }
export type ThroughGap = { left: SectionWall; right: SectionWall; drill?: never }
export type SectionCut = ThroughGap | { drill: { trace: (loop: readonly Point[]) => Point[] } }

function halfChord(radius: number, offset: number) {
  return offset ? Math.sqrt((radius - offset) * (radius + offset)) : radius
}

// Store each segment's inner endpoint. The face span already supplies the outer lip at zero depth.
function coneSide(sink: NonNullable<FlangeRecipe['countersink']>, offset: number, holeDiameter: number,
  inner: number, outer: number): Point[] {
  const points: Point[] = []
  const depth = countersinkDepth(sink, inner ? holeDiameter : 2 * offset)
  if (!offset) return [[inner, depth]]

  function split(a: number, fa: number, b: number, fb: number) {
    const mid = (a + b) / 2
    const height = countersinkDepth(sink, 2 * Math.hypot(mid, offset))
    // Concavity bounds peak axial error by twice the midpoint error.
    if (height - (fa + fb) / 2 > 0.0025) {
      split(a, fa, mid, height)
      split(mid, height, b, fb)
      return
    }
    // Even an isolated through cut has four other vertices in each material loop.
    if (points.length >= 124) throw new Error('A-A 偏切锥形沉孔将超过填充区域 128 个顶点。')
    points.push([a, fa])
  }

  split(inner, depth, outer, 0)
  return points
}

// At half-chord u, the axial profile has |y''| = 2N w² / (u² + w²)^(3/2) for plane offset w.
// Its maximum on a step is at the inner end. Keep |y''| h² / 8 below 0.005 mm, including near tangency.
function taperSide(offset: number, inner: number, outer: number, large: number, ratio: number, pocketOnly: boolean) {
  const points: Point[] = []
  if (!offset) return points
  if (pocketOnly) points.push([0, (large - 2 * offset) * ratio])
  let u = inner
  while (u < outer) {
    const radius = Math.hypot(u, offset)
    u += radius / offset * Math.sqrt(0.0199 * radius / ratio)
    if (u >= outer) break
    if (points.length >= 124) throw new Error('A-A 偏切锥销孔将超过填充区域 128 个顶点。')
    points.push([u, (large - 2 * Math.hypot(u, offset)) * ratio])
  }
  return points
}

// A plane missing the pilot hole leaves a single web. Trace only its machining face.
function pocket(x: number, faceY: number, sign: number, width: number, side: Point[]): SectionCut {
  const path: Point[] = [[x - sign * width, faceY]]
  for (const [u, depth] of [...side].reverse()) path.push([x - sign * u, faceY + sign * depth])
  for (const [u, depth] of side) {
    if (u !== 0) path.push([x + sign * u, faceY + sign * depth])
  }
  path.push([x + sign * width, faceY])

  function trace(loop: readonly Point[]) {
    const points: Point[] = []
    for (const end of loop) {
      const start = points.at(-1)
      if (start && start[1] === faceY && end[1] === faceY &&
          (x - start[0]) * sign > 0 && (end[0] - x) * sign > 0) points.push(...path)
      points.push(end)
    }
    return points
  }
  return { drill: { trace } }
}

/** Build a pair of front-to-back walls, or one face indentation if the pilot is missed. */
export function recessCut(group: FlangeHoleGroup, x: number, offset: number, frontY: number, backY: number,
  small: number, large: number): SectionCut {
  const { countersink, counterbore, holeDiameter, taperPin } = group
  const recess = countersink ?? counterbore
  const radius = small / 2
  const tolerance = 16 * Number.EPSILON * group.pitchDiameter
  const inner = offset > 0 && offset >= radius - tolerance ? 0 : halfChord(radius, offset)
  const outer = halfChord(large / 2, offset)
  const front = (taperPin ?? recess)?.face === 'front'
  const faceY = front ? frontY : backY
  const sign = front ? 1 : -1
  let side: Point[] = []
  if (countersink) side = coneSide(countersink, offset, holeDiameter, inner, outer)
  if (counterbore) {
    if (inner) side.push([inner, counterbore.depth])
    side.push([outer, counterbore.depth])
  }
  if (taperPin) {
    const stopsInside = offset > radius + tolerance
    side = taperSide(offset, inner, outer, large, taperPin.ratio, stopsInside)
    if (stopsInside) return pocket(x, faceY, sign, outer, side)
  } else if (!inner) return pocket(x, faceY, sign, outer, side)

  function wall(direction: number): SectionWall {
    const mouth = x + direction * outer
    const through = x + direction * inner
    const transition = side.map(([u, depth]): Point => [x + direction * u, faceY + sign * depth])
    if (front) return { front: mouth, back: through, transition: transition.reverse() }
    return { front: through, back: mouth, transition }
  }
  return { left: wall(-1), right: wall(1) }
}
