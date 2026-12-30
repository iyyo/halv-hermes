import { blindDetail } from './cad-flange-blind-section.ts'
import { flangeCenters } from './cad-flange-groups.ts'
import { flangeInstanceId, taperPinDiameters, type FlangeHoleGroup, type FlangeRecipe } from './cad-flange.ts'
import { taperDetail, taperLabels } from './cad-flange-taper-section.ts'
import { flangeSectionAxisId, recessAngle, type flangeSection } from './cad-flange-section.ts'
import { recessDetail } from './cad-flange-recess-detail.ts'

type Point = [number, number]
type Section = ReturnType<typeof flangeSection>

function dimension(id: string, source: string, start: Point, end: Point, base: Point, angle: 0 | 90, expected: number) {
  return { id: id + '-dimension', type: 'linear_dimension' as const, layer: 'DIMENSIONS', source, start, end, base, angle, expected }
}

// A-A can miss every hole in an offset pattern. Show the true depths at the drill axis separately.
function drillDetail(group: FlangeHoleGroup, source: string, scale: number, x: number, top: number, thickness: number) {
  const drill = group.blindHole
  if (!drill) return []
  const prefix = group.id + '-'
  const { depth, tipDepth } = drill
  const { points, bottom, entry, shoulder, tip, radius, width } = blindDetail(drill, group.holeDiameter, scale, x, top, thickness)
  const dims = [dimension(prefix + 'blind-depth', source, [x + radius, entry], [x + radius, shoulder],
    [x + width + 15 * scale, entry], 90, depth)]
  if (tipDepth) dims.push(dimension(prefix + 'blind-tip-depth', source, [x + radius, shoulder], [x, tip],
    [x + width + 35 * scale, shoulder], 90, tipDepth))
  return [
    { id: prefix + 'detail-hatch', type: 'hatch' as const, layer: 'HATCH', points, source },
    { id: prefix + 'detail-section', type: 'polyline' as const, layer: 'SECTION', closed: true, points, source },
    { id: prefix + 'detail-axis', type: 'line' as const, layer: 'CENTER', start: [x, bottom - 5 * scale],
      end: [x, top + 5 * scale], source },
    ...dims,
  ]
}

function recessDimensions(group: FlangeHoleGroup, source: string, scale: number,
  detail: NonNullable<ReturnType<typeof recessDetail>>) {
  const { counterbore, countersink } = group
  const recess = countersink ?? counterbore
  if (!recess) return []
  const prefix = group.id + '-'
  const { entry, radius, shoulder, width } = detail
  const sign = recess.face === 'front' ? -1 : 1
  const kind = countersink ? 'countersink' : 'counterbore'
  const angle = countersink && recessAngle(countersink, 0, entry, 4 * scale)
  const outside = (angle?.base[1] ?? entry) + sign * 16 * scale
  return [
    dimension(prefix + kind + '-diameter', source, [-radius, entry], [radius, entry], [0, outside], 0, recess.diameter),
    ...(counterbore ? [dimension(prefix + 'counterbore-depth', source, [radius, entry], [radius, shoulder],
      [width + 15 * scale, entry], 90, counterbore.depth)] : []),
    ...(angle ? [{ ...angle, id: prefix + angle.id, source: source + '.countersink.angleDegrees' }] : []),
  ]
}

function throughDetail(group: FlangeHoleGroup, source: string, scale: number, top: number, thickness: number) {
  const detail = taperDetail(group, scale, 0, top, thickness) ?? recessDetail(group, scale, 0, top, thickness)
  if (!detail) return []
  const prefix = group.id + '-'
  const { bottom } = detail
  function endDiameter(nominal: boolean, radius: number, y: number, side: number) {
    const id = prefix + (nominal ? 'hole' : 'taper-other')
    const field = nominal ? '.holeDiameter' : '.taperPin.otherDiameter'
    return dimension(id, source + field, [-radius, y], [radius, y], [0, y + side * 16 * scale], 0, 2 * radius)
  }
  const dimensions = 'nominalFront' in detail ? [
    endDiameter(detail.nominalFront, detail.frontRadius, bottom, -1),
    endDiameter(!detail.nominalFront, detail.backRadius, top, 1),
  ] : recessDimensions(group, source, scale, detail)
  return [
    ...(['left', 'right'] as const).flatMap((side) => {
      const points = detail[side]
      const id = prefix + 'detail-' + side
      return [
        { id: id + '-hatch', type: 'hatch' as const, layer: 'HATCH', points, source },
        { id: id + '-section', type: 'polyline' as const, layer: 'SECTION', closed: true, points, source },
      ]
    }),
    { id: prefix + 'detail-axis', type: 'line' as const, layer: 'CENTER', start: [0, bottom - 5 * scale],
      end: [0, top + 5 * scale], source },
    ...dimensions,
  ]
}

