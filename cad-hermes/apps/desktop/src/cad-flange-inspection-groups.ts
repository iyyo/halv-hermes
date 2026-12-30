import { isDeepStrictEqual } from 'node:util'
import { countersinkDepth, flangeBatches, flangeInstanceId, taperPinDiameters, type FlangeHoleGroup, type FlangeRecipe } from './cad-flange.ts'
import { sectionCenters } from './cad-flange-groups.ts'
import { flangeManifest, type FlangeVersion } from './cad-flange-manifest.ts'
import type { parseLocalDrawing } from './cad-local-drawing.ts'

type Entities = ReadonlyMap<string | undefined, ReturnType<typeof parseLocalDrawing>['entities'][number]>
const endView = 'end-view'
const sectionView = 'section-aa'
const primaryNote = 'primary-pattern-note'

function patternId(id: string | undefined) {
  return id?.startsWith('pattern-') === true
}

function patternRecord(item: { id?: string | undefined; source?: unknown }) {
  return patternId(item.id) || (typeof item.source === 'string' && item.source.endsWith('.startAngleDegrees'))
}

/** 旧图没有方向示意。出现任一示意图元或关联时，按整套孔组复核，禁止混入加工要求。 */
export function checkPatternViews(version: FlangeVersion, drawing: ReturnType<typeof parseLocalDrawing>, entities: Entities) {
  const rows = drawing.entities.filter(patternRecord)
  const links = drawing.requirements?.filter(item => patternRecord(item) || item.entities.some(patternId)) ?? []
  if (!rows.length && !links.length) return
  const current = flangeManifest(version, true, entities.has('pitch-circle'))
  const expected = current.entities.filter(item => patternId(item.id))
  const requirements = current.requirements.filter(item => patternId(item.id))
  const actual = new Map(links.map(item => [item.id, item]))
  if (!expected.length || rows.length !== expected.length || links.length !== requirements.length ||
      !isDeepStrictEqual(expected.map(item => entities.get(item.id)), JSON.parse(JSON.stringify(expected))) ||
      requirements.some(item => !isDeepStrictEqual(actual.get(item.id), item)) ||
      !isDeepStrictEqual(drawing.layers?.NOTES, current.layers.NOTES) ||
      !isDeepStrictEqual(drawing.layers?.DIMENSIONS, current.layers.DIMENSIONS)) {
    throw new Error('法兰首孔角方向示意、图层或参考要求与当前图版不匹配。')
  }
  return current
}

/** Verify the complete layout for feature types that cannot be validated from hole counts alone. */
export function checkFlangeLayout(version: FlangeVersion, drawing: ReturnType<typeof parseLocalDrawing>, entities: Entities) {
  const { recipe } = version
  const { blindHole, taperPin, additionalGroups: groups = [] } = recipe
  const patterned = checkPatternViews(version, drawing, entities)
  const hasPitch = entities.has('pitch-circle')
  if (hasPitch && (drawing.layers?.CENTER?.linetype !== 'CENTER' ||
      entities.get('pitch-circle')?.source !== '法兰端视参数')) throw new Error('分度圆来源或 CENTER 中心线不匹配。')
  const control = recipe.position ? '位置度' : recipe.flatness ? '平面度' : undefined
  if (!control && (drawing.entities.some(item => item.type === 'feature_control_frame' || item.type === 'leader' ||
      item.type === 'datum_feature' || /^(position|flatness)-/u.test(item.id ?? '')) ||
      drawing.requirements?.some(item => item.id === 'flatness' || item.id === 'position'))) {
    throw new Error('当前法兰没有平面度或位置度要求，请核对形位标注。')
  }
  if (blindHole || taperPin || groups.length || control) {
    const expected = patterned ?? (control ? flangeManifest(version) :
      groupInspectionLayout(recipe, entities, flangeManifest(version, false, hasPitch)))
    const requirements = new Map(drawing.requirements?.map(item => [item.id, item]))
    // Match by ID in canonical order, normalizing signed zero as on disk.
    const ordered = orderedProjection(expected.entities, entities)
    const layers = Object.entries(expected.layers).filter(([key]) => control || groups.length ||
      key === 'HOLES' || key === 'TAPER_PIN')
    if (ordered.length !== drawing.entities.length || !isDeepStrictEqual(ordered, JSON.parse(JSON.stringify(expected.entities))) ||
        layers.some(([key, layer]) => !isDeepStrictEqual({ linetype: 'CONTINUOUS', ...drawing.layers?.[key] },
          { linetype: 'CONTINUOUS', ...layer })) ||
        drawing.requirements?.length !== expected.requirements.length ||
        expected.requirements.some(item => !isDeepStrictEqual(requirements.get(item.id), item))) {
      const feature = control ?? (groups.length ? '多组孔' : flangeHoleName(recipe))
      throw new Error(feature + '加工面、剖面、尺寸或图元关联与当前图版不匹配。')
    }
  } else if (drawing.entities.some(item => item.layer === 'TAPER_PIN' || /^(blind|taper)-/u.test(item.id ?? '')) ||
      drawing.requirements?.some(item => /^(blind|taper)-/u.test(item.id))) {
    throw new Error('通孔图版存在多余的盲孔或锥销孔标注。')
  }
  return { patterned, hasPitch }
}

