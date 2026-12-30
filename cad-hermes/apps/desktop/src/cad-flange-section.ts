/** A-A entities and primary dimensions shared by preview and manifest. */
import { countersinkDepth, type FlangeRecipe } from './cad-flange.ts'
import { flangeSection } from './cad-flange-section-geometry.ts'
import { taperPinNote, taperSection } from './cad-flange-taper-section.ts'

export { flangeSection }

type Point = [number, number]

type Section = NonNullable<ReturnType<typeof flangeSection>>
const sectionSource = '法兰 A-A 全剖'
const cutSource = '首孔中心与法兰轴线'

/** Shared with requirement targets so group prefixes precede the entity kind. */
export function flangeSectionAxisId(holeId: string) {
  return holeId.replace(/^(g\d+-)?hole-/, '$1section-axis-hole-')
}

function line(id: string, layer: string, start: Point, end: Point, source: string) {
  return { id, layer, type: 'line' as const, start, end, source }
}

function label(id: string, text: string, insert: Point, height: number, source: string) {
  return { id, layer: 'NOTES', type: 'text' as const, text, insert, height, source }
}

function cuttingPlane(recipe: FlangeRecipe, { radial, direction }: Section) {
  const scale = recipe.outerDiameter / 200
  const at = (along: number, across: number): Point => [
    (along * radial[0] + across * direction[0]) * scale,
    (along * radial[1] + across * direction[1]) * scale,
  ]
  function marker(side: 'left' | 'right', sign: number) {
    const id = 'cut-' + side
    const tip = at(sign * 112, 0)
    const [x, y] = at(sign * 124, 0)
    const points = [at(sign * 112 - 1.6, -5), tip, at(sign * 112 + 1.6, -5)]
    return [
      line(id + '-mark', 'CUT', at(sign * 105, 0), at(sign * 118, 0), cutSource),
      line(id + '-arrow', 'CUT', at(sign * 112, -15), tip, cutSource),
      { id: id + '-head', type: 'polyline' as const, layer: 'CUT', points, closed: true, source: cutSource },
      label(id + '-label', 'A', [x - 2 * scale, y - 3 * scale], 6 * scale, cutSource),
    ]
  }
  return [
    line('cut-axis', 'CENTER', at(-105, 0), at(105, 0), cutSource),
    line('end-cross-axis', 'CENTER', at(0, -105), at(0, 105), cutSource),
    ...marker('left', -1), ...marker('right', 1),
  ]
}

