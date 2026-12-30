/** First-hole diametral section, shared by the desktop preview and the drawing manifest. */
import { countersinkDepth, flangeGeometryIssue, flangeInstanceId, type FlangeRecipe } from './cad-flange.ts'
import { blindHoleCut } from './cad-flange-blind-section.ts'
import { taperSection } from './cad-flange-taper-section.ts'
import { additionalCuts, splitSpan } from './cad-flange-section-cuts.ts'
import type { SectionWall as Wall } from './cad-flange-section-recess.ts'

type Point = [number, number]
type Region = {
  id: string
  hatchId: string
  holeId: string | null
  holeIds?: string[]
  raisedFace?: boolean
  boundary: 'outer' | 'bore' | 'both' | 'neither'
  points: Point[]
}

function straight(x: number): Wall {
  return { front: x, back: x }
}

// Trace the raised portion of this span in place of its base edge, including both lips on a blind flange.
function faceSpan(start: number, end: number, baseY: number, surfaceY: number, radius: number): Point[] {
  const first = Math.min(radius, Math.max(-radius, start))
  const last = Math.min(radius, Math.max(-radius, end))
  if (surfaceY === baseY || first === last) return [[start, baseY], [end, baseY]]
  const points: Point[] = []
  if (start !== first) points.push([start, baseY], [first, baseY])
  points.push([first, surfaceY], [last, surfaceY])
  if (end !== last) points.push([last, baseY], [end, baseY])
  return points
}

/**
 * Project the A-A cut onto a horizontal axis directed towards the first hole.
 * @param recipe End-view parameters and optional axial dimensions in millimetres.
 * @returns Drawing coordinates (Y up) with implicitly closed material loops, or undefined for an end view alone.
 */
export function flangeSection(recipe: FlangeRecipe) {
  const issue = flangeGeometryIssue(recipe)
  if (issue) throw new Error(issue)
  const { thickness, counterbore, countersink, blindHole, raisedFace, holeCount, startAngleDegrees } = recipe
  if (thickness === undefined) return undefined
  const blind = recipe.kind === 'blind'
  const outer = recipe.outerDiameter / 2
  const bore = recipe.boreDiameter / 2
  const pitch = recipe.pitchDiameter / 2
  const hole = recipe.holeDiameter / 2
  const faceRadius = raisedFace ? raisedFace.diameter / 2 : 0
  const backRise = raisedFace?.face === 'back' ? raisedFace.height : 0
  // Leave the base in place for shallow faces. Keep the A-A title clear of the end view for tall ones.
  const backY = -recipe.outerDiameter - Math.max(0, backRise - recipe.outerDiameter * 0.04)
  const frontY = backY - thickness
  const minY = frontY - (raisedFace?.face === 'front' ? raisedFace.height : 0)
  const maxY = backY + backRise
  // Only an even pattern has an opening diametrically opposite the first hole.
  const first = flangeInstanceId(0, holeCount)
  const opposite = holeCount % 2 === 0 ? flangeInstanceId(holeCount / 2, holeCount) : undefined
  const axes: { holeId: string; x: number }[] = []
  if (opposite) axes.push({ holeId: opposite, x: -pitch })
  axes.push({ holeId: first, x: pitch })
  const cut = blindHole && blindHoleCut(blindHole, hole, axes, frontY, backY)
  const recess = counterbore ?? countersink
  const depth = counterbore?.depth ?? (countersink && countersinkDepth(countersink, recipe.holeDiameter))
  let shoulderY = cut?.shoulderY
  if (depth !== undefined) shoulderY = recess?.face === 'front' ? frontY + depth : backY - depth
  const taper = taperSection(recipe)
  const frontRadius = recess?.face === 'front' ? recess.diameter / 2 : taper?.frontRadius ?? hole
  const backRadius = recess?.face === 'back' ? recess.diameter / 2 : taper?.backRadius ?? hole
  const regions: Region[] = []
  const angle = (startAngleDegrees % 360) * Math.PI / 180
  const radial: Point = [Math.cos(angle), Math.sin(angle)]
  const direction: Point = [radial[1], -radial[0]]
  const cuts = additionalCuts(recipe, frontY, backY)
  const primaryAxes = [...axes]
  for (const { holeId, x, centered } of cuts) {
    if (centered) axes.push({ holeId, x })
  }
  axes.sort((a, b) => a.x - b.x)
  const section = { frontY, backY, minY, maxY, shoulderY, tipY: cut?.tipY, thickness, regions, axes, radial, direction }

  // A cone joins the through wall at one point. A cylindrical recess has a flat step.
  function transition(wall: Wall): Point[] {
    if (wall.transition) return wall.transition
    if (shoulderY === undefined || wall.front === wall.back) return []
    if (countersink) {
      const throughX = countersink.face === 'front' ? wall.back : wall.front
      return [[throughX, shoulderY]]
    }
    return [[wall.front, shoulderY], [wall.back, shoulderY]]
  }

  function strip(name: string, boundary: Region['boundary'], holeId: string | null, start: Wall, end: Wall, holeIds?: string[]) {
    const primary = primaryAxes.filter(axis => axis.holeId === holeId || holeIds?.includes(axis.holeId))
    if (holeIds) primary.reverse() // First hole precedes its opposite in the shared centre region.
    for (const span of splitSpan(cuts, start, end, primary, outer, bore)) {
      const front = faceSpan(span.start.front, span.end.front, frontY, minY, faceRadius)
      const back = faceSpan(span.end.back, span.start.back, backY, maxY, faceRadius)
      let points = [...front, ...transition(span.end), ...back, ...transition(span.start).reverse()]
      if (span.end.front < span.start.front) points.reverse()
      if (cut) points = cut.trace(points)
      for (const drill of span.drills) points = drill.trace(points)
      if (points.length > 128) throw new Error('A-A 剖面单个填充区域超过 128 个顶点，请调整剖切方向。')
      const ids = span.ids
      regions.push({
        id: span.id ?? 'section-' + name, hatchId: span.hatchId ?? 'hatch-' + name,
        holeId: ids[0] ?? null, boundary: span.boundary ?? boundary, points,
        ...(ids.length > 1 && { holeIds: ids }), ...(front.length > 2 || back.length > 2 ? { raisedFace: true } : {}),
      })
    }
  }

  // The web under a stopped drill connects the material on both sides of its axis.
  if (cut) {
    if (blind) {
      strip('center', 'outer', first, straight(-outer), straight(outer), opposite ? [first, opposite] : undefined)
    } else {
      strip('left-solid', 'both', opposite ?? null, straight(-outer), straight(-bore))
      strip('right-solid', 'both', first, straight(bore), straight(outer))
    }
    return section
  }
  const left = { front: -pitch + frontRadius, back: -pitch + backRadius }
  const right = { front: pitch - frontRadius, back: pitch - backRadius }
  if (opposite) {
    if (!blind) strip('left-inner', 'bore', opposite, straight(-bore), left)
    strip('left-outer', 'outer', opposite, straight(-outer), { front: -pitch - frontRadius, back: -pitch - backRadius })
  } else if (!blind) {
    strip('left-solid', 'both', null, straight(-outer), straight(-bore))
  }
  if (blind) {
    // A single loop crosses the axis. Neither the outline nor the hatch has an internal edge there.
    strip('center', opposite ? 'neither' : 'outer', first, opposite ? left : straight(-outer), right,
      opposite ? [first, opposite] : undefined)
  } else {
    strip('right-inner', 'bore', first, straight(bore), right)
  }
  strip('right-outer', 'outer', first, straight(outer), { front: pitch + frontRadius, back: pitch + backRadius })
  return section
}
