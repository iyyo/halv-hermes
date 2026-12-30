type Point = readonly [number, number]
type Bounds = readonly [number, number, number, number]
type Segment = { start: Point; end: Point }

const coordinateTolerance = 0.001
const containmentTolerance = 0.25

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined
}

function point(value: unknown): Point | undefined {
  if (!Array.isArray(value) || value.length !== 2
    || typeof value[0] !== 'number' || typeof value[1] !== 'number') return undefined
  return [value[0], value[1]]
}

function coordinateKey(value: number): number {
  return Math.round(value / coordinateTolerance) * coordinateTolerance
}

function segmentsFor(entities: readonly unknown[]): Segment[] {
  const segments: Segment[] = []
  for (const value of entities) {
    const item = record(value)
    if (!item) continue
    if (item.type === 'line') {
      const start = point(item.start)
      const end = point(item.end)
      if (start && end) segments.push({ start, end })
    }
    if (item.type === 'polyline' && Array.isArray(item.points)) {
      const points = item.points.map(point).filter((entry): entry is Point => entry !== undefined)
      const closingPoint = item.closed === true && points.length > 2 ? points[0] : undefined
      for (const [index, start] of points.entries()) {
        const end = points[index + 1] ?? closingPoint
        if (end) segments.push({ start, end })
      }
    }
  }
  return segments
}

function rectangleFromPolyline(entities: readonly unknown[]): Bounds | undefined {
  const rectangles: Bounds[] = []
  for (const value of entities) {
    const item = record(value)
    if (item?.type !== 'polyline' || item.closed !== true || !Array.isArray(item.points)) continue
    const points = item.points.map(point).filter((entry): entry is Point => entry !== undefined)
    if (points.length !== 4) continue
    const xs = points.map(entry => coordinateKey(entry[0]))
    const ys = points.map(entry => coordinateKey(entry[1]))
    const xValues = [...new Set(xs)]
    const yValues = [...new Set(ys)]
    if (xValues.length !== 2 || yValues.length !== 2) continue
    if (points.some((entry, index) => {
      const next = points[(index + 1) % points.length]
      const opposite = (index + 2) % points.length
      if (!next || xs[index] === xs[opposite] || ys[index] === ys[opposite]) return true
      return Math.abs(entry[0] - next[0]) > coordinateTolerance
        && Math.abs(entry[1] - next[1]) > coordinateTolerance
    })) continue
    rectangles.push([Math.min(...xValues), Math.min(...yValues), Math.max(...xValues), Math.max(...yValues)])
  }
  return largestPageRectangle(rectangles)
}

function largestPageRectangle(rectangles: readonly Bounds[]): Bounds | undefined {
  return rectangles
    .filter(([left, bottom, right, top]) => {
      const width = right - left
      const height = top - bottom
      const aspect = width / height
      return width >= 150 && height >= 100 && aspect >= 0.45 && aspect <= 2.3
    })
    .sort((left, right) => (right[2] - right[0]) * (right[3] - right[1])
      - (left[2] - left[0]) * (left[3] - left[1]))[0]
}

function rectangleFromLines(segments: readonly Segment[]): Bounds | undefined {
  const horizontal: Array<{ y: number; left: number; right: number }> = []
  const verticalByX = new Map<number, Array<{ bottom: number; top: number }>>()
  for (const segment of segments) {
    const [x1, y1] = segment.start
    const [x2, y2] = segment.end
    if (Math.abs(y1 - y2) <= coordinateTolerance && Math.abs(x1 - x2) >= 150) {
      horizontal.push({ y: coordinateKey(y1), left: Math.min(x1, x2), right: Math.max(x1, x2) })
    }
    if (Math.abs(x1 - x2) <= coordinateTolerance && Math.abs(y1 - y2) >= 100) {
      const x = coordinateKey(x1)
      const interval = { bottom: Math.min(y1, y2), top: Math.max(y1, y2) }
      verticalByX.set(x, [...(verticalByX.get(x) ?? []), interval])
    }
  }

  const candidates: Bounds[] = []
  for (const [first, lower] of horizontal.entries()) {
    for (let second = first + 1; second < horizontal.length; second++) {
      const upper = horizontal[second]
      if (!upper) continue
      const bottom = Math.min(lower.y, upper.y)
      const top = Math.max(lower.y, upper.y)
      const left = Math.max(lower.left, upper.left)
      const right = Math.min(lower.right, upper.right)
      if (top - bottom < 100 || right - left < 150) continue
      if (!covers(verticalByX.get(coordinateKey(left)) ?? [], bottom, top)
        || !covers(verticalByX.get(coordinateKey(right)) ?? [], bottom, top)) continue
      candidates.push([left, bottom, right, top])
    }
  }
  return largestPageRectangle(candidates)
}

function covers(intervals: readonly { bottom: number; top: number }[], bottom: number, top: number): boolean {
  let coveredTo = bottom
  for (const interval of [...intervals].sort((left, right) => left.bottom - right.bottom)) {
    if (interval.bottom > coveredTo + coordinateTolerance) continue
    coveredTo = Math.max(coveredTo, interval.top)
    if (coveredTo >= top - coordinateTolerance) return true
  }
  return false
}

