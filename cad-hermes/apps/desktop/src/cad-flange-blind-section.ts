/** Blind drill profiles in the A-A material boundary. */
import type { FlangeRecipe } from './cad-flange.ts'

type Point = [number, number]

/** Interior points from left to right, in local coordinates measured from the drill shoulder. */
function tipProfile(radius: number, offset: number, width: number, depth: number): Point[] {
  if (!depth) return []
  if (!offset) return [[0, depth]]
  const half: Point[] = []
  function subdivide(left: number, leftDepth: number, right: number, rightDepth: number) {
    const mid = (left + right) / 2
    const height = depth * (1 - Math.hypot(mid, offset) / radius)
    // The chord error is concave and zero at both ends. Its maximum is at most twice
    // its midpoint value, so each segment stays within 0.005 mm axially.
    if (height - (leftDepth + rightDepth) / 2 > 0.0025) {
      subdivide(left, leftDepth, mid, height)
      subdivide(mid, height, right, rightDepth)
      return
    }
    if (half.length >= 60) throw new Error('A-A 偏切钻尖轮廓将超过填充区域 128 个顶点，请调整剖切方向。')
    half.push([left, leftDepth])
  }
  subdivide(0, depth * (1 - offset / radius), width, 0)
  const mirrored = half.slice(1).reverse().map(([u, height]): Point => [-u, height])
  return [...mirrored, ...half]
}

/** Shared true axial section of a blind pattern, including the two end faces. */
export function blindDetail(drill: NonNullable<FlangeRecipe['blindHole']>, diameter: number,
  scale: number, x: number, top: number, thickness: number) {
  const { face, depth, tipDepth } = drill
  const sign = face === 'front' ? 1 : -1
  const bottom = top - thickness
  const entry = sign === 1 ? bottom : top
  const shoulder = entry + sign * depth
  const tip = shoulder + sign * tipDepth
  const far = entry + sign * thickness
  const radius = diameter / 2
  const width = radius + 10 * scale
  const points: Point[] = [
    [x - width, entry], [x - radius, entry], [x - radius, shoulder],
    ...(tipDepth ? [[x, tip] as Point] : []),
    [x + radius, shoulder], [x + radius, entry], [x + width, entry], [x + width, far], [x - width, far],
  ]
  if (sign < 0) points.reverse()
  return { points, bottom, entry, shoulder, tip, radius, width }
}

/**
 * Follow the machining face in loop order, detouring into each cut hole and leaving the far face intact.
 * @param hole Cylindrical depth and additional axial tip depth.
 * @param radius Radius of each drilled hole.
 * @param axes Intersected hole centres in ascending X order.
 * @param frontY Front base ordinate, excluding the raised face.
 * @param backY Rear base ordinate, excluding the raised face.
 * @param offset Distance from the drill axis to the cutting plane.
 * @returns Depth ordinates and a tracer for the machining face of each material loop.
 */
export function blindHoleCut(hole: NonNullable<FlangeRecipe['blindHole']>, radius: number,
  axes: readonly { x: number }[], frontY: number, backY: number, offset = 0) {
  const front = hole.face === 'front'
  const faceY = front ? frontY : backY
  // Counterclockwise loops traverse the front from left to right and the back from right to left.
  const sign = front ? 1 : -1
  const shoulderY = faceY + sign * hole.depth
  const width = offset ? Math.sqrt((radius - offset) * (radius + offset)) : radius
  const profile = tipProfile(radius, offset, width, hole.tipDepth)
  const tipY = shoulderY + sign * hole.tipDepth * (1 - offset / radius)
  const ordered = [...axes]
  if (!front) ordered.reverse()

  function trace(loop: readonly Point[]): Point[] {
    const points: Point[] = []
    for (const end of loop) {
      const start = points.at(-1)
      if (start && start[1] === faceY && end[1] === faceY) {
        for (const { x } of ordered) {
          if ((x - start[0]) * sign <= 0 || (end[0] - x) * sign <= 0) continue
          const entry = x - sign * width
          const exit = x + sign * width
          points.push([entry, faceY], [entry, shoulderY])
          for (const [u, depth] of profile) points.push([x + sign * u, shoulderY + sign * depth])
          points.push([exit, shoulderY], [exit, faceY])
        }
      }
      points.push(end)
    }
    return points
  }
  return { shoulderY, tipY, trace }
}
