/** Hole-pattern position in the end view, with datum features taken from the same drawing. */
import { boxDistanceSquared, overlaps } from './cad-balloon-collision.ts'
import type { BalloonBox, BalloonPoint as Point } from './cad-balloon-contract.ts'
import {
  angularDimensionGeometry, dimensionGeometry, frameLeaderGeometry, noteLabel, textObstacle,
} from './cad-balloon-geometry.ts'
import { leaderHitsBox, leadersCross } from './cad-balloon-leader-geometry.ts'
import { textWidth } from './cad-balloon-text.ts'
import { drawingEntity, type DrawingEntity } from './cad-drawing-entity.ts'
import { flangeInstanceId, type FlangeRecipe } from './cad-flange.ts'
import { type FlangePosition, positionGroup, positionSource } from './cad-flange-position.ts'
import { positionBounds, positionDatums } from './cad-flange-position-datums.ts'

type Projection = { id?: string | undefined; type: string }
type Linear = Extract<DrawingEntity, { type: 'linear_dimension' }>
type Hole = { id: string; center: Point; radius: number }
type Route = { targetId: string; point: Point; base: Point }
const common = { layer: 'DIMENSIONS', source: positionSource } as const

function dimensionFootprint(item: Linear, recipe: FlangeRecipe, scale: number) {
  const id = item.id ?? ''
  const group = id.match(/^(g\d+)-/u)?.[1] ?? 'g1'
  const name = id.replace(/^g\d+-/u, '')
  const digits = item.expected?.toFixed(8).replace(/0+$/u, '').replace(/\.$/u, '') ?? ''
  let prefix = 'Ø'
  if (name === 'pitch-dimension') prefix = 'PCD Ø'
  if (name === 'hole-dimension') prefix = String(positionGroup(recipe, group)?.holeCount) + '×Ø'
  if (name === 'thickness-dimension' || /-(height|depth)-dimension$/u.test(name)) prefix = ''
  return dimensionGeometry({ ...item, id: name }, {
    scale, stem: false, details: false, text: prefix + digits, anchor: undefined,
  })
}

// Use individual dimension strokes, so a rotated extension does not block its entire bounding rectangle.
function annotationBoxes(entities: DrawingEntity[], recipe: FlangeRecipe, scale: number) {
  const boxes: BalloonBox[] = []
  const strokes: BalloonBox[] = []
  const flatness = entities.find(item => item.id === 'flatness-dimension')
  for (const item of entities) {
    if (item.type === 'linear_dimension' || item.type === 'angular_dimension') {
      const geometry = item.type === 'linear_dimension'
        ? dimensionFootprint(item, recipe, scale)
        : angularDimensionGeometry(item, undefined)
      strokes.push(...geometry.obstacles)
      boxes.push(textObstacle(geometry.label))
    } else if (item.type === 'text') {
      boxes.push(textObstacle(noteLabel(item)))
    } else if (item.type === 'leader' && flatness?.type === 'feature_control_frame') {
      boxes.push(...frameLeaderGeometry(item, flatness).obstacles)
    } else if (item.type === 'feature_control_frame' || item.layer === 'CUT' ||
        (item.type === 'line' && item.layer === 'CENTER' && item.id?.includes('section-axis'))) {
      boxes.push(positionBounds(item))
    }
  }
  return { boxes, strokes }
}

function controlledHoles(entities: DrawingEntity[], groupId: string, count: number) {
  const circles = new Map(entities.filter(item => item.type === 'circle').map(item => [item.id, item]))
  const prefix = groupId === 'g1' ? '' : groupId + '-'
  const holes: Hole[] = []
  for (let index = 0; index < count; index++) {
    const id = prefix + flangeInstanceId(index, count)
    const circle = circles.get(id)
    if (!circle) throw new Error('位置度缺少受控孔圆：' + id)
    holes.push({ id, center: circle.center, radius: circle.radius })
  }
  return holes
}

function frameCells(spec: FlangePosition, height: number) {
  const value = 'Ø' + String(spec.tolerance)
  const cells: [{ symbol: 'position'; width: number }, { value: string; width: number },
    ...{ datum: string; width: number }[]] = [
    { symbol: 'position', width: height },
    { value, width: Math.max(2 * height, value.length * height * 0.65) },
  ]
  for (const { label } of spec.datums) {
    cells.push({ datum: label, width: Math.max(height, label.length * height * 0.65) })
  }
  return cells
}

function radialLeader(hole: Hole, base: Point, scale: number): Route | undefined {
  const { center, radius, id } = hole
  const dx = base[0] - center[0]
  const dy = base[1] - center[1]
  const distance = Math.hypot(dx, dy)
  // A hole leader must leave the pattern on its own side of the part.
  if (dx * center[0] + dy * center[1] < 0) return
  if (distance < radius + 5 * scale || Math.abs(dy) < distance * 0.25) return
  const point: Point = [center[0] + dx * radius / distance, center[1] + dy * radius / distance]
  return { point, base, targetId: id }
}

