import { countersinkDepth, flangeCenters, flangeInstanceId, groupIssue, taperPinDiameters } from './cad-flange-groups.ts'
import { positionIssue, type FlangePosition } from './cad-flange-position.ts'
export { countersinkDepth, flangeInstanceId, taperPinDiameters }

export type FlangeHoleGroup = Pick<FlangeRecipe,
  'holeCount' | 'holeDiameter' | 'pitchDiameter' | 'startAngleDegrees' | 'direction' |
  'blindHole' | 'counterbore' | 'countersink' | 'taperPin'> & { id: string }

/** Millimeter flange recipe shown to the operator before generating operations. */
export interface FlangeRecipe {
  readonly additionalGroups?: FlangeHoleGroup[] | undefined
  readonly units: 'mm'
  readonly outerDiameter: number
  readonly boreDiameter: number
  readonly holeCount: number
  readonly holeDiameter: number
  readonly pitchDiameter: number
  readonly startAngleDegrees: number
  readonly direction: 'clockwise' | 'counterclockwise'
  readonly thickness?: number | undefined
  readonly position?: FlangePosition | undefined
  readonly flatness?: Readonly<{
    face: 'front' | 'back'
    tolerance: number
    original?: string | undefined
  }> | undefined
  readonly taperPin?: Readonly<{
    face: 'front' | 'back'
    datum: 'small' | 'large'
    ratio: number
    specification: string
    original?: string | undefined
  }> | undefined
  readonly blindHole?: Readonly<{
    face: 'front' | 'back'
    depth: number
    tipDepth: number
    original?: string | undefined
  }> | undefined
  readonly counterbore?: Readonly<{
    diameter: number
    depth: number
    face: 'front' | 'back'
    original?: string | undefined
  }> | undefined
  readonly countersink?: Readonly<{
    diameter: number
    angleDegrees: number
    face: 'front' | 'back'
    original?: string | undefined
  }> | undefined
  readonly kind?: 'blind' | 'bored' | undefined
  readonly raisedFace?: Readonly<{ diameter: number; height: number; face: 'front' | 'back' }> | undefined
}

/** Return the dimensions still required for confirmation. */
export function missingFlangeDimensions(recipe: Partial<FlangeRecipe>): readonly (keyof FlangeRecipe)[] {
  const fields = ['units', 'outerDiameter', 'boreDiameter', 'holeCount', 'holeDiameter', 'pitchDiameter', 'startAngleDegrees', 'direction'] as const
  const missing: (keyof FlangeRecipe)[] = fields.filter(field => recipe[field] === undefined)
  if ((recipe.flatness || recipe.position) && recipe.thickness === undefined) missing.push('thickness')
  return missing
}

type Point = readonly [number, number]

/** Geometry shared by CAD operations and the receipt-driven preview. */
export type FlangeOperation =
  | Readonly<{ type: 'circle'; id: string; center: Point; radius: number }>
  | Readonly<{ type: 'dimension'; id: string; start: Point; end: Point; offset: number; axis: 'x' | 'y' }>

/** Ordered operations before binding to a CAD document. */
export interface FlangeBatch {
  readonly id: 'outline' | 'holes' | 'dimensions'
  readonly operations: readonly FlangeOperation[]
}

type HoleLayout = Pick<FlangeRecipe, 'outerDiameter' | 'boreDiameter' | 'holeCount' | 'holeDiameter' | 'pitchDiameter' |
  'counterbore' | 'countersink' | 'blindHole' | 'raisedFace' | 'taperPin' | 'thickness'>

