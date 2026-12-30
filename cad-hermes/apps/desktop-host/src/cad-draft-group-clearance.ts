/** Compare maximum hole envelopes across patterns and actual openings at the raised face. */
import type { Counterbore } from './cad-draft-counterbore.ts'
import type { Countersink } from './cad-draft-countersink.ts'
import type { RaisedFace } from './cad-draft-raised-face.ts'
import type { FlangeSection } from './cad-draft-section.ts'
import { taperOpenings, taperPinSchema, type TaperPin } from './cad-draft-taper-pin.ts'

interface Pattern {
  id?: string
  holeCount?: number
  holeDiameter?: number
  pitchDiameter?: number | undefined
  startAngleDegrees?: number | undefined
  counterbore?: Partial<Counterbore> | null | undefined
  countersink?: Partial<Countersink> | null | undefined
  taperPin?: Partial<TaperPin> | null | undefined
}

/** Saved first pattern and dimensions shared by all bolt circles. */
export interface FlangeGeometry extends Pattern {
  thickness?: number | undefined
  outerDiameter?: number | undefined
  boreDiameter?: number | undefined
  raisedFace?: Partial<RaisedFace> | null | undefined
}

interface Circle {
  count: number
  pitch: number
  angle: number
  label: string
  front: number
  back: number
  envelope: number
  pattern: Pattern
}

function circle(pattern: Pattern, index: number, thickness: number): Circle | undefined {
  const { holeCount, pitchDiameter, startAngleDegrees, holeDiameter } = pattern
  if (!holeCount || !pitchDiameter || startAngleDegrees === undefined || !holeDiameter) return
  const label = index === 0 ? '第一组' : pattern.id
  if (!label) return
  let front = holeDiameter
  let back = holeDiameter
  if (pattern.taperPin) {
    const pin = taperPinSchema.safeParse(pattern.taperPin)
    if (!pin.success) return
    const { large, small } = taperOpenings(pin.data, holeDiameter, thickness)
    front = pin.data.face === 'front' ? large : small
    back = pin.data.face === 'back' ? large : small
  }
  const envelope = Math.max(front, back, pattern.counterbore?.diameter ?? 0, pattern.countersink?.diameter ?? 0)
  return { pattern, label, count: holeCount, pitch: pitchDiameter, angle: startAngleDegrees, front, back, envelope }
}

// Numbering direction changes the order, while the relative angles repeat every 360 / lcm(counts).
function twiceNearestDistance(a: Circle, b: Circle) {
  let x = a.count
  let y = b.count
  while (y) [x, y] = [y, x % y]
  const step = 360 * x / (a.count * b.count)
  const delta = a.angle - b.angle
  const nearest = delta - Math.round(delta / step) * step
  return Math.hypot(a.pitch - b.pitch, 2 * Math.sqrt(a.pitch * b.pitch) * Math.sin(nearest * Math.PI / 360))
}

/**
 * @param body - Common thickness and limiting diameters.
 * @param patterns - First group followed by the complete additional groups.
 * @returns The first interference involving a taper pin, including tangency.
 */
export function taperClearance(body: FlangeGeometry, patterns: Pattern[]) {
  const { thickness, outerDiameter, boreDiameter, raisedFace } = body
  if (!thickness || patterns.length < 2 || !patterns.some(group => group.taperPin)) return
  const circles = patterns.map((item, index) => circle(item, index, thickness))
  for (const [index, pin] of circles.entries()) {
    if (!pin?.pattern.taperPin) continue
    const large = pin.envelope
    if (outerDiameter && pin.pitch + large >= outerDiameter) return pin.label + ' 锥销孔大端与法兰外缘干涉'
    if (boreDiameter !== undefined && pin.pitch - large <= boreDiameter) return pin.label + ' 锥销孔大端与中心孔干涉'
    if (pin.count > 1 && pin.pitch * Math.sin(Math.PI / pin.count) <= large) return pin.label + ' 锥销孔大端与同组相邻孔干涉'
    if (raisedFace?.diameter && raisedFace.face) {
      const opening = raisedFace.face === 'front' ? pin.front : pin.back
      if (raisedFace.diameter + opening >= pin.pitch) return pin.label + ' 锥销孔与凸台工作面干涉'
    }
    for (const [otherIndex, other] of circles.entries()) {
      if (!other || other === pin || (other.pattern.taperPin && otherIndex < index)) continue
      const tolerance = 16 * Number.EPSILON * Math.max(pin.pitch, other.pitch)
      const limit = pin.envelope + other.envelope + tolerance
      if (Math.abs(pin.pitch - other.pitch) > limit) continue
      if (twiceNearestDistance(pin, other) <= limit) return pin.label + ' 锥销孔与' + other.label + '孔组干涉'
    }
  }
}

/** @param request - A feature edit, including any clarification. @returns Clearance after replacing the selected operation. */
export function revisionClearance(request: FlangeSection) {
  const revision = request.revision
  if (!revision?.geometry || !revision.additionalGroups) return
  const { geometry, targetId, additionalGroups } = revision
  const body = { ...geometry, thickness: request.thickness }
  if (request.raisedFace) body.raisedFace = request.raisedFace
  const patterns: Pattern[] = [geometry, ...additionalGroups]
  if (!request.raisedFace) {
    const index = targetId ? patterns.findIndex(group => group.id === targetId) : 0
    const prior = patterns[index]
    if (!prior) return
    const { taperPin, counterbore, countersink } = request
    patterns[index] = { ...prior, taperPin, counterbore, countersink }
  }
  return taperClearance(body, patterns)
}
