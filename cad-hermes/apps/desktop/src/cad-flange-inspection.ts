import { isDeepStrictEqual } from 'node:util'
import { countersinkDepth } from './cad-flange.ts'
import {
  checkFlangeLayout, dimensions, endCircles, flangeHoleName, groupDetails, groupFeatures, orderedProjection,
} from './cad-flange-inspection-groups.ts'
import { flangeManifest, type FlangeVersion } from './cad-flange-manifest.ts'
import { positionInspection } from './cad-flange-position-inspection.ts'
import { flangeSection, flangeSectionAxisId, flangeSectionEntities } from './cad-flange-section.ts'
import { checkSingleSection } from './cad-flange-section-inspection.ts'
import type { parseLocalDrawing } from './cad-local-drawing.ts'

const endView = 'end-view'
const sectionView = 'section-aa'
const angleId = 'countersink-angle-dimension'
const diameterId = 'countersink-diameter-dimension'
const noteId = 'countersink-note'

type Drawing = ReturnType<typeof parseLocalDrawing>
type Entities = ReadonlyMap<string | undefined, Drawing['entities'][number]>

// A correct nominal alone cannot distinguish a dimension taken on the wrong face.
function checkFaceDimensions(raisedFace: NonNullable<FlangeVersion['recipe']['raisedFace']>,
  section: NonNullable<ReturnType<typeof flangeSection>>, entities: Entities) {
  const { frontY, backY, minY, maxY } = section
  const baseY = raisedFace.face === 'front' ? frontY : backY
  const surfaceY = raisedFace.face === 'front' ? minY : maxY
  const radius = raisedFace.diameter / 2
  const thickness = entities.get('thickness-dimension')
  const height = entities.get('raised-face-height-dimension')
  const diameter = entities.get('raised-face-diameter-dimension')
  if (thickness?.type !== 'linear_dimension' || thickness.angle !== 90 ||
      thickness.start[1] !== frontY || thickness.end[1] !== backY) {
    throw new Error('法兰基体净厚标注须从基体正面量至背面。')
  }
  if (height?.type !== 'linear_dimension' || height.angle !== 90 ||
      height.start[0] !== height.end[0] || Math.abs(height.start[0]) !== radius ||
      height.start[1] !== baseY || height.end[1] !== surfaceY ||
      diameter?.type !== 'linear_dimension' || diameter.angle !== 0 ||
      diameter.start[1] !== surfaceY || diameter.end[1] !== surfaceY ||
      diameter.start[0] !== -radius || diameter.end[0] !== radius) {
    throw new Error('凸台高度或直径标注与密封面不匹配。')
  }
}

// 首版三点角度沿用文字版的大径和说明行，弧半径只在锥口斜长外加 1.75 倍字高。
function matchesOriginalCountersink(version: FlangeVersion, section: NonNullable<ReturnType<typeof flangeSection>>,
  drawing: Drawing, entities: Entities) {
  const { recipe } = version
  const sink = recipe.countersink
  if (!sink || recipe.additionalGroups?.length) return false
  const expected = flangeManifest(version, entities.has('pattern-g1-note'))
  const angle = expected.entities.find(item => item.id === angleId)
  if (angle?.type !== 'angular_dimension') return false
  const sign = sink.face === 'front' ? 1 : -1
  const radius = Math.hypot(sink.diameter / 2, countersinkDepth(sink, 0)) + 1.75 * angle.height
  angle.base[1] = angle.center[1] - sign * radius
  const original = flangeSectionEntities(recipe, section, true)
  const layout = expected.entities.map((item) => {
    if (item.id === diameterId || item.id === noteId) return original.find(row => row.id === item.id)
    return item
  })
  const ordered = orderedProjection(expected.entities, entities)
  const requirements = new Map(drawing.requirements?.map(item => [item.id, item]))
  return drawing.entities.length === layout.length && isDeepStrictEqual(ordered, JSON.parse(JSON.stringify(layout))) &&
    isDeepStrictEqual(drawing.layers, expected.layers) && drawing.requirements?.length === expected.requirements.length &&
    expected.requirements.every(item => isDeepStrictEqual(requirements.get(item.id), item))
}

