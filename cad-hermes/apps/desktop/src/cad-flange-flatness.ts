/** Datum-free flatness on an exposed body edge of the A-A section. */
import type { BalloonBox } from './cad-balloon-contract.ts'
import { textWidth } from './cad-balloon-text.ts'
import type { FlangeRecipe } from './cad-flange.ts'
import { type flangeSection, flangeSectionEntities } from './cad-flange-section.ts'
import { entityBounds } from './cad-sheet-bounds.ts'

type Section = NonNullable<ReturnType<typeof flangeSection>>
type Linear = Extract<ReturnType<typeof flangeSectionEntities>[number], { type: 'linear_dimension' }>
type Point = [number, number]
type Interval = { left: number; right: number }
type FaceEdge = Interval & { targetId: string; edgeIndex: number }
const common = { layer: 'DIMENSIONS', source: 'flange.recipe.flatness.tolerance' } as const

// The loops include RF steps, off-centre cuts and the unbroken side of stopped drills.
function faceEdges(section: Section, faceY: number) {
  const edges: FaceEdge[] = []
  for (const { id, points } of section.regions) {
    for (const [edgeIndex, [x, y]] of points.entries()) {
      const end = points[(edgeIndex + 1) % points.length]
      if (!end || y !== faceY || end[1] !== faceY || Math.abs(end[0] - x) <= 1e-8) continue
      edges.push({ targetId: id, edgeIndex, left: Math.min(x, end[0]), right: Math.max(x, end[0]) })
    }
  }
  return edges.sort((a, b) => a.left - b.left)
}

// Keep the two extension lines separate so the unused space between them stays available.
function dimensionBoxes(item: Linear, scale: number, count: number): BalloonBox[] {
  const { id, start, end, base: [x, y], angle, expected } = item
  const digits = expected.toFixed(8).replace(/0+$/u, '').replace(/\.$/u, '')
  const margin = 8 * scale
  if (angle === 90) {
    const extension = (digits.length * 4 + 2) * scale
    const boxes = [start, end].map(([a, b]) => ({
      left: Math.min(x, a), right: Math.max(x, a), bottom: b, top: b,
    }))
    boxes.push({ left: x - margin, right: x + margin,
      bottom: Math.min(start[1], end[1]) - extension, top: Math.max(start[1], end[1]) + extension })
    return boxes
  }
  const boxes = [start, end].map(([a, b]) => ({
    left: a, right: a, bottom: Math.min(y, b) - 2 * scale, top: Math.max(y, b) + 2 * scale,
  }))
  const prefix = id === 'hole-dimension' ? String(count) + '×Ø' : 'Ø'
  const center = (start[0] + end[0]) / 2
  // Short diameters can put the arrows outside and the text on either side of the row.
  const arrow = 3 * scale
  const overhang = expected < 2 * arrow ? 1.5 : 0.2
  const half = Math.max(expected / 2 + arrow * overhang, textWidth(prefix + digits, 4 * scale) / 2)
  boxes.push({ left: center - half, right: center + half, bottom: y - margin, top: y + margin })
  return boxes
}

function sectionObstacles(recipe: FlangeRecipe, section: Section, scale: number) {
  const boxes: BalloonBox[] = []
  for (const item of flangeSectionEntities(recipe, section)) {
    if (item.type === 'text') {
      const [left, bottom] = item.insert
      boxes.push({ left, bottom, right: left + textWidth(item.text, item.height), top: bottom + item.height })
    }
    if (item.type === 'line' && item.layer === 'CENTER' && item.start[0] === item.end[0]) {
      boxes.push({ left: item.start[0], right: item.end[0], bottom: item.start[1], top: item.end[1] })
    }
    if (item.type === 'angular_dimension') {
      const bounds = entityBounds(item)
      if (!bounds) continue
      const [left, bottom, right, top] = bounds
      const half = textWidth(String(item.expected) + '°', item.height) / 2
      boxes.push({ left: Math.min(left - item.height, item.base[0] - half),
        right: Math.max(right + item.height, item.base[0] + half),
        bottom: bottom - 2 * item.height, top: top + 2 * item.height })
    }
    if (item.type === 'linear_dimension' && item.id !== 'outer-dimension' && item.id !== 'pitch-dimension') {
      boxes.push(...dimensionBoxes(item, scale, recipe.holeCount))
    }
  }
  return boxes
}

// Project both legs and the frame onto the possible arrow positions for one row.
function blockedIntervals(boxes: BalloonBox[], faceY: number, row: number, reach: number, halfHeight: number, gap: number) {
  const blocked: Interval[] = []
  for (const box of boxes) {
    const bottom = box.bottom - gap
    const top = box.top + gap
    const across = bottom <= row + halfHeight && top >= row - halfHeight
    if (!across && (bottom > Math.max(row, faceY) || top < Math.min(row, faceY))) continue
    blocked.push({ left: box.left - gap - (across ? reach : 0), right: box.right + gap })
  }
  return blocked.sort((a, b) => a.left - b.left)
}

