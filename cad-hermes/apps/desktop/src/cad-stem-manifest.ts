/** Drawing and inspection projections of the same preliminary longitudinal stem profile. */
import { stemDatumLabel, stemDatumX, stemModel, type StemRecipe } from './cad-stem-model.ts'
import { stemProjection } from './cad-stem-views.ts'
import { stemSurfaces } from './cad-stem-surfaces.ts'
import { entityBounds } from './cad-sheet-bounds.ts'
import type { SquareRule } from './cad-rule-contract.ts'

export { stemRecipe, type StemRecipe } from './cad-stem-model.ts'

type Dimension = ReturnType<typeof stemModel>['dimensions'][number]
const viewId = 'longitudinal-profile'
const profileId = 'stem-profile'
const machiningVersion = 'stem-machining/1'

function datumReferences(recipe: StemRecipe, model: ReturnType<typeof stemModel>) {
  const roles = { design: '设计', measurement: '测量', assembly: '装配' }
  return (['design', 'measurement', 'assembly'] as const).flatMap((role) => {
    const face = recipe.datums?.[role]
    if (!face) return []
    const x = stemDatumX(recipe, face)
    const target = face === 'left' ? model.segments[0] : face === 'right' ? model.segments.at(-1)
      : model.shoulders.find(item => item.x === x)
    if (!target) throw new Error('基准面与轴段不匹配。')
    return [{
      role, face, x, featureId: target.id, entityId: 'stem-datum-' + role, path: 'stem.datums.' + role,
      statement: roles[role] + '基准  ' + stemDatumLabel(face) + '（距左端 ' + String(x) + ' mm，参考）',
    }]
  })
}

/**
 * @param rule Frozen release applying to the square across flats.
 * @returns Inspection version identifying both the machining model and enterprise release.
 */
export function squareRuleVersion(rule: SquareRule) {
  return `${machiningVersion}+square/v${rule.version}/${rule.releaseId}`
}

function projection(recipe: StemRecipe, rule?: SquareRule) {
  const model = stemProjection(stemModel(recipe))
  if (!rule) return model
  const index = rule.end === 'left' ? 0 : recipe.segments.length - 1
  const view = model.views.find(item => item.index === index && item.kind === 'square')
  const side = view?.requirements.find((_, i) => view.values[i]?.parameter === 'side')
  if (!side || view?.segment.square?.side !== rule.side) throw new Error('方头对边标注与企标快照不匹配。')
  side.source.status = `方头企标 · ${rule.series} · ${rule.operation} · 版本 ${rule.version} · ${rule.location} · 待工程复核`
  return model
}

function reviewNote(dimensions: Dimension[]) {
  const notices = ['草稿，待工程复核']
  if (dimensions.some(item => item.tolerance?.state === 'sample')) notices.push('样例公差来源待核')
  if (dimensions.some(item => item.tolerance?.state === 'review')) notices.push('存在未核定轴径公差')
  return notices.join(' · ')
}

function dimensionRequirement(item: Dimension) {
  const prefix = item.parameter === 'diameter' ? 'Ø' : ''
  let statement = item.name + ' ' + prefix + String(item.nominal)
  if (item.tolerance) statement += ' ' + item.tolerance.designation
  statement += ' mm'
  const source = { path: item.path, original: null, status: '待核对原始要求' }
  const scope = item.parameter === 'totalLength' ? 'reference' : 'required'
  return { id: 'req-' + item.id, statement, source, scope, entities: [profileId, item.id] }
}

function shoulderLines({ segments, views }: ReturnType<typeof stemProjection>) {
  // 仅核对主视加工投影。加工轮廓触及轴肩时，不能按实心圆轴补线。
  const cuts = views.flatMap(view => view.entities.filter(item => view.mainIds.includes(item.id)).map(entityBounds))
  return segments.flatMap((right, index) => {
    const left = segments[index - 1]
    if (!left) return []
    const x = right.start
    if (cuts.some(bounds => !bounds || (bounds[0] <= x && x <= bounds[2]))) return []
    // 封闭轮廓已覆盖大小径之间的上下两段。
    const radius = Math.min(left.radius, right.radius)
    return [{
      id: 'stem-shoulder-' + index, type: 'line', layer: 'OUTLINE', source: 'stem.segments',
      start: [x, -radius], end: [x, radius],
    }]
  })
}

