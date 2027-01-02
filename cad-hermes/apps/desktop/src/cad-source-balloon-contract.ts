import { z } from 'zod'
import { boxDistanceSquared, hitsCircle } from './cad-balloon-collision.ts'
import { leaderHitsBox, leadersCross } from './cad-balloon-leader-geometry.ts'
import { partEvidence } from './cad-precision-connection-contract.ts'
import { distinctPoints, positionGroups, sourceInspection, sourcePoint as point, sourcePointCount, sourcePointLimit } from './cad-source-inspection.ts'

const ratio = z.number().min(0).max(1)
export const sourceFileName = /\.(?:pdf|dwg|dxf|png|jpe?g)$/iu
const sourcePhoto = z.strictObject({
  originalWidth: z.int().positive(), originalHeight: z.int().positive(),
  orientation: z.int().min(1).max(8), deskew: z.number().min(-90).max(90),
})
const label = z.string().trim().min(1).max(160).regex(/^[^\p{Cc}]+$/u)
const textBounds = z.strictObject({ left: ratio, top: ratio, right: ratio, bottom: ratio })
  .refine(box => box.left < box.right && box.top < box.bottom)
export const sourceCandidate = point.extend({ text: label, bounds: textBounds.optional() })
// Freeze recognized regions with the draft. OCR results may vary with the installed language pack.
export const sourceScan = z.strictObject({
  items: z.array(sourceCandidate.required({ bounds: true })).max(200),
  sideways: z.boolean(), incomplete: z.boolean(),
})
export const sourceImage = z.object({
  data: z.string().min(1).max(8 * 1024 * 1024).regex(/^iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/u),
  width: z.int().positive().max(2400), height: z.int().positive().max(2400),
})
const serial = z.int().positive().max(9999)
const sourceEntry = point.extend({
  text: label,
  original: label.nullable(), center: point.optional(), checked: z.boolean(),
  serial: serial.optional(),
})
const reference = sourceEntry.extend({ serial })
export const sourceMarks = z.array(sourceEntry.extend({
  inspection: sourceInspection.optional(),
  references: z.array(reference).max(199).optional(),
})).max(200).refine((marks) => {
  const seen = new Set<number>()
  for (const [index, mark] of marks.entries()) {
    const number = mark.serial ?? index + 1
    if (seen.has(number)) return false
    seen.add(number)
    for (const ref of mark.references ?? []) {
      if (seen.has(ref.serial) || !sameReading(mark.text, ref.text)) return false
      seen.add(ref.serial)
    }
  }
  return seen.size <= 200
}, '请核对重复编号和关联读数。')
  .refine(marks => marks.every(mark => !mark.inspection || mark.checked), '请核对设置了测点的尺寸读数。')
  .refine(marks => sourcePointCount(marks) <= sourcePointLimit, '当前页测点总数超限。')
export const sourceDraft = z.strictObject({
  revision: z.int().nonnegative(), marks: sourceMarks,
  lastNumber: serial.optional(), scan: sourceScan.optional(),
})
export const sourcePage = sourceDraft.extend({
  page: z.int().positive(), pages: z.int().positive(), image: sourceImage,
  photo: sourcePhoto.optional(),
  partEvidence: partEvidence.optional(),
  method: z.enum(['text', 'stroke', 'cad', 'scan']), incomplete: z.boolean(),
  sideways: z.boolean().default(false),
  suggestions: sourceMarks.optional(),
  readings: z.array(point.extend({ bounds: textBounds })).max(200).optional(),
  holeRings: z.array(z.array(point).min(3).max(64).refine(distinctPoints)).max(32).optional(),
  positionGroups: positionGroups.optional(),
  overrides: z.array(point.extend({ handle: label, expected: z.number(), shown: z.number() })).max(200).optional(),
  ink: z.string().length(256 * 256).regex(/^[01]+$/u).optional(),
})
export type SourceMark = z.infer<typeof sourceMarks>[number]
export type SourcePage = z.infer<typeof sourcePage>
export type SourcePoint = z.infer<typeof point>
export type SourceUpload = { id: string; name: string; precisionJobId?: string }