/** Finds an explicit sheet outline when a manifest does not provide its bounds. */
export function inferSheetBounds(entities: readonly unknown[]): Bounds | undefined {
  const candidates = entities.filter((entity) => {
    const item = record(entity)
    // 实心轴肩与外圆闭合成的矩形是轴段，显式图框仍校验全部图元。
    if (item?.type === 'line' && item.layer === 'OUTLINE' && item.source === 'stem.segments' &&
        typeof item.id === 'string' && /^stem-shoulder-[1-9]\d*$/u.test(item.id)) return false
    const layer = item?.layer
    return typeof layer !== 'string' || layer.toUpperCase() !== 'SECTION'
  })
  return rectangleFromPolyline(candidates) ?? rectangleFromLines(segmentsFor(candidates))
}

/** Model-space extent of a supported entity, before dimension text and arrow clearance. */
export function entityBounds(value: unknown): Bounds | undefined {
  const item = record(value)
  if (!item || typeof item.type !== 'string') return undefined
  const points: Point[] = []
  const add = (value: unknown) => {
    const result = point(value)
    if (result) points.push(result)
  }
  if (item.type === 'line') {
    add(item.start)
    add(item.end)
  } else if (item.type === 'circle') {
    const center = point(item.center)
    if (center && typeof item.radius === 'number') {
      return [center[0] - item.radius, center[1] - item.radius, center[0] + item.radius, center[1] + item.radius]
    }
  } else if (item.type === 'arc') {
    const center = point(item.center)
    if (!center || typeof item.radius !== 'number' || typeof item.start_angle !== 'number'
      || typeof item.end_angle !== 'number') return undefined
    const radius = item.radius
    const normalize = (angle: number) => (angle % 360 + 360) % 360
    const start = normalize(item.start_angle)
    const sweep = Math.abs(item.end_angle - item.start_angle) >= 360
      ? 360 : normalize(item.end_angle - item.start_angle)
    const angles = [start, start + sweep]
    for (const cardinal of [0, 90, 180, 270]) {
      if (normalize(cardinal - start) <= sweep) angles.push(cardinal)
    }
    const arcPoints = angles.map((angle) => {
      const radians = angle * Math.PI / 180
      return [center[0] + radius * Math.cos(radians), center[1] + radius * Math.sin(radians)] as const
    })
    return [Math.min(...arcPoints.map(entry => entry[0])), Math.min(...arcPoints.map(entry => entry[1])),
      Math.max(...arcPoints.map(entry => entry[0])), Math.max(...arcPoints.map(entry => entry[1]))]
  } else if (item.type === 'polyline' || item.type === 'spline' || item.type === 'hatch') {
    if (Array.isArray(item.points)) item.points.forEach(add)
  } else if (item.type === 'linear_dimension') {
    add(item.start)
    add(item.end)
    add(item.base)
  } else if (item.type === 'radius_dimension' || item.type === 'leader' || item.type === 'surface_finish') {
    add(item.point)
    add(item.base)
  } else if (item.type === 'datum_feature') {
    const tip = point(item.point)
    const center = point(item.base)
    if (!tip || !center || typeof item.datum !== 'string' || typeof item.height !== 'number') return undefined
    // The frame spans the triangle's full width on either axis.
    const half = (item.datum.length + 1) * item.height / 2
    points.push(tip, [center[0] - half, center[1] - item.height], [center[0] + half, center[1] + item.height])
  } else if (item.type === 'angular_dimension') {
    const center = point(item.center)
    const start = point(item.start)
    const end = point(item.end)
    const base = point(item.base)
    if (!center || !start || !end || !base) return undefined
    // The cone apex may be virtual. Bound the two extension lines and the arc, not the apex.
    const angle = (p: Point) => Math.atan2(p[1] - center[1], p[0] - center[0]) * 180 / Math.PI
    const radius = Math.hypot(base[0] - center[0], base[1] - center[1])
    const arc = entityBounds({ type: 'arc', center, radius, start_angle: angle(start), end_angle: angle(end) })
    if (!arc) return undefined
    points.push(start, end, base, [arc[0], arc[1]], [arc[2], arc[3]])
  } else if (item.type === 'feature_control_frame') {
    const insert = point(item.insert)
    if (!insert || typeof item.height !== 'number' || !Array.isArray(item.cells)) return undefined
    const width = item.cells.reduce<number>((total, cell: unknown) => {
      const entry = record(cell)
      return total + (typeof entry?.width === 'number' ? entry.width : 0)
    }, 0)
    return [insert[0], insert[1], insert[0] + width, insert[1] + item.height]
  }
  if (points.length === 0) return undefined
  return [Math.min(...points.map(entry => entry[0])), Math.min(...points.map(entry => entry[1])),
    Math.max(...points.map(entry => entry[0])), Math.max(...points.map(entry => entry[1]))]
}

/** Rejects geometry outside the sheet before either CAD output path starts. */
export function assertDrawingWithinSheet(entities: readonly unknown[], bounds: Bounds): void {
  for (const [index, entity] of entities.entries()) {
    const extent = entityBounds(entity)
    if (!extent) continue
    const [left, bottom, right, top] = extent
    const [sheetLeft, sheetBottom, sheetRight, sheetTop] = bounds
    if (left < sheetLeft - containmentTolerance || bottom < sheetBottom - containmentTolerance
      || right > sheetRight + containmentTolerance || top > sheetTop + containmentTolerance) {
      throw new Error(`图元 ${index + 1} 超出图框，请调整位置后重试`)
    }
  }
}