/**
 * 旧版主组分度圆仅关联孔位、剖面和标注。检验清单按同一条要求复算并整表核对。
 * @param recipe 当前图版的法兰参数。
 * @param entities 按 ID 索引的实存图元。
 * @param current 由参数生成的现行图元和要求。
 * @returns 整图校验使用的预期布局。
 */
export function groupInspectionLayout(recipe: FlangeRecipe, entities: Entities, current: ReturnType<typeof flangeManifest>) {
  const groups = recipe.additionalGroups
  if (entities.has(primaryNote) || groups?.length !== 1 || entities.size + 1 !== current.entities.length) return current

  // 已归档的双组旧版中，A-A 仅切主组通孔，背面钻尖盲孔另有局部剖面。
  const extra = groups[0]
  if (recipe.kind === 'blind' || recipe.raisedFace || recipe.blindHole || recipe.taperPin || recipe.counterbore ||
      recipe.countersink || extra?.blindHole?.face !== 'back' || extra.blindHole.tipDepth <= 0 ||
      sectionCenters(extra, recipe.startAngleDegrees).length) return current

  return {
    ...current,
    entities: current.entities.filter(item => item.id !== primaryNote),
    requirements: current.requirements.map((item) => {
      if (item.id !== 'pitch') return item
      return { ...item, entities: item.entities.filter(id => id !== primaryNote) }
    }),
  }
}

/**
 * @param group 首组或附加孔组。
 * @returns 特征和测点共用的孔型名称。
 */
export function flangeHoleName(group: FlangeRecipe | FlangeHoleGroup) {
  if (group.taperPin) return '锥销孔'
  return group.blindHole ? '盲孔' : '通孔'
}

function diameterName(group: FlangeRecipe | FlangeHoleGroup) {
  if (!group.taperPin) return flangeHoleName(group) + '直径'
  return group.taperPin.datum === 'small' ? '锥销孔小端直径' : '锥销孔大端直径'
}

export function groupFeatures(group: FlangeHoleGroup) {
  const { id, holeCount, startAngleDegrees, direction, blindHole, counterbore, countersink, taperPin } = group
  const label = id.toUpperCase() + ' '
  const holes = {
    id: id + '-holes', name: label + flangeHoleName(group) + '组',
    count: holeCount, startAngleDegrees, direction, intervalDegrees: 360 / holeCount,
    ...(blindHole && { face: blindHole.face, depth: blindHole.depth, tipDepth: blindHole.tipDepth }),
    ...(taperPin && { face: taperPin.face, datum: taperPin.datum, ratio: taperPin.ratio, specification: taperPin.specification }),
  }
  if (counterbore) return [holes, {
    id: id + '-counterbores', name: label + '圆柱沉孔组', count: holeCount, face: counterbore.face,
  }]
  if (countersink) return [holes, {
    id: id + '-countersinks', name: label + '锥形沉孔组', count: holeCount, face: countersink.face,
    angleDegrees: countersink.angleDegrees, derivedDepth: countersinkDepth(countersink, group.holeDiameter),
  }]
  return [holes]
}

export function groupDetails(group: FlangeHoleGroup) {
  const detail = group.id + '-detail'
  if (group.blindHole) return [detail + '-section', detail + '-hatch', detail + '-axis']
  if (!group.counterbore && !group.countersink && !group.taperPin) return []
  return [detail + '-left-section', detail + '-left-hatch', detail + '-right-section', detail + '-right-hatch', detail + '-axis']
}