/** A hand-placed mark may sit anywhere inside the printed reading recovered by OCR. */
export function insideReading({ x, y }: SourcePoint, bounds: z.infer<typeof textBounds>) {
  return bounds.left <= x && x <= bounds.right && bounds.top <= y && y <= bounds.bottom
}

/** The previous format assigned the displayed number from the original array index. */
export function sourceNumber(mark: SourceMark, index: number) {
  return String(mark.serial ?? index + 1).padStart(2, '0')
}

export function issuedNumber(marks: SourceMark[], previous = 0) {
  let highest = previous
  for (const [index, mark] of marks.entries()) {
    highest = Math.max(highest, mark.serial ?? index + 1)
    for (const ref of mark.references ?? []) highest = Math.max(highest, ref.serial)
  }
  return highest
}

/**
 * @param left Current reading on the page.
 * @param right Reading proposed for manual review on the same page.
 * @returns Whether the readings can be linked after review. Qualified values require exact text.
 */
export function sameReading(left: string, right: string) {
  const first = left.trim()
  const second = right.trim()
  if (!first || !second) return false
  if (first === second) return true

  function dimensionKey(reading: string) {
    const text = reading
      .replace(/[∅⌀Φφϕø]/gu, 'Ø')
      .replace(/[−–－]/gu, '-')
      .replace(/／/gu, '/')
      .replace(/：/gu, ':')
    const parts = /^(.*?)(\d+(?:\.\d+)?)$/u.exec(text)
    if (!parts?.[2]) return
    const prefix = parts[1] ?? ''
    const raw = parts[2]
    const value = raw.includes('.') ? raw.replace(/0+$/u, '').replace(/\.$/u, '') : raw
    if (/^(?:Ø\s*)?$/u.test(prefix)) return value

    const column = /^([Dd][123]?|L[12]?|H|b|f)(?:\s*[:=]\s*|\s+)$/u.exec(prefix)
    if (column?.[1]) return column[1] + ' ' + value
    if (!/[1-9]/u.test(value)) return
    if (/^(?:D1\s*\/\s*)?PCD\s*[:=]?\s*Ø?\s*$/iu.test(prefix)) return 'PCD ' + value

    // A count and separator alone can also describe a range or a product.
    const group = /^(?:(Z\s*[-×x]\s*Ø?d)(?:\s*[:=]\s*|\s+))?([1-9]\d{0,2})\s*[-×x]\s*(Ø\s*)?$/iu.exec(prefix)
    if (group?.[2] && (group[1] || group[3]) && Number(group[2]) <= 200) return group[2] + '×Ø' + value
  }

  const key = dimensionKey(first)
  return key !== undefined && key === dimensionKey(second)
}

type Pixel = { x: number; y: number }
const distance = (a: Pixel, b: Pixel) => Math.hypot(a.x - b.x, a.y - b.y)
const directions = [[-1, 0], [0, 1], [1, 0], [0, -1], [-1, 1], [1, -1], [1, 1], [-1, -1],
  [-.5, 1], [.5, 1], [-.5, -1], [.5, -1], [-1, .5], [1, .5], [-1, -.5], [1, -.5],
  [-.125, 1], [.125, 1], [-.125, -1], [.125, -1], [-1, .125], [1, .125], [-1, -.125], [1, -.125]] as const

function leader(anchor: Pixel, center: Pixel) {
  const start: [number, number] = [anchor.x, anchor.y]
  const end: [number, number] = [center.x, center.y]
  return { start, center: end }
}

function crosses(a: ReturnType<typeof leader>, b: ReturnType<typeof leader>, radius: number) {
  return hitsCircle(a, b.center, radius) || hitsCircle(b, a.center, radius) ||
    leadersCross(a.start, a.center, b.start, b.center)
}

type LayoutInput = Pick<SourcePage, 'marks' | 'image' | 'sideways' | 'ink' | 'readings'>

/**
 * @param input Page geometry and marks shared by rendering and export.
 * @returns Layout with unique zero-based conflict indices in row order and the first index, or -1.
 */
