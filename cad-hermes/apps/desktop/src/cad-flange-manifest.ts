import { z } from 'zod'
import { flangeBatches, flangeGeometryIssue, flangeInstanceId, taperPinDiameters, type FlangeRecipe } from './cad-flange.ts'
import { flangePitchCircle, flangeSection, flangeSectionAxisId, flangeSectionEntities } from './cad-flange-section.ts'
import { groupViews } from './cad-flange-group-views.ts'
import { flangePatternViews } from './cad-flange-pattern.ts'
import { taperLabels } from './cad-flange-taper-section.ts'
import { flangeFlatness } from './cad-flange-flatness.ts'
import { flangePosition, positionRequirement } from './cad-flange-position.ts'
import { flangePositionGeometry } from './cad-flange-position-geometry.ts'

const size = z.number().positive().max(1e6)
const primaryRecipe = z.strictObject({
  units: z.literal('mm'),
  outerDiameter: size,
  boreDiameter: z.number().nonnegative().max(1e6),
  pitchDiameter: size,
  holeDiameter: size,
  holeCount: z.number().int().min(1).max(1994),
  startAngleDegrees: z.number().min(-360).max(360),
  direction: z.enum(['clockwise', 'counterclockwise']),
  thickness: size.optional(),
  position: flangePosition.optional(),
  flatness: z.strictObject({
    face: z.enum(['front', 'back'], { error: '请选择平面度控制的基体正面或背面。' }),
    tolerance: z.number({ error: '请填写平面度公差（mm）。' }),
    original: z.string().trim().min(1).max(256).optional(),
  }).optional(),
  taperPin: z.strictObject({
    face: z.enum(['front', 'back'], { error: '请选择锥销孔大端所在面。' }),
    datum: z.enum(['small', 'large'], { error: '请选择锥销孔标称直径基准端。' }),
    ratio: z.number().positive(),
    specification: z.string().trim().min(1).max(40),
    original: z.string().trim().min(1).max(256).optional(),
  }).optional(),
  blindHole: z.strictObject({
    face: z.enum(['front', 'back'], { error: '请选择盲孔加工面。' }),
    depth: z.number({ error: '请补充盲孔圆柱深。' }),
    tipDepth: z.number({ error: '请补充钻尖深，平底填 0。' }),
    original: z.string().trim().min(1).max(256).optional(),
  }).optional(),
  counterbore: z.strictObject({
    diameter: size,
    depth: size,
    face: z.enum(['front', 'back'], { error: '请选择沉孔加工面。' }),
    original: z.string().trim().min(1).max(256).optional(),
  }).optional(),
  countersink: z.strictObject({
    diameter: size,
    angleDegrees: z.number().gt(0).lt(180),
    face: z.enum(['front', 'back'], { error: '请选择锥形沉孔加工面。' }),
    original: z.string().trim().min(1).max(256).optional(),
  }).optional(),
  kind: z.enum(['blind', 'bored']).optional(),
  raisedFace: z.strictObject({
    diameter: size,
    height: size,
    face: z.enum(['front', 'back'], { error: '请选择凸台密封面所在的加工面。' }),
  }).optional(),
})

const additionalGroup = primaryRecipe.pick({
  holeCount: true, holeDiameter: true, pitchDiameter: true, startAngleDegrees: true, direction: true, blindHole: true,
  counterbore: true, countersink: true, taperPin: true,
}).extend({ id: z.string().regex(/^g[1-9]\d{0,5}$/u) })

export const flangeRecipe = primaryRecipe.extend({
  additionalGroups: z.array(additionalGroup).max(1993).optional(),
}).superRefine((recipe, context) => {
  const issue = flangeGeometryIssue(recipe)
  if (issue) context.addIssue({ code: 'custom', message: issue })
})

export const flangeVersion = z.strictObject({
  drawingId: z.uuid(),
  parentId: z.uuid().optional(),
  recipe: flangeRecipe,
})
export type FlangeVersion = z.infer<typeof flangeVersion>

function checkedBatches(recipe: FlangeRecipe) {
  const issue = flangeGeometryIssue(recipe)
  if (issue) throw new Error(issue)
  return flangeBatches({ ...recipe, additionalGroups: undefined, position: undefined }, 1994)
}

const source = '法兰端视参数'