function checkCountersink(version: FlangeVersion, section: NonNullable<ReturnType<typeof flangeSection>>,
  drawing: Drawing, entities: Entities) {
  const { recipe } = version
  const sink = recipe.countersink
  if (!sink) return
  const front = sink.face === 'front'
  const face = front ? '正面' : '背面'
  const faceY = front ? section.frontY : section.backY
  const faceLabel = entities.get('section-' + sink.face)
  if (faceLabel?.type !== 'text' || faceLabel.layer !== 'NOTES' || faceLabel.text !== face) {
    throw new Error('锥形沉孔加工面与图版不匹配。')
  }
  const angle = entities.get(angleId)
  // Older sections used the dimension ID for the callout itself.
  const legacy = angle?.type === 'text' && !entities.has(noteId)
  const projected = flangeSectionEntities(recipe, section, legacy)
  const diameter = entities.get(diameterId)
  const angleMismatch = !legacy && (angle?.type !== 'angular_dimension' ||
    !isDeepStrictEqual(angle, projected.find(item => item.id === angleId)))
  const diameterMismatch = !legacy && !recipe.additionalGroups?.length &&
    !isDeepStrictEqual(diameter, projected.find(item => item.id === diameterId))
  if ((angleMismatch || diameterMismatch) && angle?.type === 'angular_dimension' &&
      matchesOriginalCountersink(version, section, drawing, entities)) return
  const note = legacy ? angle : entities.get(noteId)
  const expectedNote = projected.find(item => item.id === noteId)
  if (expectedNote?.type !== 'text' || note?.type !== 'text' || note.layer !== expectedNote.layer ||
      note.text !== expectedNote.text || note.height !== expectedNote.height || (note.rotation ?? 0) !== 0 ||
      !isDeepStrictEqual(note.insert, expectedNote.insert)) {
    throw new Error('锥形沉孔全角文字或位置与图版不匹配。')
  }
  if (angleMismatch) {
    throw new Error('锥形沉孔全角标注与剖面锥口不匹配。')
  }
  const pitch = recipe.pitchDiameter / 2
  const radius = sink.diameter / 2
  if (diameterMismatch || diameter?.type !== 'linear_dimension' || diameter.angle !== 0 || diameter.expected !== sink.diameter ||
      diameter.start[0] !== pitch - radius || diameter.end[0] !== pitch + radius ||
      diameter.start[1] !== faceY || diameter.end[1] !== faceY) {
    throw new Error('锥形沉孔大端直径标注须跨越加工面的两个锥口边缘。')
  }
  for (const axis of projected) {
    if (axis.type !== 'line' || (!axis.id.startsWith('cut-') && !axis.id.startsWith('section-axis-'))) continue
    const actual = entities.get(axis.id)
    if (actual?.type !== 'line' || actual.layer !== axis.layer ||
        actual.start[0] !== axis.start[0] || actual.start[1] !== axis.start[1] ||
        actual.end[0] !== axis.end[0] || actual.end[1] !== axis.end[1]) {
      throw new Error('锥形沉孔剖切线或孔轴线不匹配：' + axis.id)
    }
  }
}

