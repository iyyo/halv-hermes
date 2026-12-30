/** Attach the ordered position datums to exposed section edges or diameter extension lines. */
import { boxDistanceSquared, overlaps } from './cad-balloon-collision.ts'
import type { BalloonBox, BalloonPoint as Point } from './cad-balloon-contract.ts'
import { leaderHitsBox } from './cad-balloon-leader-geometry.ts'
import { axis } from './cad-balloon-text.ts'
import type { DrawingEntity } from './cad-drawing-entity.ts'
import { type FlangePosition, positionSource } from './cad-flange-position.ts'
import { entityBounds } from './cad-sheet-bounds.ts'

type Reference = FlangePosition['datums'][number]
type Dimension = Extract<DrawingEntity, { type: 'linear_dimension' }>
type Circle = Extract<DrawingEntity, { type: 'circle' }>
const common = { source: positionSource, layer: 'DIMENSIONS' } as const

export function positionBounds(entity: DrawingEntity): BalloonBox {
  const bounds = entityBounds(entity)
  if (!bounds) throw new Error('无法确定位置度标注的避让范围。')
  const [left, bottom, right, top] = bounds
  return { left, bottom, right, top }
}

function feature(datum: string, targetId: string, point: Point, base: Point, height: number, edgeIndex?: number) {
  return {
    ...common, id: 'position-datum-' + datum, type: 'datum_feature', datum, targetId, point, base, height,
    ...(edgeIndex !== undefined && { edgeIndex }),
  } as const
}

function crossesCircle(box: BalloonBox, circle: Circle) {
  const { center, radius } = circle
  if (boxDistanceSquared(center, box) > radius * radius) return false
  const dx = Math.max(Math.abs(box.left - center[0]), Math.abs(box.right - center[0]))
  const dy = Math.max(Math.abs(box.bottom - center[1]), Math.abs(box.top - center[1]))
  return dx * dx + dy * dy >= radius * radius
}

// A diameter endpoint necessarily touches its own dimension. Protect the label and the free leg separately.
function conflicts(mark: ReturnType<typeof feature>, obstacles: BalloonBox[], scale: number, circles: Circle[] = []) {
  const { point, base, height, datum } = mark
  const [x, y] = base
  const clearance = 1.25 * scale
  const half = (datum.length + 1) * height / 2 + clearance
  const box = { left: x - half, right: x + half, bottom: y - height - clearance, top: y + height + clearance }
  const leg: Point = [point[0] + Math.sign(x - point[0]) * height, point[1] + Math.sign(y - point[1]) * height]
  const triangle = {
    left: point[0] - height * 0.6, right: point[0] + height * 0.6,
    bottom: Math.min(point[1], leg[1]), top: Math.max(point[1], leg[1]),
  }
  let cost = circles.some(circle => crossesCircle(box, circle)) ? 10 : 0
  for (const obstacle of obstacles) {
    if (overlaps(box, obstacle)) cost += 10
    else if (mark.edgeIndex !== undefined && overlaps(triangle, obstacle)) cost += 2
    else if (leaderHitsBox(leg, base, obstacle)) cost++
  }
  return cost
}

function* faceEdges(entities: DrawingEntity[], y: number) {
  for (const shape of entities) {
    if (shape.type !== 'polyline' || shape.layer !== 'SECTION' || !shape.closed || !shape.id) continue
    const { id, points } = shape
    for (const [index, start] of points.entries()) {
      const end = points[(index + 1) % points.length]
      if (!end || start[1] !== y || end[1] !== y) continue
      const span = Math.abs(end[0] - start[0])
      if (span > 1e-8) yield { id, index, span, middle: (start[0] + end[0]) / 2 }
    }
  }
}