function endView(recipe: FlangeRecipe) {
  const batches = checkedBatches(recipe).filter(batch => recipe.thickness === undefined || batch.id !== 'dimensions')
  const entities = batches.flatMap(batch => batch.operations.map((op, index) => {
    const layer = batch.id.toUpperCase()
    if (op.type === 'circle') {
      const id = batch.id === 'holes' ? flangeInstanceId(index, recipe.holeCount) : op.id
      return { ...op, id, layer, source }
    }
    const horizontal = op.axis === 'x'
    const base: [number, number] = horizontal ? [op.start[0], op.offset] : [op.offset, op.start[1]]
    const axis = horizontal ? 0 : 1
    return { id: op.id, layer, source, type: 'linear_dimension' as const,
      start: op.start, end: op.end, base, angle: horizontal ? 0 : 90,
      expected: Math.abs(op.end[axis] - op.start[axis]) }
  }))
  if (recipe.raisedFace) entities.push({
    type: 'circle', id: 'raised-face', center: [0, 0], radius: recipe.raisedFace.diameter / 2,
    layer: 'RAISED_FACE', source: 'flange.recipe.raisedFace',
  })
  return entities
}

function linkedRequirements(recipe: FlangeRecipe, holes: string[], recesses: string[], section: ReturnType<typeof flangeSection>,
  pitchCircle: boolean) {
  const { outerDiameter, boreDiameter, holeDiameter, pitchDiameter, thickness, counterbore, countersink, blindHole, raisedFace } = recipe
  const regions = section?.regions ?? []
  const links = (region: typeof regions[number]) => [region.id, region.hatchId]
  const outer = regions.filter(item => item.boundary === 'outer' || item.boundary === 'both').flatMap(links)
  const bore = regions.filter(item => item.boundary === 'bore' || item.boundary === 'both').flatMap(links)
  const primary = new Set(holes)
  const cut = regions.filter(region => (region.holeId && primary.has(region.holeId)) ||
    region.holeIds?.some(id => primary.has(id))).flatMap(links)
  const axes = section?.axes.filter(item => primary.has(item.holeId)) ?? []
  const projected = pitchCircle ? ['pitch-circle', ...axes.map(item => flangeSectionAxisId(item.holeId))] : []
  if (recipe.additionalGroups?.length) projected.push('primary-pattern-note')
  const dimensions = [
    { id: 'outer', label: '外径', value: outerDiameter, targets: ['outer', ...outer] },
    ...(recipe.kind === 'blind' ? [] : [{ id: 'bore', label: '内孔', value: boreDiameter, targets: ['bore', ...bore] }]),
    { id: 'hole', label: blindHole ? '盲孔孔径' : '孔径', value: holeDiameter, targets: [...holes, ...cut] },
    { id: 'pitch', label: '分度圆直径', value: pitchDiameter, targets: [...holes, ...recesses, ...projected, ...cut] },
  ]
  const requirements = dimensions.map(item => ({
    id: item.id, statement: item.label + ' Ø' + String(item.value) + ' mm', source, scope: 'required',
    entities: [...item.targets, item.id + '-dimension'],
  }))
  if (recipe.taperPin) {
    const labels = taperLabels(recipe, recipe.taperPin)
    const targets = [...holes, ...recesses, ...cut, 'section-front', 'section-back', 'taper-pin-note']
    const diameter = requirements.find(item => item.id === 'hole')
    if (diameter) {
      diameter.statement = labels.nominal
      diameter.source = 'flange.recipe.holeDiameter'
      diameter.entities = [...targets, 'hole-dimension']
    }
    requirements.push({
      id: 'taper-other', statement: labels.other,
      source: 'flange.recipe.taperPin.otherDiameter', scope: 'required', entities: [...targets, 'taper-other-dimension'],
    })
  }
  if (blindHole) {
    const { depth, tipDepth, face } = blindHole
    const side = face === 'front' ? '正面' : '背面'
    const targets = [...holes, ...cut, 'section-' + face, 'blind-hole-note']
    const diameter = requirements.find(item => item.id === 'hole')
    if (diameter) {
      diameter.statement = `${holes.length}×${side}盲孔 Ø${holeDiameter} mm`
      diameter.entities = [...targets, 'hole-dimension']
    }
    requirements.push({
      id: 'blind-depth', statement: `盲孔圆柱深 ${depth} mm，自基体${side}起算${tipDepth ? '，不含钻尖' : '，平底'}`,
      source: 'flange.recipe.blindHole.depth', scope: 'required', entities: [...targets, 'blind-depth-dimension'],
    })
    if (tipDepth) requirements.push({
      id: 'blind-tip-depth', statement: `${side}盲孔钻尖深 ${tipDepth} mm，自圆柱段底部起算`,
      source: 'flange.recipe.blindHole.tipDepth', scope: 'required', entities: [...targets, 'blind-tip-depth-dimension'],
    })
  }
  if (thickness !== undefined) {
    requirements.push({
      id: 'thickness', statement: raisedFace ? `基体净厚 ${thickness} mm（不含凸台高度）` : `法兰厚度 ${thickness} mm`,
      source: 'flange.recipe.thickness', scope: 'required',
      entities: ['cut-axis', ...regions.flatMap(links), 'thickness-dimension'],
    })
  }
  if (counterbore) {
    const face = counterbore.face === 'front' ? '正面' : '背面'
    const targets = [...holes, ...recesses, ...cut, 'section-' + counterbore.face]
    requirements.push({
      id: 'counterbore-diameter', statement: `${face}圆柱沉孔直径 Ø${counterbore.diameter} mm`,
      source: 'flange.recipe.counterbore.diameter', scope: 'required', entities: [...targets, 'counterbore-diameter-dimension'],
    }, {
      id: 'counterbore-depth', statement: `圆柱沉孔深度 ${counterbore.depth} mm，自${face}起算`,
      source: 'flange.recipe.counterbore.depth', scope: 'required', entities: [...targets, 'counterbore-depth-dimension'],
    })
  }
  if (countersink) {
    const face = countersink.face === 'front' ? '正面' : '背面'
    const targets = [...holes, ...recesses, ...cut, 'section-' + countersink.face]
    requirements.push({
      id: 'countersink-diameter', statement: `${face}锥形沉孔大端直径 Ø${countersink.diameter} mm`,
      source: 'flange.recipe.countersink.diameter', scope: 'required', entities: [...targets, 'countersink-diameter-dimension'],
    }, {
      id: 'countersink-angle', statement: `${face}锥形沉孔全角 ${countersink.angleDegrees}°`,
      source: 'flange.recipe.countersink.angleDegrees', scope: 'required',
      entities: [...targets, 'countersink-note', 'countersink-angle-dimension'],
    })
  }
  if (raisedFace) {
    const face = raisedFace.face === 'front' ? '正面' : '背面'
    const targets = ['raised-face', ...regions.filter(item => item.raisedFace).flatMap(links), 'section-' + raisedFace.face]
    requirements.push({
      id: 'raised-face-diameter', statement: `${face}凸台密封面直径 Ø${raisedFace.diameter} mm`,
      source: 'flange.recipe.raisedFace.diameter', scope: 'required', entities: [...targets, 'raised-face-diameter-dimension'],
    }, {
      id: 'raised-face-height', statement: `凸台高度 ${raisedFace.height} mm，自基体${face}起算`,
      source: 'flange.recipe.raisedFace.height', scope: 'required', entities: [...targets, 'raised-face-height-dimension'],
    })
  }
  return requirements
}