function widestOpening(edges: FaceEdge[], blocked: Interval[]) {
  let opening
  let width = 0
  let first = 0
  for (const edge of edges) {
    let left = edge.left
    while ((blocked[first]?.right ?? Infinity) <= left) first++
    for (let i = first; left < edge.right; i++) {
      const box = blocked[i]
      const right = Math.min(edge.right, box?.left ?? edge.right)
      if (right - left > width) {
        width = right - left
        opening = { targetId: edge.targetId, edgeIndex: edge.edgeIndex, x: (left + right) / 2, width }
      }
      if (!box || box.left >= edge.right) break
      left = Math.max(left, box.right)
    }
  }
  return opening
}

function placement(recipe: FlangeRecipe, section: Section, front: boolean, reach: number, height: number) {
  const scale = recipe.outerDiameter / 200
  const faceY = front ? section.frontY : section.backY
  const surface = front ? section.minY : section.maxY
  const sign = front ? -1 : 1
  const edges = faceEdges(section, faceY)
  // The shoulder always points right. Clip the available arrow spans before taking their midpoints.
  const lastX = recipe.outerDiameter / 2 - reach - scale
  const inside = edges.map(edge => ({ ...edge, right: Math.min(edge.right, lastX) }))
    .filter(edge => edge.right > edge.left)
  const boxes = sectionObstacles(recipe, section, scale)
  // Stop above the first group note below A-A and below the end view's cutting marks.
  const limit = front ? 68 : 56
  const clearance = 1.5 * scale
  for (const [spans, gap] of [[inside, clearance], [edges, clearance], [inside, 0], [edges, 0]] as const) {
    if (!spans.length) continue
    let best
    for (let offset = 10; offset <= limit; offset += 2) {
      const row = surface + sign * offset * scale
      const blocked = blockedIntervals(boxes, faceY, row, reach, height / 2, gap)
      const opening = widestOpening(spans, blocked)
      if (!opening) continue
      // Prefer a short leader once the arrow has ample clearance on both sides.
      const score = Math.min(opening.width, 24 * scale) - offset * scale / 8
      if (!best || score > best.score) best = { ...opening, faceY, row, score }
    }
    if (best) return best
  }
  // A very narrow rim may coincide with an extension line. Keep the arrow on real material.
  const rim = widestOpening(inside, []) ?? widestOpening(edges, [])
  if (!rim) throw new Error('A-A 剖面缺少可标注平面度的基体端面。')
  return { ...rim, faceY, row: surface + sign * 10 * scale }
}

/**
 * @param recipe Validated millimetre dimensions and the optional body flatness tolerance.
 * @param section The same A-A material loops used by the drawing manifest.
 * @returns A two-cell frame and its normal leader, or undefined when flatness is absent.
 */
export function flangeFlatness(recipe: FlangeRecipe, section: Section) {
  if (!recipe.flatness) return undefined
  const scale = recipe.outerDiameter / 200
  const value = String(recipe.flatness.tolerance)
  const height = 8 * scale
  const shoulder = 6 * scale
  // The writer caps the text height at 80% of the cell width divided by character count.
  let width = Math.max(16 * scale, value.length * height * 0.65)
  if (recipe.raisedFace?.face === recipe.flatness.face) {
    // The RF height occupies the left rim. Reserve room for the arrow on the right rim
    // while keeping the value legible even if the entire frame cannot fit there.
    const rim = (recipe.outerDiameter - recipe.raisedFace.diameter) / 2
    const available = rim - shoulder - height - 6 * scale
    width = Math.min(width, Math.max(16 * scale, value.length * height * 0.4, available))
  }
  const reach = shoulder + height + width
  const { targetId, edgeIndex, x, faceY, row } = placement(recipe, section, recipe.flatness.face === 'front', reach, height)
  const cells: [{ symbol: 'flatness'; width: number }, { value: string; width: number }] =
    [{ symbol: 'flatness', width: height }, { value, width }]
  const insert: Point = [x + shoulder, row - height / 2]
  const point: Point = [x, faceY]
  const base: Point = [x, row]
  const frame = { ...common, id: 'flatness-dimension', type: 'feature_control_frame', insert, height, cells } as const
  const leader = {
    ...common, id: 'flatness-leader', type: 'leader', annotationId: frame.id,
    targetId, edgeIndex, point, base, height: 4 * scale,
  } as const
  return { frame, leader }
}