/** Check both end sections before using the larger diameter for clearance. */
export function taperPinIssue(pin: NonNullable<FlangeRecipe['taperPin']>, holeDiameter: number, thickness?: number) {
  if (!thickness) return '请补充锥销孔所在法兰的基体净厚。'
  if (!['front', 'back'].includes(pin.face)) return '请选择锥销孔大端所在面。'
  if (!['small', 'large'].includes(pin.datum)) return '请确认锥销孔标称直径以小端还是大端为基准。'
  if (!(pin.ratio > 0 && Number.isFinite(pin.ratio))) return '锥度 1:N 的 N 须为正数。'
  if (!pin.specification.trim() || pin.specification.length > 40 || /[\r\n]/u.test(pin.specification)) {
    return '请填写一行锥销孔引用规格，最多 40 个字符。'
  }
  const { small, large } = taperPinDiameters({ holeDiameter, thickness, taperPin: pin })
  if (!(small > 0 && large <= 1e6 && large > small)) return '锥销孔小端直径须大于 0，大端须大于小端且不超过 1000000 mm。'
}

// Decimal sums and the chord calculation can round a tangent contact to a tiny positive gap.
function touches(distance: number, minimum: number) {
  return distance - minimum <= Number.EPSILON * distance
}

function boreIssue(kind: FlangeRecipe['kind'], boreDiameter: number) {
  if (kind === 'blind') return boreDiameter === 0 ? undefined : '盲法兰没有中心孔，请移除内孔尺寸。'
  if (!(boreDiameter > 0 && boreDiameter <= 1e6)) return '内孔直径须大于 0 且不超过 1000000 mm。无中心孔时请明确选择盲法兰。'
}

function holeConflict(layout: HoleLayout) {
  const { outerDiameter, boreDiameter, holeCount, pitchDiameter, counterbore, countersink, raisedFace, taperPin } = layout
  const recess = countersink ?? counterbore
  const { small, large } = taperPinDiameters(layout)
  const diameter = recess?.diameter ?? large
  const name = taperPin ? '锥销孔' : countersink ? '锥形沉孔' : counterbore ? '沉孔' : layout.blindHole ? '盲孔' : '通孔'
  const edges = []
  if (touches(pitchDiameter, boreDiameter + diameter)) edges.push(boreDiameter ? `内孔 Ø${boreDiameter} mm` : '盲法兰中心')
  if (touches(outerDiameter, pitchDiameter + diameter)) edges.push(`外缘 Ø${outerDiameter} mm`)
  if (edges.length) {
    return {
      code: 'hole_outside_flange',
      message: `全部 ${holeCount} 个${name}在${edges.join(' 和 ')} 处越界或相切，请核对分度圆直径和孔径。`,
    }
  }
  // A blind hole stops inside the body, so it cannot break into the opposite raised face.
  if (raisedFace && layout.blindHole && raisedFace.diameter >= outerDiameter) {
    return { code: 'hole_outside_flange', message: '凸台直径须小于法兰外径，请核对凸台密封面。' }
  }
  if (raisedFace && (!layout.blindHole || layout.blindHole.face === raisedFace.face)) {
    const sameSide = (layout.blindHole ?? taperPin ?? recess)?.face === raisedFace.face
    if (touches(pitchDiameter, raisedFace.diameter + (sameSide ? diameter : small))) {
      const face = raisedFace.face === 'front' ? '正面' : '背面'
      return {
        code: 'hole_outside_flange',
        message: `${face}凸台密封面 Ø${raisedFace.diameter} mm 与${sameSide || taperPin ? name : '通孔'}相交或相切，请核对凸台直径和分度圆直径。`,
      }
    }
  }
  if (holeCount > 1 && touches(pitchDiameter * Math.sin(Math.PI / holeCount), diameter)) {
    return {
      code: 'overlapping_holes',
      message: `相邻孔重叠或相切，第 1 孔与第 2 孔的中心距不大于${name}直径 Ø${diameter} mm，请减小孔数或孔径。`,
    }
  }
}

type SectionSizes = Pick<FlangeRecipe,
  'thickness' | 'counterbore' | 'countersink' | 'blindHole' | 'taperPin' | 'raisedFace' | 'flatness' | 'boreDiameter' | 'holeDiameter'>