function sectionReferences(version: FlangeVersion, drawing: Drawing, entities: Entities) {
  const { recipe } = version
  const section = flangeSection(recipe)
  if (!section) return
  if (recipe.raisedFace) checkFaceDimensions(recipe.raisedFace, section, entities)
  checkCountersink(version, section, drawing, entities)
  checkSingleSection(recipe, section, drawing, entities)
  const projections = new Map<string, string[]>()
  const regions = section.regions.map((region) => {
    const profile = entities.get(region.id)
    const hatch = entities.get(region.hatchId)
    if (profile?.type !== 'polyline' || !profile.closed || hatch?.type !== 'hatch' ||
        profile.layer !== 'SECTION' || hatch.layer !== 'HATCH' ||
        JSON.stringify(profile.points) !== JSON.stringify(region.points) ||
        JSON.stringify(hatch.points) !== JSON.stringify(region.points)) {
      throw new Error('A-A 剖视轮廓与填充边界不匹配。')
    }
    const { id, hatchId, boundary, holeId, holeIds, raisedFace } = region
    // A blind flange can have one continuous strip between two opposite holes.
    const adjacent = new Set(holeIds)
    if (holeId) adjacent.add(holeId)
    if (boundary === 'outer' || boundary === 'both') adjacent.add('outer')
    if (boundary === 'bore' || boundary === 'both') adjacent.add('bore')
    if (raisedFace) adjacent.add('raised-face')
    for (const key of adjacent) projections.set(key, [...(projections.get(key) ?? []), id, hatchId])
    return { id, hatchId, holeId, ...(holeIds && { holeIds }), ...(raisedFace && { raisedFace }) }
  })
  const view = { id: sectionView, name: 'A-A 全剖', page: 1, angleDegrees: recipe.startAngleDegrees, regions }
  return { view, projections }
}

