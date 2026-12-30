type Point = readonly [number, number]

interface AngularDimension {
  center: Point
  start: Point
  end: Point
  base: Point
  expected: number
}

function direction(origin: Point, point: Point) {
  const x = point[0] - origin[0]
  const y = point[1] - origin[1]
  if (x === 0 && y === 0) throw new Error('角度标注的端点和弧上点须与顶点分开。')
  return Math.atan2(y, x) * 180 / Math.PI
}

function sweep(from: number, to: number) {
  return (to - from + 360) % 360
}

/** Match the eight decimal places supported by the native angular style. */
export function anglePrecisionIssue(value: number) {
  if (value > 0 && value < 180 && Number(value.toFixed(8)) !== value) {
    return '角度标注最多支持 8 位小数，请核对全角。'
  }
}

/** Require the counterclockwise, non-reflex opening measured by a three-point DIMENSION. */
export function validateAngularDimension(item: AngularDimension) {
  const { center, start, end, base, expected } = item
  const issue = anglePrecisionIssue(expected)
  if (issue) throw new Error(issue)
  const first = direction(center, start)
  const measured = sweep(first, direction(center, end))
  const offset = sweep(first, direction(center, base))
  if (!(measured > 0 && measured < 180) || Math.abs(measured - expected) > 1e-9) {
    throw new Error(`角度标注 ${expected}° 与两条射线的逆时针夹角 ${Number(measured.toFixed(9))}° 不一致。`)
  }
  if (offset <= 0 || offset >= measured) throw new Error('角度标注的弧上点须位于两条射线之间。')
}