/**
 * Make the common v1 drawing manifest, including editable projected dimensions.
 * @param recipe Validated stem segments from stemRecipe.
 * @param drawingId Drawing identity shared with the inspection record.
 * @param rule Frozen source of the selected end's across-flats dimension.
 * @returns Object for JSON serialization before parseLocalDrawing.
 */
export function stemManifest(recipe: StemRecipe, drawingId: string, rule?: SquareRule) {
  const model = projection(recipe, rule)
  const { profile, totalLength, maxRadius, gap, dimensions, views } = model
  const { surfaces, clearance } = stemSurfaces(model)
  const references = datumReferences(recipe, model)
  const source = 'stem.segments'
  const geometry = [
    { id: profileId, type: 'polyline', layer: 'OUTLINE', source, points: profile, closed: true },
    { id: 'stem-axis', type: 'line', layer: 'CENTER', source,
      start: [-gap / 2, 0], end: [Math.min(totalLength + gap / 2, 1e6), 0] },
    { id: 'stem-review', type: 'text', layer: 'NOTES', source,
      insert: [0, maxRadius + gap + clearance], height: gap / 4, text: reviewNote(dimensions) },
    ...references.map((item, index) => ({
      id: item.entityId, type: 'text', layer: 'NOTES', source: item.path, text: item.statement,
      insert: [0, maxRadius + clearance + gap + (references.length - index) * model.datumLineHeight], height: gap / 4,
    })),
  ]
  const measurements = dimensions.map(item => ({
    id: item.id, type: 'linear_dimension', layer: 'DIMENSIONS', source: item.path,
    start: item.start, end: item.end, base: item.base, angle: item.angle, expected: item.nominal,
  }))
  const entities = [
    ...geometry, ...measurements, ...surfaces.map(row => row.entity), ...views.flatMap(view => view.entities),
    ...shoulderLines(model),
  ]
  if (entities.length > 2000) throw new Error('阀杆主视及详图超过 2000 个图元，请核对加工特征数量。')
  return {
    version: 1, units: recipe.units, drawing_id: drawingId,
    title: views.length ? '阶梯阀杆主视及加工详图-待工程复核' : '阶梯阀杆主视图-待工程复核',
    layers: {
      OUTLINE: { color: 7, weight: 50 }, CENTER: { color: 7, weight: 25, linetype: 'CENTER' },
      DIMENSIONS: { color: 7, weight: 25 }, NOTES: { color: 7, weight: 25 },
      ...(views.length && {
        HIDDEN: { color: 7, weight: 25, linetype: 'DASHED' }, THREAD: { color: 7, weight: 25 },
        SECTION: { color: 7, weight: 50 }, HATCH: { color: 7, weight: 18 },
      }),
    },
    entities,
    requirements: [
      ...dimensions.map(dimensionRequirement), ...surfaces.map(row => row.requirement), ...views.flatMap(view => view.requirements),
      ...references.map(item => ({
        id: 'req-' + item.entityId, scope: 'reference', statement: item.statement,
        source: { path: item.path }, entities: [profileId, item.entityId],
      })),
    ],
  }
}

function inspectionLimits(tolerance: Dimension['tolerance']) {
  if (!tolerance || tolerance.state === 'review') {
    return { lowerDeviation: null, upperDeviation: null, lowerLimit: null, upperLimit: null }
  }
  return {
    lowerDeviation: (tolerance.lower - tolerance.nominal) / 1000,
    upperDeviation: (tolerance.upper - tolerance.nominal) / 1000,
    lowerLimit: tolerance.lower / 1000, upperLimit: tolerance.upper / 1000,
  }
}

/**
 * Link each characteristic to the same profile, projected dimension and source as the drawing.
 * @param recipe Validated stem segments from stemRecipe.
 * @param drawingId First version's request id, also used as the characteristic namespace.
 * @param rule Frozen source of the selected end's across-flats dimension.
 * @param legacyThreadGrades 仅在回读旧图时复现每项尺寸均附螺纹等级和完整代号的历史清单。
 * @returns Millimetre inspection sheet with μm lookup evidence and reference-only total length.
 */