function groupView(recipe: FlangeRecipe, group: FlangeHoleGroup, index: number, section: Section, row: number) {
  const { blindHole, counterbore, countersink, holeCount, pitchDiameter, holeDiameter, startAngleDegrees, direction } = group
  const { taperPin } = group
  const patternRecipe = { ...group, thickness: recipe.thickness }
  const ends = taperPinDiameters(patternRecipe)
  const taper = taperPin && taperLabels(patternRecipe, taperPin)
  const recess = counterbore ?? countersink
  const kind = taperPin ? 'taper-pin' : countersink ? 'countersink' : 'counterbore'
  const scale = recipe.outerDiameter / 200
  const prefix = group.id + '-'
  const source = 'flange.recipe.additionalGroups.' + String(index)
  const centers = flangeCenters(group)
  const first = centers[0]
  if (!first) throw new Error('孔组缺少首孔。')
  const [x, y] = first
  const radius = ends.small / 2
  const pitch = pitchDiameter / 2
  const side = (blindHole ?? recess)?.face === 'back' ? '背面' : '正面'
  const layer = blindHole?.face === 'back' ? 'HOLES_REAR' : 'HOLES_EXTRA'
  const holes = centers.map((center, i) => ({
    id: prefix + flangeInstanceId(i, holeCount), type: 'circle' as const, layer, center, radius, source,
  }))
  const holeIds = new Set(holes.map(hole => hole.id))
  const mouth = taperPin ?? recess
  const mouthLayer = taperPin ? 'TAPER' : 'RECESS'
  const mouths = mouth ? centers.map((center, i) => ({
    id: prefix + kind + '-' + flangeInstanceId(i, holeCount), type: 'circle' as const,
    layer: mouthLayer + (mouth.face === 'back' ? '_REAR' : '_EXTRA'), center, radius: (recess?.diameter ?? ends.large) / 2,
    source: source + '.' + (taperPin ? 'taperPin' : kind),
  })) : []
  const regions = section?.regions.filter(region => (region.holeId && holeIds.has(region.holeId)) ||
    region.holeIds?.some(id => holeIds.has(id))) ?? []
  const projections = regions.flatMap(region => [region.id, region.hatchId])
  const axes = section?.axes.filter(item => holeIds.has(item.holeId)).map(item => flangeSectionAxisId(item.holeId)) ?? []
  const name = group.id.toUpperCase()
  const pattern = direction === 'clockwise' ? '顺时针' : '逆时针'
  const pitchText = `分度圆 Ø${pitchDiameter}，首孔 ${startAngleDegrees}°，${pattern}均布`
  const label = String(holeCount) + '×' + (blindHole ? side + '盲孔' : '通孔') + ' Ø' + String(holeDiameter)
  const depthText = blindHole ? ' 圆柱深' + String(blindHole.depth) +
    (blindHole.tipDepth ? ' 钻尖深' + String(blindHole.tipDepth) : ' 平底') : ''
  const recessText = counterbore ? ` ${side}圆柱沉孔 Ø${counterbore.diameter} 深${counterbore.depth}` :
    countersink ? ` ${side}锥形沉孔 Ø${countersink.diameter}×${countersink.angleDegrees}°` : ''
  const note = prefix + (mouth ? kind : blindHole ? 'blind' : 'hole') + '-note'
  const text = name + '  ' + (taper?.note ?? label + depthText + recessText)
  const height = taper ? Math.min(5, 200 / Array.from(text).length) * scale : 5 * scale
  const top = row - 58 * scale
  const details = throughDetail(group, source, scale, top, recipe.thickness ?? 0)
  const entities = [
    ...holes, ...mouths, ...details,
    ...(index === 0 ? [{
      id: 'primary-pattern-note', type: 'text' as const, layer: 'NOTES', insert: [-100 * scale, row + 16 * scale],
      height: 4 * scale, source: 'flange.recipe',
      text: `G1  ${recipe.holeCount} 孔，分度圆 Ø${recipe.pitchDiameter}，首孔 ${recipe.startAngleDegrees}°，` +
        (recipe.direction === 'clockwise' ? '顺时针均布' : '逆时针均布'),
    }] : []),
    { id: prefix + 'pitch-circle', type: 'circle' as const, layer: 'CENTER', center: [0, 0], radius: pitch, source },
    dimension(prefix + 'pitch', source, [0, -pitch], [0, pitch], [(145 + 24 * index) * scale, 0], 90, pitchDiameter),
    ...(taper ? [] : [dimension(prefix + 'hole', source, [x - radius, y], [x + radius, y],
      [x, y + (y < 0 ? -1 : 1) * ((recess?.diameter ?? holeDiameter) / 2 + 14 * scale)], 0, holeDiameter)]),
    { id: note, type: 'text' as const, layer: 'NOTES', insert: [-100 * scale, row], height, text, source },
    { id: prefix + 'pattern-note', type: 'text' as const, layer: 'NOTES', insert: [-100 * scale, row - 12 * scale],
      height: 4 * scale, text: pitchText, source },
    ...drillDetail(group, source, scale, 0, row - 35 * scale, recipe.thickness ?? 0),
  ]
  const common = [...holeIds, ...projections, ...axes, note, prefix + 'pattern-note', prefix + 'pitch-circle']
  if (blindHole) common.push('section-' + blindHole.face, prefix + 'detail-section', prefix + 'detail-hatch', prefix + 'detail-axis')
  if (taper) common.push('section-front', 'section-back')
  if (recess) common.push('section-' + recess.face)
  if (mouth) common.push(...mouths.map(item => item.id),
    ...details.filter(item => item.layer !== 'DIMENSIONS').map(item => item.id))
  function requirement(key: string, field: string, statement: string) {
    const id = prefix + key
    return { id, statement: name + ' ' + statement, source: source + '.' + field, scope: 'required',
      entities: [...common, id + '-dimension'] }
  }
  const requirements = [requirement('pitch', 'pitchDiameter', pitchText), requirement('hole', 'holeDiameter', taper?.nominal ?? label + ' mm')]
  if (taper) requirements.push(requirement('taper-other', 'taperPin.otherDiameter', taper.other))
  if (blindHole) {
    requirements.push(requirement('blind-depth', 'blindHole.depth', side + '盲孔圆柱深 ' + String(blindHole.depth) + ' mm'))
    if (blindHole.tipDepth) requirements.push(requirement('blind-tip-depth', 'blindHole.tipDepth',
      side + '盲孔钻尖深 ' + String(blindHole.tipDepth) + ' mm'))
  }
  if (recess) {
    requirements.push(requirement(kind + '-diameter', kind + '.diameter',
      side + (countersink ? '锥形沉孔大端' : '圆柱沉孔') + '直径 Ø' + String(recess.diameter) + ' mm'))
  }
  if (counterbore) requirements.push(requirement('counterbore-depth', 'counterbore.depth',
    side + '圆柱沉孔深度 ' + String(counterbore.depth) + ' mm'))
  if (countersink) requirements.push(requirement('countersink-angle', 'countersink.angleDegrees',
    side + '锥形沉孔全角 ' + String(countersink.angleDegrees) + '°'))
  return { entities, requirements }
}

export function groupViews(recipe: FlangeRecipe, section: Section) {
  const scale = recipe.outerDiameter / 200
  let row = (section?.minY ?? -recipe.outerDiameter * 0.65) - 95 * scale
  return recipe.additionalGroups?.map((group, index) => {
    const view = groupView(recipe, group, index, section, row)
    // A front-facing mouth dimension extends below the detail, towards the following group.
    row -= (recipe.thickness ?? 0) + (group.counterbore || group.countersink || group.taperPin ? 120 : 90) * scale
    return view
  }) ?? []
}