function projectedDimensions(recipe: FlangeRecipe, section: Section) {
  const { frontY, backY, minY, maxY, shoulderY, tipY } = section
  const { outerDiameter, boreDiameter, pitchDiameter, holeDiameter, counterbore, countersink, blindHole, raisedFace } = recipe
  const outer = outerDiameter / 2
  const scale = outerDiameter / 200
  const pitch = pitchDiameter / 2
  const recess = counterbore ?? countersink
  const fromFront = recess?.face === 'front'
  const faceY = fromFront ? frontY : backY
  const taper = taperSection(recipe)
  const holeFront = blindHole ? blindHole.face === 'front' : taper?.nominalFront ?? !fromFront
  const holeY = holeFront ? frontY : backY
  const raisedFront = raisedFace?.face === 'front'
  // Reserve the row nearest the raised face for its diameter and dimension the bore from the opposite end.
  const above = maxY + (raisedFace?.face === 'back' ? 36 : 17) * scale
  const below = minY - (raisedFront ? 36 : 17) * scale
  const boreY = raisedFront ? backY : frontY
  const thicknessX = -outer - (raisedFace ? 42 : 20) * scale

  function dimension(id: string, start: Point, end: Point, base: Point, angle: number, expected: number, source = sectionSource) {
    return { id: id + '-dimension', layer: 'DIMENSIONS', type: 'linear_dimension' as const, start, end, base, angle, expected, source }
  }

  // Keep the extension lines inside both A marks even when the first hole is oblique.
  const angle = recipe.startAngleDegrees % 180
  const readable = angle > 90 ? angle - 180 : angle <= -90 ? angle + 180 : angle
  const dx = Math.cos(readable * Math.PI / 180)
  const dy = Math.sin(readable * Math.PI / 180)
  function diameter(id: string, size: number, offset: number) {
    const x = dx * size / 2
    const y = dy * size / 2
    return dimension(id, [-x, -y], [x, y], [-dy * offset, dx * offset], readable, size, '法兰端视参数')
  }
  const dimensions = [
    diameter('outer', outerDiameter, 138 * scale),
    ...(recipe.kind === 'blind' ? [] : [
      dimension('bore', [-boreDiameter / 2, boreY], [boreDiameter / 2, boreY],
        [0, boreY + (raisedFront ? 36 : -36) * scale], 0, boreDiameter),
    ]),
    diameter('pitch', pitchDiameter, 118 * scale),
    dimension('hole', [pitch - holeDiameter / 2, holeY], [pitch + holeDiameter / 2, holeY],
      [pitch, holeFront ? below : above], 0, holeDiameter, taper ? 'flange.recipe.holeDiameter' : sectionSource),
    dimension('thickness', [-outer, frontY], [-outer, backY], [thicknessX, frontY], 90, section.thickness),
  ]
  if (taper) {
    const y = holeFront ? backY : frontY
    const radius = taper.otherDiameter / 2
    dimensions.push(dimension('taper-other', [pitch - radius, y], [pitch + radius, y],
      [pitch, holeFront ? above : below], 0, taper.otherDiameter, 'flange.recipe.taperPin.otherDiameter'))
  }
  if (blindHole && shoulderY !== undefined && tipY !== undefined) {
    const right = pitch + holeDiameter / 2
    dimensions.push(dimension('blind-depth', [right, holeY], [right, shoulderY],
      [outer + 22 * scale, holeY], 90, blindHole.depth, 'flange.recipe.blindHole.depth'))
    if (blindHole.tipDepth > 0) {
      dimensions.push(dimension('blind-tip-depth', [right, shoulderY], [pitch, tipY],
        [outer + 44 * scale, shoulderY], 90, blindHole.tipDepth, 'flange.recipe.blindHole.tipDepth'))
    }
  }
  if (recess) {
    const id = countersink ? 'countersink-diameter' : 'counterbore-diameter'
    const right = pitch + recess.diameter / 2
    dimensions.push(dimension(id, [pitch - recess.diameter / 2, faceY], [right, faceY],
      [pitch, fromFront ? below : above], 0, recess.diameter))
    if (counterbore && shoulderY !== undefined) {
      dimensions.push(dimension('counterbore-depth', [right, faceY], [right, shoulderY],
        [outer + 22 * scale, faceY], 90, counterbore.depth))
    }
  }
  if (raisedFace) {
    const radius = raisedFace.diameter / 2
    const baseY = raisedFront ? frontY : backY
    const surfaceY = raisedFront ? minY : maxY
    dimensions.push(
      dimension('raised-face-diameter', [-radius, surfaceY], [radius, surfaceY],
        [0, surfaceY + (raisedFront ? -17 : 17) * scale], 0, raisedFace.diameter),
      dimension('raised-face-height', [-radius, baseY], [-radius, surfaceY],
        [-outer - 20 * scale, baseY], 90, raisedFace.height),
    )
  }
  return dimensions
}

function coneAngle(recipe: FlangeRecipe, section: Section, sink: NonNullable<FlangeRecipe['countersink']>) {
  // Use the opposite hole when cut so the diameter and angle have separate extension lines.
  const x = (recipe.holeCount % 2 ? 1 : -1) * recipe.pitchDiameter / 2
  const front = sink.face === 'front'
  const faceY = front ? section.frontY : section.backY
  return recessAngle(sink, x, faceY, recipe.outerDiameter / 50)
}

export function recessAngle(sink: NonNullable<FlangeRecipe['countersink']>, x: number, faceY: number, height: number) {
  const sign = sink.face === 'front' ? 1 : -1
  const radius = sink.diameter / 2
  const rise = countersinkDepth(sink, 0)
  // Keep text inside a downward arc clear of the hole centreline after CAD regeneration.
  const arcRadius = Math.max(Math.hypot(radius, rise) + 1.75 * height, rise + 3.5 * height)
  const apex = faceY + sign * rise
  const center: Point = [x, apex]
  const start: Point = [x - sign * radius, faceY]
  const end: Point = [x + sign * radius, faceY]
  const base: Point = [x, apex - sign * arcRadius]
  return {
    id: 'countersink-angle-dimension', layer: 'DIMENSIONS', type: 'angular_dimension' as const,
    center, start, end, base, height, expected: sink.angleDegrees, source: 'flange.recipe.countersink.angleDegrees',
  }
}