/** Both depths start at different planes. Compare their sum with the base, excluding any raised face. */
export function blindHoleIssue(hole: NonNullable<FlangeRecipe['blindHole']>, thickness?: number) {
  if (thickness === undefined) return '请补充法兰基体净厚，以校验盲孔底部余量。'
  if (!['front', 'back'].includes(hole.face)) return '请选择盲孔加工面。'
  const { depth, tipDepth } = hole
  if (!(depth > 0 && depth <= 1e6 && Number(depth.toFixed(3)) === depth)) {
    return '盲孔圆柱深须为正数，最多三位小数。'
  }
  if (!(tipDepth >= 0 && tipDepth <= 1e6 && Number(tipDepth.toFixed(3)) === tipDepth)) {
    return '请填写盲孔钻尖深，最多三位小数，平底填 0。'
  }
  const total = (Math.round(depth * 1000) + Math.round(tipDepth * 1000)) / 1000
  if (total >= thickness) return `盲孔圆柱深与钻尖深合计 ${total} mm，须小于基体净厚 ${thickness} mm。`
}

/** Check the fields edited together for a conical recess, including the residual wall. */
export function countersinkIssue(countersink: NonNullable<FlangeRecipe['countersink']>, holeDiameter: number, thickness?: number) {
  if (thickness === undefined) return '请补充法兰厚度，以校验锥形沉孔的剩余厚度。'
  if (!['front', 'back'].includes(countersink.face)) return '请选择锥形沉孔加工面。'
  if (!(countersink.diameter > holeDiameter && countersink.diameter <= 1e6)) {
    return `锥形沉孔大端直径须大于通孔直径 Ø${holeDiameter} mm 且不超过 1000000 mm。`
  }
  if (!(countersink.angleDegrees > 0 && countersink.angleDegrees < 180)) return '锥角须大于 0° 且小于 180°，请输入全角。'
  const depth = countersinkDepth(countersink, holeDiameter)
  if (!Number.isFinite(depth) || !(depth > 0)) return '锥形沉孔深度无效，请核对大端直径和全角。'
  if (touches(thickness, depth)) {
    return `计算锥深约 ${Number(depth.toPrecision(6))} mm，会穿透基体（厚度 ${thickness} mm）。请增大全角或减小大径。`
  }
}

function sectionIssue(sizes: SectionSizes) {
  const { thickness, counterbore, countersink, blindHole, taperPin, raisedFace, flatness, boreDiameter, holeDiameter } = sizes
  if (taperPin) {
    if (blindHole || counterbore || countersink) return '同组锥销孔不能叠加盲孔或沉孔。'
    const issue = taperPinIssue(taperPin, holeDiameter, thickness)
    if (issue) return issue
  }
  if (blindHole && (counterbore || countersink)) return '同组盲孔暂不支持叠加沉孔，请核对孔型。'
  if (counterbore && countersink) return '同一组通孔只能选一种沉孔，请确认圆柱沉孔或锥形沉孔。'
  if (thickness !== undefined && !(thickness > 0 && thickness <= 1e6)) return '法兰厚度须大于 0 且不超过 1000000 mm。'
  if (thickness !== undefined && Number(thickness.toFixed(8)) !== thickness) return '法兰厚度最多支持 8 位小数，请核对厚度。'
  if (flatness) {
    if (thickness === undefined) return '请补充法兰基体净厚，以便在 A-A 全剖标注平面度。'
    if (!['front', 'back'].includes(flatness.face)) return '请选择平面度控制的基体正面或背面。'
    const value = flatness.tolerance
    if (!(value > 0 && value <= 1e6 && Number(value.toFixed(6)) === value)) {
      return '平面度公差须大于 0 且不超过 1000000 mm，最多六位小数。'
    }
  }
  if (raisedFace) {
    if (thickness === undefined) return '请补充法兰基体净厚（不含凸台高度）。'
    if (!['front', 'back'].includes(raisedFace.face)) return '请选择凸台密封面所在的加工面。'
    if (!(raisedFace.diameter > boreDiameter && raisedFace.diameter <= 1e6)) {
      return boreDiameter ? `凸台直径须大于内孔直径 Ø${boreDiameter} mm 且不超过 1000000 mm。` : '凸台直径须大于 0 且不超过 1000000 mm。'
    }
    if (!(raisedFace.height > 0 && raisedFace.height <= 1e6)) return '凸台高度须大于 0 且不超过 1000000 mm。'
  }
  if (blindHole) return blindHoleIssue(blindHole, thickness)
  if (countersink) return countersinkIssue(countersink, holeDiameter, thickness)
  if (!counterbore) return
  if (thickness === undefined) return '请补充法兰厚度，以校验沉孔深度。'
  if (!['front', 'back'].includes(counterbore.face)) return '请选择沉孔加工面。'
  if (!(counterbore.diameter > holeDiameter && counterbore.diameter <= 1e6)) {
    return `沉孔直径须大于通孔直径 Ø${holeDiameter} mm 且不超过 1000000 mm。`
  }
  if (!(counterbore.depth > 0 && counterbore.depth < thickness)) {
    return `沉孔深度须大于 0 且小于法兰厚度 ${thickness} mm。`
  }
}