export function dimensions(recipe: FlangeRecipe) {
  const profile = recipe.thickness === undefined ? endView : sectionView
  const { blindHole, thickness } = recipe
  const list = [
    { id: 'outer', featureId: 'outer', parameter: 'outerDiameter', name: '外径', nominal: recipe.outerDiameter, viewId: endView },
    ...(recipe.kind === 'blind' ? [] : [
      { id: 'bore', featureId: 'bore', parameter: 'boreDiameter', name: '内孔直径', nominal: recipe.boreDiameter, viewId: profile },
    ]),
    { id: 'hole', featureId: 'holes', parameter: 'holeDiameter', name: diameterName(recipe),
      nominal: recipe.holeDiameter, viewId: profile },
    { id: 'pitch', featureId: 'holes', parameter: 'pitchDiameter', name: '分度圆直径', nominal: recipe.pitchDiameter, viewId: endView },
  ]
  function add(id: string, featureId: string, parameter: string, name: string, nominal: number, viewId: string = profile) {
    list.push({ id, featureId, parameter, name, nominal, viewId })
  }
  if (recipe.thickness !== undefined) {
    add('thickness', 'body', 'thickness', recipe.raisedFace ? '基体净厚' : '法兰厚度', recipe.thickness)
  }
  if (blindHole) {
    add('blind-depth', 'holes', 'blindHole.depth', '盲孔圆柱深', blindHole.depth)
    if (blindHole.tipDepth > 0) add('blind-tip-depth', 'holes', 'blindHole.tipDepth', '盲孔钻尖深', blindHole.tipDepth)
  }
  function otherEnd(group: FlangeRecipe | FlangeHoleGroup, prefix: string, label: string, viewId: string) {
    if (!group.taperPin) return
    const smallDatum = group.taperPin.datum === 'small'
    const { small, large } = taperPinDiameters({ ...group, thickness })
    add(prefix + 'taper-other', prefix + 'holes', 'taperPin.otherDiameter',
      label + (smallDatum ? '锥销孔大端直径' : '锥销孔小端直径'), smallDatum ? large : small, viewId)
  }
  otherEnd(recipe, '', '', profile)
  function recessDimensions({ counterbore, countersink }: FlangeRecipe | FlangeHoleGroup, prefix: string, label: string, viewId: string) {
    if (counterbore) {
      const feature = prefix + 'counterbores'
      add(prefix + 'counterbore-diameter', feature, 'counterbore.diameter', label + '沉孔直径', counterbore.diameter, viewId)
      add(prefix + 'counterbore-depth', feature, 'counterbore.depth', label + '沉孔深度', counterbore.depth, viewId)
    }
    if (countersink) {
      const feature = prefix + 'countersinks'
      add(prefix + 'countersink-diameter', feature, 'countersink.diameter', label + '锥形沉孔大端直径', countersink.diameter, viewId)
      add(prefix + 'countersink-angle', feature, 'countersink.angleDegrees', label + '锥形沉孔全角', countersink.angleDegrees, viewId)
    }
  }
  recessDimensions(recipe, '', '', profile)
  if (recipe.raisedFace) {
    const { diameter, height } = recipe.raisedFace
    add('raised-face-diameter', 'raised-face', 'raisedFace.diameter', '凸台密封面直径', diameter)
    add('raised-face-height', 'raised-face', 'raisedFace.height', '凸台高度', height)
  }
  for (const group of recipe.additionalGroups ?? []) {
    const prefix = group.id + '-'
    const featureId = prefix + 'holes'
    const label = group.id.toUpperCase() + ' '
    const blind = group.blindHole
    const detail = prefix + 'detail'
    add(prefix + 'hole', featureId, 'holeDiameter', label + diameterName(group), group.holeDiameter, group.taperPin ? detail : endView)
    add(prefix + 'pitch', featureId, 'pitchDiameter', label + '分度圆直径', group.pitchDiameter, endView)
    otherEnd(group, prefix, label, detail)
    recessDimensions(group, prefix, label, detail)
    if (blind) {
      add(prefix + 'blind-depth', featureId, 'blindHole.depth', label + '盲孔圆柱深', blind.depth, detail)
      if (blind.tipDepth > 0) add(prefix + 'blind-tip-depth', featureId, 'blindHole.tipDepth', label + '盲孔钻尖深', blind.tipDepth, detail)
    }
  }
  return list
}

type Center = readonly [number, number]

function matchesCenter(entities: Entities, id: string, actual: Center, expected: readonly number[]) {
  const holeId = id.replace(/(?:counterbore|countersink|taper-pin)-(?=hole-)/u, '')
  if (holeId !== id) {
    const hole = entities.get(holeId)
    if (hole?.type !== 'circle' || actual[0] !== hole.center[0] || actual[1] !== hole.center[1]) return false
  }
  // 不同 V8 版本计算同一孔位的正余弦可相差一个浮点末位。图内同轴圆仍须完全同心。
  return expected.length === 2 && actual.every((value, axis) => {
    const projected = expected[axis]
    return projected !== undefined && Math.abs(projected - value) <= Number.EPSILON * Math.abs(projected)
  })
}