/** Validate and project the same complete entity set for the draft preview and the delivered drawing. */
export function flangeDrawingViews(recipe: FlangeRecipe, patterns = true, endPitch = true) {
  const { counterbore, countersink } = recipe
  const end = endView(recipe)
  // Place crowded labels between the rim and the next overall dimension.
  if (endPitch && !recipe.thickness && !recipe.additionalGroups?.length) {
    const hole = end.find(item => item.id === 'hole-dimension')
    if (hole?.type === 'linear_dimension') {
      const size = recipe.outerDiameter
      const x = (hole.start[0] + hole.end[0]) / 2
      if (hole.base[1] >= size * 0.45) hole.base[1] = size * 0.535
      else if (hole.start[1] < 0 && Math.hypot(x, hole.base[1]) <= recipe.boreDiameter / 2 + size * 0.06) {
        hole.base[1] = -size * 0.55
      }
    }
  }
  const holes = end.filter(item => item.type === 'circle').filter(circle => circle.layer === 'HOLES')
  const { taperPin } = recipe
  const recess = taperPin ? { diameter: taperPinDiameters(recipe).large, face: taperPin.face } : countersink ?? counterbore
  const recessType = taperPin ? 'taper-pin' : countersink ? 'countersink' : 'counterbore'
  const layer = taperPin ? 'TAPER_PIN' : recessType.toUpperCase()
  const recesses = recess ? holes.map(hole => ({
    id: recessType + '-' + hole.id, type: 'circle' as const, center: hole.center, radius: recess.diameter / 2,
    layer, source: 'flange.recipe.' + (taperPin ? 'taperPin' : recessType),
  })) : []
  const section = flangeSection(recipe)
  const views = groupViews(recipe, section)
  const flatness = section && flangeFlatness(recipe, section)
  const projections = [...end, ...recesses, ...(section ? flangeSectionEntities(recipe, section) : []),
    ...(flatness ? [flatness.frame, flatness.leader] : []),
    ...views.flatMap(view => view.entities)]
  const position = flangePositionGeometry(recipe, projections)
  const annotated = [...projections, ...position]
  const directions = patterns ? flangePatternViews(recipe, annotated) : []
  const entities = [...annotated, ...directions.flatMap(view => view.entities)]
  if (entities.length > 2000) throw new Error('法兰端视及全剖图元超过 2000 个，请核对孔数。')
  // A full legacy end view can already occupy all 2000 slots with holes and native dimensions.
  const addPitch = !section && endPitch && entities.length < 2000
  if (addPitch) entities.push(flangePitchCircle(recipe))
  return { entities, holes, recesses, recess, layer, section, views, directions, addPitch, flatness, position }
}