/**
 * Check an end-view hole group without constructing drawing entities.
 * @param recipe Parent dimensions with the proposed hole group applied.
 * @returns An input or interference message, or undefined for a valid group.
 */
export function flangeGeometryIssue(recipe: FlangeRecipe): string | undefined {
  const { holeCount, holeDiameter, pitchDiameter } = recipe
  if (!Number.isSafeInteger(holeCount) || holeCount < 1 || holeCount > 1994) return '孔数须为 1 至 1994 之间的整数。'
  if (!(holeDiameter > 0 && holeDiameter <= 1e6)) return '孔径须大于 0 且不超过 1000000 mm。'
  if (!(pitchDiameter > 0 && pitchDiameter <= 1e6)) return '分度圆直径须大于 0 且不超过 1000000 mm。'
  if (!(recipe.outerDiameter > 0 && recipe.outerDiameter <= 1e6)) return '外径须大于 0 且不超过 1000000 mm。'
  if (!(Math.abs(recipe.startAngleDegrees) <= 360) || !['clockwise', 'counterclockwise'].includes(recipe.direction)) {
    return '请核对孔组方向和首孔角（-360° 至 360°）。'
  }
  return boreIssue(recipe.kind, recipe.boreDiameter) ?? sectionIssue(recipe) ?? holeConflict(recipe)?.message ??
    groupIssue(recipe, flangeGeometryIssue) ?? positionIssue(recipe)
}

/** Validate an operator-confirmed recipe and generate its three ordered batches.
 * @param recipe Operator-confirmed dimensions and hole orientation.
 * @param maxHoles Maximum entity count allowed in the hole batch by the caller.
 * @returns Outline, hole and dimension operations in drawing order.
 */