function faceMark(ref: Reference, entities: DrawingEntity[], obstacles: BalloonBox[], scale: number) {
  const thickness = entities.find(item => item.id === 'thickness-dimension')
  if (thickness?.type !== 'linear_dimension') throw new Error('位置度基体端面缺少 A-A 净厚尺寸。')
  const front = ref.feature === 'front'
  const y = front ? thickness.start[1] : thickness.end[1]
  const sign = front ? -1 : 1
  let best
  for (const { id, index, span, middle } of faceEdges(entities, y)) {
    // A thin rim must still carry the whole 1.2-height triangle on material.
    const height = Math.min(4 * scale, span / 1.5)
    const travel = span / 2 - height * 0.6
    const steps = Math.floor(travel / (2 * scale))
    for (let step = -steps; step <= steps; step++) {
      const x = middle + step * 2 * scale
      const mark = feature(ref.label, id, [x, y], [x, y + sign * 15 * scale], height, index)
      const margin = travel - Math.abs(x - middle)
      const score = conflicts(mark, obstacles, scale) * 200 - (height * 10 + margin) / scale
      if (!best || score < best.score) best = { mark, score }
    }
  }
  if (!best) throw new Error('A-A 剖面缺少可标注位置度基准的基体端面。')
  return best.mark
}

function diameterId(ref: Reference) {
  if (ref.feature === 'boreAxis') return 'bore-dimension'
  if (ref.feature === 'outerAxis') return 'outer-dimension'
  if (!ref.groupId) throw new Error('定位孔轴线基准缺少孔组编号。')
  return ref.groupId === 'g1' ? 'hole-dimension' : ref.groupId + '-hole-dimension'
}

function axisMark(ref: Reference, dimension: Dimension, obstacles: BalloonBox[], circles: Circle[], scale: number) {
  const { start, end, base, angle } = dimension
  const [u, v] = axis(angle)
  const horizontal = Math.abs(u) >= Math.abs(v)
  let best
  for (const [origin, side] of [[start, -1], [end, 1]] as const) {
    // The outer diameter rotates with A-A. Project its actual witness point before choosing a cardinal leg.
    const along = (origin[0] - base[0]) * u + (origin[1] - base[1]) * v
    const x = base[0] + along * u
    const y = base[1] + along * v
    const direction = side * Math.sign(horizontal ? u : v)
    // A nearby parallel PCD witness line can leave too little height on both sides of the diameter.
    for (const size of [4, 3.2, 2.4]) {
      const height = size * scale
      const half = height * 0.75
      const a: Point = horizontal ? [x, y - half] : [x - half, y]
      const b: Point = horizontal ? [x, y + half] : [x + half, y]
      const line = { ...common, id: 'position-extension-' + ref.label, type: 'line', start: a, end: b } as const
      for (const reach of [Math.max(11, 3.75 * size), 23, 31]) {
        const distance = direction * reach * scale
        const center: Point = horizontal ? [x + distance, y] : [x, y + distance]
        const mark = feature(ref.label, line.id, [x, y], center, height)
        const score = conflicts(mark, obstacles, scale, circles) * 100 + reach + (4 - size) * 25
        if (!best || score < best.score) best = { line, mark, score }
      }
    }
  }
  if (!best) throw new Error('位置度基准缺少直径尺寸界线。')
  return [best.line, best.mark]
}

/** Place diameter datums first because they only have two possible attachment points. */
export function positionDatums(spec: FlangePosition, entities: DrawingEntity[], obstacles: BalloonBox[], scale: number) {
  const occupied = [...obstacles]
  const circles = entities.filter(item => item.type === 'circle')
  const placed = new Map<string, ReturnType<typeof axisMark>>()
  for (const ref of spec.datums) {
    if (ref.feature === 'front' || ref.feature === 'back') continue
    const id = diameterId(ref)
    const dimension = entities.find(item => item.id === id)
    if (dimension?.type !== 'linear_dimension') throw new Error('位置度基准缺少直径尺寸：' + id)
    const markers = axisMark(ref, dimension, occupied, circles, scale)
    occupied.push(...markers.map(positionBounds))
    placed.set(ref.label, markers)
  }
  return spec.datums.flatMap(ref => placed.get(ref.label) ?? [faceMark(ref, entities, occupied, scale)])
}