/** 整图按 ID 比对时仅归一化已核对的圆心，实测定位继续使用原图坐标。 */
export function orderedProjection(expected: ReturnType<typeof flangeManifest>['entities'], entities: Entities) {
  return expected.map((item) => {
    const actual = entities.get(item.id)
    if (item.type !== 'circle' || actual?.type !== 'circle') return actual
    if (!matchesCenter(entities, item.id, actual.center, item.center)) return undefined
    return { ...actual, center: item.center }
  })
}

// Resolve by stable ID, even when the reader returns circles in a different order.
export function endCircles(recipe: FlangeRecipe, entities: Entities, count: number) {
  function circle(id: string, layer: string, diameter: number, center: readonly [number, number] = [0, 0],
    throughHoleId?: string, featureId = id) {
    const item = entities.get(id)
    if (item?.type !== 'circle' || item.layer !== layer || item.radius !== diameter / 2 ||
        !matchesCenter(entities, id, item.center, center)) {
      throw new Error('法兰端视圆的图层、直径或中心不匹配：' + id)
    }
    return { id, featureId, center: item.center, radius: item.radius, throughHoleId }
  }
  const { holeCount, counterbore, countersink, raisedFace } = recipe
  const pattern = flangeBatches(recipe, 1994).find(batch => batch.id === 'holes')
  const diameter = recipe.taperPin ? taperPinDiameters(recipe).small : recipe.holeDiameter
  const operations = pattern?.operations.filter(op => op.type === 'circle') ?? []
  const holes = operations.slice(0, holeCount).map((op, index) =>
    circle(flangeInstanceId(index, holeCount), 'HOLES', diameter, op.center, undefined, 'holes'))
  const circles = [circle('outer', 'OUTLINE', recipe.outerDiameter)]
  if (recipe.kind !== 'blind') circles.push(circle('bore', 'OUTLINE', recipe.boreDiameter))
  circles.push(...holes)
  let offset = holeCount
  let taperCount = recipe.taperPin ? holeCount : 0
  const groups = recipe.additionalGroups ?? []
  for (const group of groups) {
    const layer = group.blindHole?.face === 'back' ? 'HOLES_REAR' : 'HOLES_EXTRA'
    const patternHoles = operations.slice(offset, offset + group.holeCount)
    for (const op of patternHoles) {
      circles.push(circle(op.id, layer, op.radius * 2, op.center, undefined, group.id + '-holes'))
    }
    if (group.taperPin) taperCount += group.holeCount
    const recess = group.counterbore ?? group.countersink
    if (recess) {
      const type = group.id + (group.countersink ? '-countersink' : '-counterbore')
      const recessLayer = recess.face === 'back' ? 'RECESS_REAR' : 'RECESS_EXTRA'
      for (const op of patternHoles) {
        const id = type + op.id.slice(group.id.length)
        circles.push(circle(id, recessLayer, recess.diameter, op.center, op.id, type + 's'))
      }
    }
    offset += group.holeCount
    circle(group.id + '-pitch-circle', 'CENTER', group.pitchDiameter)
  }
  if (offset !== operations.length) throw new Error('法兰孔组数量不匹配。')
  if (raisedFace) circles.push(circle('raised-face', 'RAISED_FACE', raisedFace.diameter))
  const recess = countersink ?? counterbore
  if (recess) {
    const prefix = countersink ? 'countersink-' : 'counterbore-'
    const layer = countersink ? 'COUNTERSINK' : 'COUNTERBORE'
    const featureId = countersink ? 'countersinks' : 'counterbores'
    for (const hole of holes) circles.push(circle(prefix + hole.id, layer, recess.diameter, hole.center, hole.id, featureId))
  }
  const hasPitch = recipe.thickness !== undefined || entities.has('pitch-circle')
  if (hasPitch) circle('pitch-circle', 'CENTER', recipe.pitchDiameter)
  // 大端圆由整图比对校验，与小端共用孔实例。
  const expectedCount = circles.length + groups.length + Number(hasPitch) + taperCount
  if (count !== expectedCount) throw new Error('法兰端视图存在额外的圆，请核对中心孔及孔组。')
  return circles
}
