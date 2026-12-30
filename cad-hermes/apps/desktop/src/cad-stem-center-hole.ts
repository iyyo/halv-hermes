/** Type B centre hole. Both views use inward distances from the physical end face. */
import type { StemDetail, StemDetailContext, StemDetailDimension, StemPoint } from './cad-stem-detail.ts'
import type { StemCenterHole } from './cad-stem-features.ts'

type Project = (depth: number, radial: number) => StemPoint

function bore(hole: StemCenterHole, seatStart: number, cylinderStart: number, at: Project): StemPoint[] {
  const { outerDiameter, seatDiameter, diameter, depth, tipDepth } = hole
  return [
    at(0, outerDiameter / 2), at(seatStart, seatDiameter / 2),
    at(cylinderStart, diameter / 2), at(depth, diameter / 2),
    at(depth + tipDepth, 0),
    at(depth, -diameter / 2), at(cylinderStart, -diameter / 2),
    at(seatStart, -seatDiameter / 2), at(0, -outerDiameter / 2),
  ]
}

function measurements(hole: StemCenterHole, at: Project, seatStart: number, span: number,
  radius: number, gap: number, outerGaps: 2 | 3): StemDetailDimension[] {
  const { diameter, outerDiameter, depth, tipDepth } = hole
  function across(parameter: 'diameter' | 'outerDiameter' | 'seatDiameter', name: string,
    station: number, offset: number): StemDetailDimension {
    const nominal = hole[parameter]
    return {
      parameter, name, nominal, angle: 90, base: at(offset, 0),
      start: at(station, -nominal / 2), end: at(station, nominal / 2),
    }
  }
  return [
    across('diameter', '中心孔小径', depth, span + gap),
    // 在两条直径尺寸线之间留出工作锥文字、气泡和引线的空间。
    across('outerDiameter', '保护锥大径', 0, -outerGaps * gap),
    across('seatDiameter', '工作锥大径', seatStart, -gap),
    {
      parameter: 'depth', name: '端面至圆柱末端深度', nominal: depth, angle: 0,
      start: at(0, outerDiameter / 2), end: at(depth, diameter / 2), base: at(depth / 2, radius + gap),
    },
    {
      parameter: 'tipDepth', name: '钻尖深度', nominal: tipDepth, angle: 0,
      start: at(depth, -diameter / 2), end: at(depth + tipDepth, 0),
      base: at(depth + tipDepth / 2, -radius - gap),
    },
  ]
}

export function stemCenterHoleDetail(ctx: StemDetailContext, outerGaps: 2 | 3 = 3): StemDetail {
  const { segment, left, cx, cy, gap } = ctx
  const { centerHole, radius } = segment
  if (!centerHole) throw new Error('中心孔详图缺少加工参数。')
  const { diameter, seatDiameter, outerDiameter, depth, tipDepth } = centerHole
  // Half angles of the protective cone and working cone are 60° and 30°.
  const seatStart = (outerDiameter - seatDiameter) / (2 * Math.sqrt(3))
  const cylinderStart = seatStart + (seatDiameter - diameter) * Math.sqrt(3) / 2
  const direction = left ? 1 : -1
  const face = left ? segment.start : segment.end
  const project: Project = (distance, radial) => [face + direction * distance, radial]
  const reach = depth + tipDepth
  const span = Math.min(segment.length, reach + gap)
  const at: Project = (distance, radial) => [cx + direction * (distance - span / 2), cy + radial]
  // Keep the section break entirely beyond the tip even for a 1 µm remaining land.
  const step = Math.min(gap / 6, radius / 4, (span - reach) / 3)
  const stop = span - step
  const points = [
    at(0, -radius), at(stop, -radius), at(stop, -2 * step), at(stop - step, -step / 2),
    at(span, step / 2), at(stop, 2 * step), at(stop, radius), at(0, radius),
    ...bore(centerHole, seatStart, cylinderStart, at),
  ]
  if (!left) points.reverse()
  return {
    main: [{
      id: 'drill', type: 'polyline', layer: 'HIDDEN', closed: false,
      points: bore(centerHole, seatStart, cylinderStart, project),
    }],
    detail: [
      { id: 'material', type: 'hatch', layer: 'HATCH', points },
      { id: 'section', type: 'polyline', layer: 'SECTION', closed: true, points },
      { id: 'axis', type: 'line', layer: 'CENTER', start: at(-gap / 3, 0), end: at(span + gap / 3, 0) },
    ],
    dimensions: measurements(centerHole, at, seatStart, span, radius, gap, outerGaps),
    notes: ['保护锥 120° · 工作锥 60° · 钻尖深度另计'],
  }
}
