/** External cylindrical surfaces, kept distinct from the adjacent shoulder, thread and square. */
import type { stemModel } from './cad-stem-model.ts'
import type { StemPoint } from './cad-stem-detail.ts'

type Model = ReturnType<typeof stemModel>
type Segment = Model['segments'][number]

const removalText = {
  unspecified: '材料去除方式未指定',
  required: '要求去除材料',
  prohibited: '禁止去除材料',
}

/** Use the unthreaded, round stock and keep the arrow away from the diameter dimension. */
export function shaftSurface(segment: Segment, left: boolean) {
  const { start, end, thread, square, radius } = segment
  const cut = square?.length ?? segment.chamfer?.size ?? (thread?.kind === 'external' ? thread.length : 0)
  const first: StemPoint = [left ? start + cut : start, radius]
  const last: StemPoint = [left ? end : end - cut, radius]
  return { first, last }
}

function placement(segment: Segment, index: number, model: Model) {
  const { first, last } = shaftSurface(segment, index === 0)
  const diameter = model.dimensions.find(item => item.featureId === segment.id && item.parameter === 'diameter')
  if (!diameter) throw new Error('外圆粗糙度缺少轴段直径定位。')
  const station = diameter.start[0]
  const near = station - first[0] >= last[0] - station ? first[0] : last[0]
  const x = (near + station) / 2
  // Keep the complete sloping leg above this segment, including on a narrow land.
  const bend = Math.min(model.gap * 0.55, (last[0] - x) / 2)
  return { x, elbow: x + bend }
}

/** Stagger adjacent callouts from right to left so a leader never cuts through the next label. */
export function stemSurfaces(model: Model) {
  const { gap, segments, maxRadius } = model
  const height = gap / 4
  const placed: { x: number; level: number }[] = []
  let highest = 0
  const surfaces = segments.flatMap((segment, index) => {
    const spec = segment.roughness
    if (!spec) return []
    const { x, elbow } = placement(segment, index, model)
    return [{ segment, spec, x, elbow }]
  }).reverse().map(({ segment, spec, x, elbow }) => {
    const { parameter, value, unit, removal } = spec
    const width = (5 + (parameter + ' ' + String(value)).length * 0.8) * height
    // Long values can reach past the next surface to another, taller leader.
    let level = 0
    for (const other of placed) {
      if (elbow + width > other.x) level = Math.max(level, other.level + 1)
    }
    placed.push({ x, level })
    highest = Math.max(highest, level)
    const point: StemPoint = [x, segment.radius]
    const base: StemPoint = [elbow, maxRadius + gap * (0.7 + 1.2 * level)]
    const edgeIndex = segment.edgeIndices[0]
    if (edgeIndex === undefined) throw new Error('缺少外圆粗糙度对应的轴段轮廓。')
    const id = segment.id + '-roughness'
    const path = segment.path + '.roughness.value'
    const entity = {
      id, type: 'surface_finish' as const, layer: 'DIMENSIONS' as const, targetId: 'stem-profile', edgeIndex,
      height, point, base, source: path, parameter, value, unit, removal,
    }
    const name = segment.name + ' 外圆粗糙度 ' + parameter
    const requirement = {
      id: 'req-' + id, statement: name + ' ' + String(value) + ' ' + unit + ' · ' + removalText[removal],
      source: { path, original: spec.original ?? null, status: '取样方向、评定条件待工程复核' },
      scope: 'required', entities: [entity.targetId, id],
    }
    return { entity, requirement, name, featureId: segment.id }
  }).reverse()
  return { surfaces, clearance: surfaces.length ? gap * (1.2 + 1.2 * highest) : 0 }
}