export function flangeBatches(recipe: Partial<FlangeRecipe>, maxHoles: number): readonly FlangeBatch[] {
  const { outerDiameter, boreDiameter, holeCount, holeDiameter, pitchDiameter, startAngleDegrees, direction } = recipe
  if (outerDiameter === undefined || boreDiameter === undefined || holeCount === undefined || holeDiameter === undefined ||
      pitchDiameter === undefined || startAngleDegrees === undefined || direction === undefined) throw new Error('missing_dimensions')
  const sizes = [outerDiameter, holeDiameter, pitchDiameter]
  if (recipe.units !== 'mm' || boreIssue(recipe.kind, boreDiameter) || sizes.some(size => !(size > 0 && size <= 1e6))) {
    throw new Error('invalid_dimensions')
  }
  if (!Number.isSafeInteger(maxHoles) || !Number.isSafeInteger(holeCount) || holeCount < 1 || holeCount > maxHoles) {
    throw new Error('invalid_hole_count')
  }
  if (!Number.isFinite(startAngleDegrees) || !['clockwise', 'counterclockwise'].includes(direction)) {
    throw new Error('invalid_hole_orientation')
  }
  const outer = outerDiameter / 2
  const bore = boreDiameter / 2
  const hole = holeDiameter / 2
  const throughRadius = taperPinDiameters({ ...recipe, holeDiameter }).small / 2
  const pitch = pitchDiameter / 2
  const { thickness, counterbore, countersink, blindHole, taperPin, raisedFace } = recipe
  const sectionError = sectionIssue({
    thickness, counterbore, countersink, blindHole, taperPin, raisedFace, flatness: recipe.flatness, boreDiameter, holeDiameter,
  })
  if (sectionError) throw new Error(sectionError)
  const positionError = positionIssue(recipe)
  if (positionError) throw new Error(positionError)
  const conflict = holeConflict({
    outerDiameter, boreDiameter, holeCount, holeDiameter, pitchDiameter,
    counterbore, countersink, blindHole, taperPin, thickness, raisedFace,
  })
  if (conflict) throw new Error(conflict.code)
  const offset = outer * 1.17
  if (!Number.isFinite(offset)) throw new Error('invalid_dimensions')
  const centers = flangeCenters({ holeCount, holeDiameter, pitchDiameter, startAngleDegrees, direction })
  const holes: FlangeOperation[] = centers.map((center, i) => ({ type: 'circle', id: `hole-${i + 1}`, center, radius: throughRadius }))
  const first = centers[0]
  if (!first) throw new Error('invalid_hole_count')
  const [x, y] = first
  const outline: FlangeOperation[] = [{ type: 'circle', id: 'outer', center: [0, 0], radius: outer }]
  const dimensions: FlangeOperation[] = [
    { type: 'dimension', id: 'outer-dimension', start: [-outer, 0], end: [outer, 0], offset, axis: 'x' },
  ]
  if (recipe.kind !== 'blind') {
    outline.push({ type: 'circle', id: 'bore', center: [0, 0], radius: bore })
    dimensions.push({ type: 'dimension', id: 'bore-dimension', start: [0, -bore], end: [0, bore], offset: bore / 2, axis: 'y' })
  }
  dimensions.push(
    { type: 'dimension', id: 'pitch-dimension', start: [-pitch, 0], end: [pitch, 0], offset: -offset, axis: 'x' },
    { type: 'dimension', id: 'hole-dimension', start: [x - hole, y], end: [x + hole, y], offset: y + hole * 2, axis: 'x' },
  )
  if (recipe.additionalGroups?.length) {
    const full = { ...recipe, units: recipe.units, outerDiameter, boreDiameter, holeCount, holeDiameter,
      pitchDiameter, startAngleDegrees, direction }
    const issue = flangeGeometryIssue(full)
    if (issue) throw new Error(issue)
    for (const [index, group] of recipe.additionalGroups.entries()) {
      if (holes.length + group.holeCount > maxHoles) throw new Error('invalid_hole_count')
      const radius = group.holeDiameter / 2
      const through = taperPinDiameters({ ...group, thickness }).small / 2
      const prefix = group.id + '-'
      const circle = group.pitchDiameter / 2
      const positions = flangeCenters(group)
      positions.forEach((center, i) => {
        holes.push({ type: 'circle', id: prefix + flangeInstanceId(i, group.holeCount), center, radius: through })
      })
      const origin = positions[0]
      if (!origin) throw new Error('invalid_hole_count')
      const [u, v] = origin
      dimensions.push(
        { type: 'dimension', id: prefix + 'pitch-dimension', start: [0, -circle], end: [0, circle],
          offset: (145 + index * 24) * outer / 100, axis: 'y' },
        { type: 'dimension', id: prefix + 'hole-dimension', start: [u - radius, v], end: [u + radius, v],
          offset: v + (v < 0 ? -1 : 1) * (radius + 0.14 * outer), axis: 'x' },
      )
    }
  }
  return [{ id: 'outline', operations: outline }, { id: 'holes', operations: holes }, { id: 'dimensions', operations: dimensions }]
}