export function sourceLayout({ image, marks, sideways, ink, readings = [] }: LayoutInput) {
  const width = sideways ? image.height : image.width
  const height = sideways ? image.width : image.height
  const transform = sideways ? `translate(0 ${height}) rotate(-90)` : ''
  const pixel = ({ x, y }: SourcePoint) => sideways
    ? { x: y * width, y: (1 - x) * height } : { x: x * width, y: y * height }
  const original = ({ x, y }: Pixel) => sideways
    ? { x: 1 - y / height, y: x / width } : { x: x / width, y: y / height }
  const radius = Math.min(width, height) / 66
  const maxDotRadius = Math.min(3, radius * .13)
  // The collision helpers call the lower numeric Y "bottom". The image origin is at the top left.
  const boxes = readings.map(({ bounds }) => {
    const a = pixel({ x: bounds.left, y: bounds.top })
    const b = pixel({ x: bounds.right, y: bounds.bottom })
    // A small table in a multi-view DWG can have just a few pixels between text and cell border.
    const shortSide = Math.min(Math.abs(a.x - b.x), Math.abs(a.y - b.y))
    const dotRadius = Math.min(maxDotRadius, Math.max(1, shortSide * .2))
    const gap = dotRadius + 1
    return {
      dotRadius, gap,
      left: Math.min(a.x, b.x) - gap, right: Math.max(a.x, b.x) + gap,
      bottom: Math.min(a.y, b.y) - gap, top: Math.max(a.y, b.y) + gap,
    }
  })
  // Look up the original glyphs by their saved origin, even after renumbering, edits or merges.
  const measured = marks.map((row) => {
    const box = boxes[readings.findIndex(item => (item.x === row.x && item.y === row.y) ||
      (row.original === null && insideReading(row, item.bounds)))]
    const anchor = box ? { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 } : pixel(row)
    return { row, box, anchor }
  })
  const anchors = measured.map(item => item.anchor)
  const occupied = measured.map(({ row, anchor }) => row.center && leader(anchor, pixel(row.center)))
  function tipFor(index: number, center: Pixel) {
    const item = measured[index]
    if (!item) throw new RangeError('原图标注已变化，请重新选择气泡。')
    const { anchor, box } = item
    const dx = center.x - anchor.x
    const dy = center.y - anchor.y
    const inset = box ? Math.min(1, (box.right - anchor.x) / Math.abs(dx), (box.top - anchor.y) / Math.abs(dy))
      : Math.min(.5, radius * .74 / Math.max(1, distance(center, anchor)))
    return { x: anchor.x + dx * inset, y: anchor.y + dy * inset }
  }
  function coversReading(index: number, segment: ReturnType<typeof leader>) {
    return boxes.some(box => boxDistanceSquared(segment.center, box) <= radius ** 2 ||
      (box !== measured[index]?.box && leaderHitsBox(segment.start, segment.center, box)))
  }
  function inkUnder(center: Pixel) {
    if (!ink) return 0
    const left = Math.floor((center.x - radius) * 256 / width)
    const right = Math.ceil((center.x + radius) * 256 / width)
    const top = Math.floor((center.y - radius) * 256 / height)
    const bottom = Math.ceil((center.y + radius) * 256 / height)
    let count = 0
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        if (ink[y * 256 + x] === '1') count++
      }
    }
    return count
  }
  // A white cell inside a parts list can still require crossing several rows of text.
  function leaderCost(anchor: Pixel, center: Pixel) {
    const length = distance(anchor, center)
    let cost = length / (2 * radius)
    if (!ink) return cost
    for (let offset = radius * .75; offset < length - radius; offset += radius / 4) {
      const x = anchor.x + (center.x - anchor.x) * offset / length
      const y = anchor.y + (center.y - anchor.y) * offset / length
      if (ink[Math.floor(y * 256 / height) * 256 + Math.floor(x * 256 / width)] === '1') cost += .5
    }
    return cost
  }
  // A small header can fit between the tip and the first regular ink sample.
  // Require a filled 3×3 patch outside the reading itself to discount thin rules.
  function crossesDenseInk(index: number, center: Pixel) {
    const box = measured[index]?.box
    if (!ink || !box) return false
    const tip = tipFor(index, center)
    const length = distance(tip, center)
    const cellWidth = width / 256
    const cellHeight = height / 256
    for (let offset = 0; offset < length - radius; offset += radius / 4) {
      const x = Math.floor((tip.x + (center.x - tip.x) * offset / length) / cellWidth)
      const y = Math.floor((tip.y + (center.y - tip.y) * offset / length) / cellHeight)
      if (x < 1 || x > 254 || y < 1 || y > 254) continue
      if ((x + 2) * cellWidth > box.left + box.gap && (x - 1) * cellWidth < box.right - box.gap &&
          (y + 2) * cellHeight > box.bottom + box.gap && (y - 1) * cellHeight < box.top - box.gap) continue
      const left = y * 256 + x - 1
      if (ink.startsWith('111', left) && ink.startsWith('111', left - 256) && ink.startsWith('111', left + 256)) return true
    }
    return false
  }
  // Two 3 px SVG outlines need one extra pixel of clear space to stay distinct.
  function tightSpacing(index: number, center: Pixel) {
    return occupied.some((mark, other) => mark && other !== index &&
      Math.hypot(mark.center[0] - center.x, mark.center[1] - center.y) < 2 * radius + 4)
  }
  function place(anchor: Pixel, index: number, previous?: Pixel) {
    // Try short, perpendicular leaders first for dense dimension tables.
    const horizontal = anchors.some(other => other !== anchor && Math.abs(other.y - anchor.y) < radius * .5 &&
      Math.abs(other.x - anchor.x) < radius * 6)
    let best = previous ?? anchor
    let score = Infinity
    for (const scale of [2.5, 4.8, 7.1, 9.4, 11.7]) {
      for (const [dx, dy] of directions) {
        const x = anchor.x + (horizontal ? dy : dx) * radius * scale
        const y = anchor.y + (horizontal ? -dx : dy) * radius * scale
        if (x < radius || x > width - radius || y < radius || y > height - radius) continue
        const center = { x, y }
        const segment = leader(anchor, center)
        if (coversReading(index, segment) ||
          occupied.some((mark, other) => mark && other !== index &&
            (Math.hypot(mark.center[0] - x, mark.center[1] - y) < 2.12 * radius || crosses(segment, mark, radius))) ||
            anchors.some(point => distance(point, center) < 1.65 * radius)) continue
        let cost = inkUnder(center) * 3 + leaderCost(anchor, center)
        if (previous && tightSpacing(index, center)) cost += 2
        if (previous && crossesDenseInk(index, center)) cost += 3
        if (cost < score) {
          score = cost
          best = center
        }
      }
      if (score <= scale / 2 + .01) break
    }
    occupied[index] = leader(anchor, best)
    return best
  }
  const rows = measured.map(({ row, anchor, box }, index) => {
    const center = row.center ? pixel(row.center) : place(anchor, index)
    const tip = tipFor(index, center)
    return { anchor, center, tip, dotRadius: box?.dotRadius ?? maxDotRadius, number: sourceNumber(row, index), row }
  })
  // Reserve all other placements before retrying a crowded circle or leader.
  for (const [index, item] of rows.entries()) {
    if (item.row.center || (!tightSpacing(index, item.center) && !crossesDenseInk(index, item.center))) continue
    item.center = place(item.anchor, index, item.center)
    item.tip = tipFor(index, item.center)
  }
  const checks = rows.map(({ center, anchor }, index) => {
    const segment = leader(anchor, center)
    const blocked = center.x < radius || width - center.x < radius || center.y < radius || height - center.y < radius ||
      distance(center, anchor) <= radius || coversReading(index, segment)
    return { center, anchor, segment, blocked }
  })
  // Compare each row with its predecessors, including rows already blocked by the frame or text.
  for (const current of checks) {
    for (const other of checks) {
      if (other === current) break
      if (distance(current.center, other.center) < 2 * radius ||
        distance(current.center, other.anchor) < radius || distance(other.center, current.anchor) < radius ||
        crosses(current.segment, other.segment, radius)) {
        current.blocked = true
        other.blocked = true
      }
    }
  }
  const conflicts = checks.flatMap(({ blocked }, index) => blocked ? [index] : [])
  const conflict = conflicts[0] ?? -1
  return { rows, radius, conflict, conflicts, width, height, transform, pixel, original, tipFor }
}