function placement(holes: Hole[], entities: DrawingEntity[], annotations: ReturnType<typeof annotationBoxes>,
  width: number, scale: number) {
  const { boxes, strokes } = annotations
  const obstacles = [...boxes, ...strokes]
  const axes = entities.filter(item => item.type === 'line')
    .filter(item => item.id === 'cut-axis' || item.id === 'end-cross-axis')
  const circles = entities.filter(item => item.type === 'circle')
    .filter(item => item.layer !== 'CENTER' && item.id !== 'outer')
    .map(item => ({ center: item.center, box: positionBounds(item) }))
  const origin: Point = [0, 0]
  let best: { route: Route; score: number } | undefined
  // Search both sides of the cutting marks and the open strips above and below the end view.
  // For dense patterns a bounded sample still spans the full pitch circle.
  const step = Math.ceil(holes.length / 24)
  const candidates = holes.filter((_, index) => index % step === 0)
  for (let row = -132; row <= 188; row += 10) {
    for (let column = -180; column <= 180; column += 12) {
      const base: Point = [column * scale, row * scale]
      const [x, y] = base
      const frame = { left: x + 5 * scale, right: x + 7 * scale + width, bottom: y - 5 * scale, top: y + 11 * scale }
      const bounds = { ...frame, left: x - scale }
      if (boxDistanceSquared(origin, bounds) < (107 * scale) ** 2 || obstacles.some(box => overlaps(bounds, box))) continue
      const overhang = Math.max(0, column + width / scale - 140, -140 - column) + Math.max(0, row - 140)
      for (const hole of candidates) {
        const route = radialLeader(hole, base, scale)
        if (!route || leaderHitsBox(route.point, base, frame)) continue
        const { point } = route
        let score = Math.hypot(x - point[0], y - point[1]) / scale + overhang * 0.3
        if (best && best.score <= score) continue
        // Coincident PCD extensions are one crossing. A short exit may cross them, never place a frame on them.
        if (strokes.some(box => leaderHitsBox(point, base, box))) score += 24
        if (boxes.some(box => leaderHitsBox(point, base, box))) score += 300
        if (best && best.score <= score) continue
        for (const line of axes) {
          if (leadersCross(point, base, line.start, line.end)) score += 30
        }
        for (const circle of circles) {
          if (circle.center[0] === hole.center[0] && circle.center[1] === hole.center[1]) continue
          if (leaderHitsBox(point, base, circle.box)) score += 80
        }
        if (!best || score < best.score) best = { route, score }
      }
    }
  }
  if (!best) throw new Error('端视图缺少放置位置度公差框的空间。')
  return best.route
}

/**
 * @param recipe Validated flange and explicitly ordered datum references.
 * @param projections End, A-A, flatness and group views before the direction diagrams.
 * @returns The single frame, its hole leader, group note and attached datum geometry.
 */
export function flangePositionGeometry(recipe: FlangeRecipe, projections: readonly Projection[]) {
  const spec = recipe.position
  if (!spec) return []
  const group = positionGroup(recipe, spec.groupId)
  if (!group) throw new Error('位置度受控孔组不存在。')
  const entities = projections.filter(item => item.type !== 'hatch').map(item => drawingEntity.parse(item))
  const holes = controlledHoles(entities, spec.groupId, group.holeCount)
  const scale = recipe.outerDiameter / 200
  const annotations = annotationBoxes(entities, recipe, scale)
  const datums = positionDatums(spec, entities, [...annotations.boxes, ...annotations.strokes], scale)
  annotations.boxes.push(...datums.map(positionBounds))
  const height = 8 * scale
  const cells = frameCells(spec, height)
  const text = spec.groupId.toUpperCase() + '  ' + String(group.holeCount) + ' 孔'
  const width = Math.max(textWidth(text, 4 * scale), cells.reduce((sum, cell) => sum + cell.width, 0))
  const { targetId, point, base } = placement(holes, entities, annotations, width, scale)
  const insert: Point = [base[0] + 6 * scale, base[1] - height / 2]
  const note: Point = [insert[0], base[1] + 6 * scale]
  const frame = { ...common, id: 'position-dimension', type: 'feature_control_frame', insert, height, cells } as const
  const leader = {
    ...common, id: 'position-leader', type: 'leader', annotationId: frame.id, targetId, point, base, height: 4 * scale,
  } as const
  const label = {
    id: 'position-group-note', type: 'text', insert: note, height: 4 * scale, text, layer: 'NOTES', source: positionSource,
  } as const
  return [frame, leader, label, ...datums]
}