export function flangePitchCircle(recipe: FlangeRecipe) {
  return { id: 'pitch-circle', type: 'circle' as const, layer: 'CENTER', center: [0, 0] as const,
    radius: recipe.pitchDiameter / 2, source: '法兰端视参数' }
}

/**
 * Emit the marked cutting plane, independent material islands, centre lines and projected dimensions.
 * @param recipe Validated dimensions of the part.
 * @param section Shared section coordinates from flangeSection.
 * @param legacyCallout Reconstruct pre-angle annotation positions for historical inspection.
 * @returns Entities supplementing the end-view circles.
 */
export function flangeSectionEntities(recipe: FlangeRecipe, section: Section, legacyCallout = false) {
  const { frontY, backY, minY, maxY, regions, axes } = section
  const { countersink, blindHole } = recipe
  const scale = recipe.outerDiameter / 200
  const angle = recipe.startAngleDegrees % 360
  const titleY = maxY + (recipe.raisedFace ? 53 : 33) * scale
  const dimensions = projectedDimensions(recipe, section)
  const notes = []
  if (recipe.taperPin) {
    notes.push(taperPinNote(recipe, recipe.taperPin, Math.min(minY, ...dimensions.map(item => item.base[1]))))
  }
  if (blindHole) {
    const face = blindHole.face === 'front' ? '正面' : '背面'
    const bottom = blindHole.tipDepth ? `另计钻尖深${blindHole.tipDepth}` : '平底'
    const text = `${recipe.holeCount}×${face}盲孔 Ø${recipe.holeDiameter} 圆柱深${blindHole.depth} ${bottom}`
    const lowestRow = Math.min(minY, ...dimensions.map(item => item.base[1]))
    notes.push(label('blind-hole-note', text, [-60 * scale, lowestRow - 24 * scale], 5 * scale, 'flange.recipe.blindHole'))
  }
  if (countersink) {
    const face = countersink.face === 'front' ? '正面' : '背面'
    const text = `${recipe.holeCount}×${face}锥形沉孔 Ø${countersink.diameter}×${countersink.angleDegrees}°`
    const angular = legacyCallout ? undefined : coneAngle(recipe, section, countersink)
    // Odd patterns show only one cut hole. Put its diameter beyond the angular text and arrows.
    if (angular && recipe.holeCount % 2) {
      const diameter = dimensions.find(item => item.id === 'countersink-diameter-dimension')
      if (diameter) {
        const margin = 3.5 * angular.height
        diameter.base[1] = countersink.face === 'front'
          ? Math.min(diameter.base[1], angular.base[1] - margin)
          : Math.max(diameter.base[1], angular.base[1] + margin)
      }
    }
    const lowestRow = Math.min(...dimensions.map(item => item.base[1]))
    notes.push(label('countersink-note', text, [-40 * scale, lowestRow - 24 * scale],
      5 * scale, 'flange.recipe.countersink.angleDegrees'))
    if (angular) notes.push(angular)
  }
  const axis = (id: string, x: number) => line(id, 'CENTER',
    [x, (x === 0 ? minY : frontY) - 5 * scale], [x, (x === 0 ? maxY : backY) + 5 * scale], sectionSource)
  const materials = regions.flatMap(({ id, hatchId, holeId, holeIds, raisedFace, points }) => {
    const source = {
      viewId: 'section-aa', holeId, path: 'flange.recipe',
      ...(holeIds && { holeIds }), ...(raisedFace && { raisedFace }),
    }
    return [
      { id: hatchId, type: 'hatch' as const, points, layer: 'HATCH', source },
      { id, type: 'polyline' as const, closed: true, points, layer: 'SECTION', source },
    ]
  })
  return [
    flangePitchCircle(recipe),
    ...cuttingPlane(recipe, section),
    ...materials,
    axis('section-axis', 0),
    ...axes.map(item => axis(flangeSectionAxisId(item.holeId), item.x)),
    label('section-title', 'A-A', [-6 * scale, titleY], 6 * scale, sectionSource),
    ...(angle ? [label('section-rotation', (angle > 0 ? '顺时针' : '逆时针') + '旋转 ' + String(Math.abs(angle)) + '°',
      [12 * scale, titleY], 4 * scale, cutSource)] : []),
    label('section-front', '正面', [-116 * scale, minY - 10 * scale], 4 * scale, sectionSource),
    label('section-back', '背面', [-116 * scale, maxY + 6 * scale], 4 * scale, sectionSource),
    ...dimensions, ...notes,
  ]
}
