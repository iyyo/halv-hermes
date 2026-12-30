import { countersinkDepth, type FlangeHoleGroup } from './cad-flange.ts'

type Point = [number, number]

/** Full axial section of one compound hole, independent of the location of the A-A cut. */
export function recessDetail(group: FlangeHoleGroup, scale: number, x: number, top: number, thickness: number) {
  const { countersink, counterbore, holeDiameter } = group
  const recess = countersink ?? counterbore
  if (!recess) return
  const depth = countersink ? countersinkDepth(countersink, holeDiameter) : counterbore?.depth
  if (depth === undefined) return
  const front = recess.face === 'front'
  const bottom = top - thickness
  const entry = front ? bottom : top
  const opposite = front ? top : bottom
  const shoulder = front ? entry + depth : entry - depth
  const radius = recess.diameter / 2
  const bore = holeDiameter / 2
  const width = radius + 10 * scale

  function wall(sign: 1 | -1) {
    const edge = x + sign * width
    const lip = x + sign * radius
    const inside = x + sign * bore
    const points: Point[] = [[edge, entry], [lip, entry]]
    if (counterbore) points.push([lip, shoulder])
    points.push([inside, shoulder], [inside, opposite], [edge, opposite])
    if (front === (sign === 1)) points.reverse()
    return points
  }
  return { left: wall(-1), right: wall(1), bottom, width, radius, entry, shoulder }
}