/**
 * Build the original end view, adding an A-A full section when thickness is specified.
 * @param version Millimetre parameters and drawing identity resolved in Main.
 * @param patterns Include direction diagrams unless verifying a historical drawing.
 * @param endPitch Include the primary pitch circle in standalone end views created with current templates.
 * @returns Drawing entities and shared requirements for the local drawing parser.
 */
export function flangeManifest(version: FlangeVersion, patterns = true, endPitch = true) {
  const { recipe, drawingId } = version
  const { holeCount, taperPin, raisedFace } = recipe
  const { entities, holes, recesses, recess, layer, section, views, directions, addPitch, flatness, position } =
    flangeDrawingViews(recipe, patterns, endPitch)
  const requirements = linkedRequirements(recipe, holes.map(item => item.id), recesses.map(item => item.id), section,
    !!section || addPitch)
  requirements.push(...views.flatMap(view => view.requirements))
  requirements.push(...directions.map(view => view.requirement))
  if (flatness && recipe.flatness) {
    const { face, tolerance } = recipe.flatness
    const name = face === 'front' ? '基体正面平面度' : '基体背面平面度'
    requirements.push({
      id: 'flatness', statement: name + ' ' + String(tolerance) + ' mm',
      source: flatness.frame.source, scope: 'required',
      entities: ['section-' + face, flatness.leader.targetId, flatness.leader.id, flatness.frame.id],
    })
  }
  if (recipe.position) requirements.push(positionRequirement(recipe.position, requirements, position))
  const rear = recess?.face === 'back'
  const backFace = raisedFace?.face === 'back'
  const part = recipe.kind === 'blind' ? '盲法兰' : '法兰'
  const group = taperPin ? '锥销孔' : recipe.blindHole ? '盲孔' : '孔'
  const total = holeCount + (recipe.additionalGroups ?? []).reduce((sum, item) => sum + item.holeCount, 0)
  const pattern = views.length ? `${views.length + 1}组${total}孔` : `${holeCount}${group}`
  const title = `${part}端视图-${pattern}${raisedFace ? '-RF' : ''}${section ? '-A-A全剖' : ''}`
  const holeLayer = recipe.blindHole?.face === 'back'
    ? { color: 7, weight: 25, linetype: 'DASHED' }
    : { color: 7, weight: 50 }
  return {
    version: 1, units: 'mm', drawing_id: drawingId, title,
    layers: {
      OUTLINE: { color: 7, weight: 50 }, HOLES: holeLayer, DIMENSIONS: { color: 7, weight: 25 },
      ...(addPitch && !views.length && { CENTER: { color: 7, weight: 18, linetype: 'CENTER' } }),
      ...(directions.length && !section && !views.length && { NOTES: { color: 7, weight: 25 } }),
      ...(views.length && {
        HOLES_EXTRA: { color: 7, weight: 50 }, HOLES_REAR: { color: 7, weight: 25, linetype: 'DASHED' },
        ...(recipe.additionalGroups?.some(group => group.taperPin) && {
          TAPER_EXTRA: { color: 7, weight: 50 }, TAPER_REAR: { color: 7, weight: 25, linetype: 'DASHED' },
        }),
        ...(recipe.additionalGroups?.some(group => group.counterbore || group.countersink) && {
          RECESS_EXTRA: { color: 7, weight: 50 }, RECESS_REAR: { color: 7, weight: 25, linetype: 'DASHED' },
        }),
        CENTER: { color: 7, weight: 18, linetype: 'CENTER' }, NOTES: { color: 7, weight: 25 },
      }),
      ...(recess && { [layer]: {
        color: 7, weight: rear ? 25 : 50, linetype: rear ? 'DASHED' : 'CONTINUOUS',
      } }),
      ...(raisedFace && { RAISED_FACE: { color: 7, weight: backFace ? 25 : 50, linetype: backFace ? 'DASHED' : 'CONTINUOUS' } }),
      ...(section && {
        SECTION: { color: 7, weight: 50 }, HATCH: { color: 7, weight: 18 }, CUT: { color: 7, weight: 50 },
        CENTER: { color: 7, weight: 18, linetype: 'CENTER' }, NOTES: { color: 7, weight: 25 },
      }),
    },
    entities, requirements,
  }
}