/** Use drawing-scoped identities so a revision can change numbering without moving measurements. */
export function flangeInspection(versionId: string, version: FlangeVersion, drawing: Drawing) {
  const { drawingId, recipe, parentId } = version
  if (drawing.drawing_id !== drawingId) throw new Error('法兰孔组或图号不匹配。')
  const entities = new Map(drawing.entities.map(item => [item.id, item]))
  const { blindHole, taperPin, counterbore, countersink, raisedFace, holeCount } = recipe
  const holeType = flangeHoleName(recipe)
  const groups = recipe.additionalGroups ?? []
  const detailGroups = groups.filter(group => groupDetails(group).length > 0)
  const extraFeatures = groups.flatMap(group => groupFeatures(group).map(feature => ({ group, feature })))
  const byFeature = new Map(extraFeatures.map(({ group, feature }) => [feature.id, group]))
  const { patterned, hasPitch } = checkFlangeLayout(version, drawing, entities)
  const angles = new Set(groups.filter(group => group.countersink).map(group => group.id + '-' + angleId))
  if (countersink) angles.add(angleId)
  for (const item of patterned?.entities ?? []) {
    if (item.type === 'angular_dimension' && item.id.startsWith('pattern-')) angles.add(item.id)
  }
  if ((!countersink && entities.has(noteId)) ||
      drawing.entities.some(item => item.type === 'angular_dimension' && !angles.has(item.id ?? ''))) {
    throw new Error('法兰图版存在多余的锥形沉孔标注。')
  }
  const section = sectionReferences(version, drawing, entities)
  const circles = endCircles(recipe, entities, drawing.entities.filter(item => item.type === 'circle').length)
  const instances = circles.map((entity) => {
    const { throughHoleId, featureId } = entity
    const holeId = throughHoleId ?? entity.id
    const projection = section?.projections.get(holeId)
    const extra = byFeature.get(featureId)
    const sectionEntityIds = projection ? [...projection] : []
    if (extra) {
      const axis = flangeSectionAxisId(holeId)
      if (entities.has(axis)) sectionEntityIds.push(axis)
      sectionEntityIds.push(...groupDetails(extra))
    }
    return {
      id: entity.id, featureId, center: entity.center, radius: entity.radius, viewId: endView, entityId: entity.id,
      ...(throughHoleId && { throughHoleId }),
      ...(sectionEntityIds.length > 0 && { sectionEntityIds }),
    }
  })
  if (countersink) {
    const pitch = drawing.requirements?.find(item => item.id === 'pitch')
    const linked = new Set(pitch?.entities)
    if (instances.some(item => item.featureId === 'countersinks' && !linked.has(item.entityId)) ||
        !drawing.requirements?.find(item => item.id === 'thickness')?.entities.includes('cut-axis')) {
      throw new Error('锥形沉孔缺少分度圆或剖切线关联。')
    }
  }
  const absent = [
    ...(recipe.kind === 'blind' ? ['bore'] : []),
    ...(raisedFace ? [] : ['raised-face-diameter', 'raised-face-height']),
    ...(countersink ? ['counterbore-diameter', 'counterbore-depth'] : ['countersink-diameter', 'countersink-angle']),
    'countersink-depth',
  ]
  if (absent.some(id => entities.has(id + '-dimension') || drawing.requirements?.some(item => item.id === id))) {
    throw new Error('法兰回读存在与当前图版不符的内孔、凸台或沉孔标注。')
  }
  const characteristics = dimensions(recipe).map(({ id, featureId, parameter, name, nominal, viewId }) => {
    const requirement = drawing.requirements?.find(item => item.id === id)
    const dimensionId = id + '-dimension'
    const dimension = entities.get(dimensionId)
    const targets = instances.filter(item => item.featureId === featureId)
    const linked = new Set(requirement?.entities)
    if (linked.has('pitch-circle') !== (hasPitch && id === 'pitch')) throw new Error('主组分度圆与标注关联不匹配。')
    if (featureId === 'raised-face' && raisedFace) {
      const faceId = 'section-' + raisedFace.face
      if (!section?.projections.has(featureId) || !linked.has(faceId) || entities.get(faceId)?.type !== 'text') {
        throw new Error('凸台密封面缺少加工面或剖面关联。')
      }
    }
    const extra = byFeature.get(featureId)
    const sink = parameter.startsWith('countersink.') ? (extra ?? recipe).countersink : undefined
    const recess = sink ?? (parameter.startsWith('counterbore.') ? extra?.counterbore ?? counterbore : undefined)
    if (recess && (!linked.has('section-' + recess.face) ||
        targets.some(target => !target.throughHoleId || !linked.has(target.throughHoleId)))) {
      throw new Error(name + '缺少加工面或通孔关联。')
    }
    const angle = parameter === 'countersink.angleDegrees'
    const angleNote = extra ? extra.id + '-' + noteId : noteId
    if (angle && (linked.has(angleNote) !== (dimension?.type === 'angular_dimension') ||
        (extra && (dimension?.type !== 'angular_dimension' || dimension.expected !== nominal)))) {
      throw new Error('锥形沉孔全角标注与文字关联不匹配。')
    }
    const linear = dimension?.type === 'linear_dimension' && dimension.layer === 'DIMENSIONS' &&
      dimension.expected !== undefined && Math.abs(dimension.expected - nominal) <= Math.max(nominal, 1) * 1e-6
    if (!requirement || !linked.has(dimensionId) || (!angle && !linear) ||
        (featureId === 'body' && !section?.view.regions.every(item => linked.has(item.id) && linked.has(item.hatchId))) ||
        (!targets.length && featureId !== 'body') ||
        targets.some(target => !linked.has(target.entityId) || target.sectionEntityIds?.some(ref => !linked.has(ref)))) {
      throw new Error(name + '缺少图元或标注关联。')
    }
    const pitch = parameter === 'pitchDiameter'
    const characteristicId = drawingId + '/' + (extra ? extra.id + '/' : '') + parameter
    const pattern = featureId === 'holes' ? recipe : extra
    const holeSpec = pattern?.blindHole ?? pattern?.taperPin
    const group = pitch ? undefined : holeSpec
    const path = extra && typeof requirement.source === 'string' ? requirement.source : 'flange.recipe.' + parameter
    const viewIds = [endView]
    if (section && (!extra || targets.some(target => section.projections.has(target.throughHoleId ?? target.id)))) viewIds.push(sectionView)
    if (extra && detailGroups.includes(extra)) viewIds.push(extra.id + '-detail')
    return {
      id: characteristicId, name, featureId, requirementId: id, viewId, dimensionId,
      ...((group || extra) && { parameter }),
      nominal, unit: angle ? '°' : recipe.units, statement: requirement.statement,
      ...((section || extra || (hasPitch && id === 'pitch')) && { entityIds: requirement.entities, viewIds }),
      source: { path, original: group?.original ?? recess?.original ?? null, status: '待核对原始要求' },
      lowerDeviation: null, upperDeviation: null, lowerLimit: null, upperLimit: null,
      method: null, review: '待工程复核', instanceIds: targets.map(target => target.id),
      // The pitch circle is shared. Diameters and depths have one position per hole.
      positions: pitch || featureId === 'body' ? [{ id: characteristicId + '/group', instanceId: null }]
        : targets.map(target => ({ id: characteristicId + '/' + target.id, instanceId: target.id })),
    }
  })
  if (recipe.flatness) {
    const { face, tolerance, original } = recipe.flatness
    const id = drawingId + '/flatness.' + face
    const requirement = drawing.requirements?.find(item => item.id === 'flatness')
    if (!requirement) throw new Error('法兰缺少基体平面度要求。')
    characteristics.push({
      id, name: face === 'front' ? '基体正面平面度' : '基体背面平面度', featureId: 'body',
      requirementId: requirement.id, parameter: 'flatness.tolerance', dimensionId: 'flatness-dimension',
      viewId: sectionView, viewIds: [sectionView], entityIds: requirement.entities,
      nominal: tolerance, unit: recipe.units, statement: requirement.statement,
      source: { path: 'flange.recipe.flatness.tolerance', original: original ?? null, status: '待核对原始要求' },
      lowerDeviation: null, upperDeviation: null, lowerLimit: null, upperLimit: null,
      method: null, review: '待工程复核', instanceIds: [], positions: [{ id: id + '/group', instanceId: null }],
    })
  }
  if (recipe.position) characteristics.push(positionInspection(drawingId, recipe.position, drawing, characteristics))
  return {
    schemaVersion: 1, ruleVersion: section ? 'flange-section/1' : 'flange-end-view/1', drawingId, versionId, parentId: parentId ?? null,
    unit: recipe.units, views: [{ id: endView, name: '端视图', page: 1 }, ...(section ? [section.view] : []),
      ...detailGroups.map((group) => {
        let title = '沉孔孔轴详图'
        if (group.blindHole) title = '盲孔局部剖面'
        if (group.taperPin) title = '锥销孔孔轴详图'
        return { id: group.id + '-detail', name: group.id.toUpperCase() + ' ' + title, page: 1 }
      })],
    features: [
      { id: 'outer', name: '外圆' },
      ...(recipe.kind === 'blind' ? [] : [{ id: 'bore', name: '内孔' }]),
      { id: 'holes', name: holeType + '组', count: holeCount, startAngleDegrees: recipe.startAngleDegrees,
        ...(taperPin && { face: taperPin.face, datum: taperPin.datum, ratio: taperPin.ratio, specification: taperPin.specification }),
        ...(blindHole && { face: blindHole.face, depth: blindHole.depth, tipDepth: blindHole.tipDepth }),
        direction: recipe.direction, intervalDegrees: 360 / holeCount },
      ...extraFeatures.map(item => item.feature),
      ...(section ? [{ id: 'body', name: '法兰本体' }] : []),
      ...(counterbore ? [{ id: 'counterbores', name: '圆柱沉孔组', count: holeCount, face: counterbore.face }] : []),
      ...(countersink ? [{
        id: 'countersinks', name: '锥形沉孔组', count: holeCount, face: countersink.face,
        angleDegrees: countersink.angleDegrees, derivedDepth: countersinkDepth(countersink, recipe.holeDiameter),
      }] : []),
      ...(raisedFace ? [{ id: 'raised-face', name: '凸台密封面 RF', face: raisedFace.face }] : []),
    ],
    instances, characteristics,
  }
}
