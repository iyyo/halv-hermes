/** Longitudinal thread projection and a 1:1 axial section at the same shaft end. */
import type { StemDetailContext, StemDetail } from './cad-stem-detail.ts'

type Thread = NonNullable<StemDetailContext['segment']['thread']>
type Point = [number, number]
type Project = (depth: number, radial: number) => Point
type Entity = StemDetail['main'][number]
type Dimension = StemDetail['dimensions'][number]

function line(id: string, layer: 'CENTER' | 'THREAD' | 'HIDDEN' | 'OUTLINE' | 'SECTION', start: Point, end: Point): Entity {
  return { id, type: 'line', layer, start, end }
}

// The drill cylinder ends at drillDepth. Only a pointed drill extends beyond that station.
function cavity(thread: Thread, at: Project): Point[] {
  if (thread.kind !== 'internal') return []
  const { drillDiameter, drillDepth, tipDepth } = thread
  const radius = drillDiameter / 2
  const points = [at(0, radius), at(drillDepth, radius)]
  if (tipDepth > 0) points.push(at(drillDepth + tipDepth, 0))
  points.push(at(drillDepth, -radius), at(0, -radius))
  return points
}

function threadLines(thread: Thread, at: Project, section: boolean): Entity[] {
  const { length, diameter } = thread
  const internal = thread.kind === 'internal'
  const hidden = internal && !section
  const suffix = section ? '-cut' : ''
  const root = (internal ? diameter : thread.rootDiameter) / 2
  const lines: Entity[] = []
  for (const sign of [1, -1]) {
    const side = (sign > 0 ? 'top' : 'bottom') + suffix
    const end = at(length, sign * root)
    lines.push(line('root-' + side, hidden ? 'HIDDEN' : 'THREAD', at(0, sign * root), end))
    if (internal) {
      // Stop at the bore wall. There is no transverse edge across the open cavity.
      lines.push(line('limit-' + side, hidden ? 'HIDDEN' : 'SECTION', end, at(length, sign * thread.drillDiameter / 2)))
    }
  }
  if (!internal) {
    lines.push(line('limit' + suffix, section ? 'SECTION' : 'OUTLINE', at(length, -diameter / 2), at(length, diameter / 2)))
  }
  return lines
}

function measurements(thread: Thread, at: Project, radius: number, span: number, gap: number): Dimension[] {
  function diameter(parameter: string, name: string, size: number, depth: number, offset: number): Dimension {
    return {
      parameter, name, nominal: size, start: at(depth, -size / 2), end: at(depth, size / 2),
      base: at(offset, 0), angle: 90,
    }
  }
  const { length } = thread
  const dimensions: Dimension[] = [
    diameter('diameter', '螺纹公称直径', thread.diameter, 0, -gap),
    {
      parameter: 'length', name: thread.kind === 'internal' ? '有效螺纹深度' : '有效螺纹长度', nominal: length,
      start: at(0, thread.diameter / 2), end: at(length, thread.diameter / 2),
      base: at(length / 2, radius + gap), angle: 0,
    },
  ]
  if (thread.kind === 'external') {
    dimensions.push(diameter('rootDiameter', '外螺纹小径', thread.rootDiameter, length, span + gap))
    return dimensions
  }
  const { drillDiameter, drillDepth, tipDepth } = thread
  const heel = at(drillDepth, -drillDiameter / 2)
  dimensions.push(
    diameter('drillDiameter', '底孔直径', drillDiameter, drillDepth, span + gap),
    {
      parameter: 'drillDepth', name: '底孔圆柱深度', nominal: drillDepth,
      start: at(0, -drillDiameter / 2), end: heel, base: at(drillDepth / 2, -radius - gap), angle: 0,
    },
  )
  if (tipDepth > 0) dimensions.push({
    parameter: 'tipDepth', name: '钻尖深度', nominal: tipDepth,
    start: heel, end: at(drillDepth + tipDepth, 0), base: at(drillDepth + tipDepth / 2, -radius - 2 * gap), angle: 0,
  })
  return dimensions
}

/**
 * Draw a validated terminal thread. Depth is measured inwards from the physical end in both views.
 * @param ctx Segment, machining end and the centre allocated to its local section.
 * @returns Supplemental main lines, the section material and its editable measurements.
 */
export function stemThreadDetail(ctx: StemDetailContext): StemDetail {
  const { segment, left, cx, cy, gap } = ctx
  const { thread, radius } = segment
  if (!thread) return { main: [], detail: [], dimensions: [], notes: [] }
  const direction = left ? 1 : -1
  const face = left ? segment.start : segment.end
  const mainPoint: Project = (depth, radial) => [face + direction * depth, radial]
  const main = threadLines(thread, mainPoint, false)
  const notes: string[] = []
  if (thread.kind === 'internal') {
    main.push({ id: 'drill', type: 'polyline', layer: 'HIDDEN', points: cavity(thread, mainPoint), closed: false })
    notes.push(thread.tipDepth === 0 ? '底孔平底，钻尖深 0 mm。' : '底孔深度按完整圆柱段标注，钻尖深度另计。')
  }

  const reach = thread.kind === 'internal' ? thread.drillDepth + thread.tipDepth : thread.length
  const span = Math.min(segment.length, reach + gap)
  const at: Project = (depth, radial) => [cx + direction * (depth - span / 2), cy + radial]
  // The break stays in unmachined stock even if only a very short land remains beyond the drill tip.
  const step = Math.min(gap / 6, radius / 4, (span - reach) / 3)
  const stop = span - step
  const points = [
    at(0, -radius), at(stop, -radius), at(stop, -2 * step), at(stop - step, -step / 2),
    at(span, step / 2), at(stop, 2 * step), at(stop, radius), at(0, radius),
    ...cavity(thread, at),
  ]
  if (!left) points.reverse()
  const detail: Entity[] = [
    { id: 'material', type: 'hatch', layer: 'HATCH', points },
    { id: 'section', type: 'polyline', layer: 'SECTION', closed: true, points },
    ...threadLines(thread, at, true),
    line('axis', 'CENTER', at(-gap / 3, 0), at(span + gap / 3, 0)),
  ]
  return { main, detail, dimensions: measurements(thread, at, radius, span, gap), notes }
}
