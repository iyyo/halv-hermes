type Point = readonly [number, number]

function side(a: Point, b: Point, p: Point) {
  return Math.sign((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]))
}

function intersects(a: Point, b: Point, c: Point, d: Point) {
  for (const axis of [0, 1] as const) {
    if (Math.max(a[axis], b[axis]) < Math.min(c[axis], d[axis]) ||
        Math.max(c[axis], d[axis]) < Math.min(a[axis], b[axis])) return false
  }
  return side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0
}

/** A HATCH has one implicit closing edge. Bounded vertex count keeps intersection checks inexpensive. */
export function simpleHatchBoundary(points: readonly Point[]): boolean {
  const count = points.length
  if (count < 3 || count > 128) return false
  for (let index = 0; index < count; index++) {
    const start = points[index]
    const end = points[(index + 1) % count]
    const next = points[(index + 2) % count]
    if (!start || !end || !next || !Number.isFinite(start[0]) || !Number.isFinite(start[1])) return false
    if (side(start, end, next) === 0) {
      const dot = (end[0] - start[0]) * (next[0] - end[0]) + (end[1] - start[1]) * (next[1] - end[1])
      if (dot <= 0) return false
    }
    for (let other = index + 2; other < count; other++) {
      if (index === 0 && other === count - 1) continue
      const secondStart = points[other]
      const secondEnd = points[(other + 1) % count]
      if (!secondStart || !secondEnd || intersects(start, end, secondStart, secondEnd)) return false
    }
  }
  return true
}