export function stemInspection(recipe: StemRecipe, drawingId: string, rule?: SquareRule, legacyThreadGrades = false) {
  const model = projection(recipe, rule)
  const { segments, shoulders, totalLength, dimensions, views } = model
  const baseVersion = views.length ? machiningVersion : 'stem-profile/1'
  const ruleVersion = rule ? squareRuleVersion(rule) : baseVersion
  const features = [
    { id: 'stem', type: 'stem', name: '阶梯阀杆', totalLength, datum: null,
      ...(recipe.datums && { datums: datumReferences(recipe, model) }) },
    ...segments, ...shoulders,
  ]
  const instances = features.map(feature => ({
    id: feature.id, featureId: feature.id, viewId, entityId: profileId,
  }))
  const characteristics = dimensions.map((item) => {
    const requirement = dimensionRequirement(item)
    const { featureId, name, nominal, tolerance, parameter } = item
    const id = drawingId + '/' + item.id
    const reference = requirement.scope === 'reference'
    return {
      id, featureId, name, parameter, requirementId: requirement.id, viewId, dimensionId: item.id,
      statement: requirement.statement, source: requirement.source, reference,
      nominal, unit: recipe.units, designation: tolerance?.designation ?? null,
      tolerance, ...inspectionLimits(tolerance), method: null, review: '待工程复核',
      instanceIds: [featureId], positions: reference ? [] : [{ id: id + '/' + featureId, instanceId: featureId }],
    }
  })
  const finishes = stemSurfaces(model).surfaces.map(({ entity, requirement, featureId, name }) => {
    const id = drawingId + '/' + entity.id
    return {
      id, featureId, name, parameter: 'roughness', requirementId: requirement.id, viewId, dimensionId: entity.id,
      statement: requirement.statement, source: requirement.source, reference: false,
      nominal: entity.value, unit: entity.unit, designation: null, tolerance: null, ...inspectionLimits(null),
      method: null, review: '待工程复核', instanceIds: [featureId], entityIds: requirement.entities,
      positions: [{ id: id + '/' + featureId, instanceId: featureId }],
    }
  })
  const machining = views.map((view) => {
    const { id, index, segment, kind, title, source } = view
    const end = kind === 'slot' ? null : index === 0 ? 'left' : 'right'
    const specification = segment.thread ?? segment.slot ?? segment.square ?? segment.centerHole ?? segment.chamfer
    return {
      id, type: kind, name: title, segmentId: segment.id, end, specification, source,
      ...(segment.slot && { centerDistance: Math.round((segment.slot.totalLength - segment.slot.width) * 1000) / 1000 }),
      ...(segment.thread && { gaugeResult: null, gaugeId: null }),
    }
  })
  const measurements = views.flatMap(view => view.values.map((value, index) => {
    const requirement = view.requirements[index]
    if (!requirement) throw new Error('阀杆加工尺寸缺少对应检验要求。')
    const { name, parameter, nominal, unit, dimensionId } = value
    const independent = view.segment.thread && parameter !== 'pitch' && !legacyThreadGrades
    const id = drawingId + '/' + view.id + '/' + parameter
    const position = { id: id + '/' + view.id, instanceId: view.id }
    const { square } = view.segment
    const reference = requirement.scope === 'reference'
    const positions = square && parameter === 'side'
      ? [0, 90].map(offset => ({
        ...position, id: position.id + '/' + String(offset), angleDegrees: square.angleDegrees + offset,
      }))
      : [position]
    return {
      id, featureId: view.id, name, parameter, requirementId: requirement.id, viewId: view.viewId, dimensionId,
      statement: independent ? `${view.title} · ${name} ${nominal} ${unit}` : requirement.statement,
      source: requirement.source, reference,
      nominal, unit, designation: independent ? null : view.segment.thread?.grade ?? null,
      tolerance: null, ...inspectionLimits(null), method: null, review: '待工程复核',
      instanceIds: [view.id], positions: reference ? [] : positions,
      entityIds: requirement.entities, viewIds: [viewId, view.viewId],
    }
  }))
  return {
    schemaVersion: 1, ruleVersion, drawingId, versionId: drawingId,
    unit: recipe.units, views: [{ id: viewId, name: '主视图', page: 1 },
      ...views.map(view => ({ id: view.viewId, name: view.title, page: 1, entityIds: view.detailIds }))],
    features: [...features, ...machining],
    instances: [...instances, ...views.map(view => ({
      id: view.id, featureId: view.id, viewId: view.viewId, entityId: view.entityId,
      entityIds: view.detailIds, mainEntityIds: [profileId, ...view.mainIds],
    }))],
    characteristics: [...characteristics, ...finishes, ...measurements],
  }
}
