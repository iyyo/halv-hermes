import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { readFeatureSheet } from './cad-feature-sheet.ts'
import { flangeInspection } from './cad-flange-inspection.ts'
import { flangeProjections } from './cad-flange-projections.ts'
import { positionsOf } from './cad-inspection-positions.ts'
import { inspectionSheet } from './cad-inspection-contract.ts'
import { parseLocalDrawing } from './cad-local-drawing.ts'
import { stemModel } from './cad-stem-model.ts'
import { checkStemInspection } from './cad-stem-inspection.ts'
import { stemDetailViews, stemProjection } from './cad-stem-views.ts'
import { stemInspection, stemManifest } from './cad-stem-manifest.ts'
import { stemSurfaces } from './cad-stem-surfaces.ts'
import { surfaceGeometry } from './cad-surface-geometry.ts'
import type { CadLocalResultStore } from './cad-local-result-store.ts'

const requestSchema = z.strictObject({
  action: z.literal('inspection-read'), sessionId: z.string().min(1).max(256), jobId: z.uuid(),
})
const key = z.string().min(1)
const named = z.object({ id: key, name: key })
const instance = z.object({
  id: key, featureId: key, throughHoleId: key.optional(), center: z.tuple([z.number(), z.number()]).optional(),
  sectionEntityIds: z.array(key).optional(),
})
const target = z.object({ id: key, instanceId: key.nullable(), angleDegrees: z.number().optional() })
const characteristic = inspectionSheet.shape.characteristics.element.omit({
  positions: true, views: true, toleranceSource: true, readback: true, textOnly: true,
}).extend({
  positions: z.array(target), reference: z.boolean().default(false),
  designation: key.nullable().default(null),
  tolerance: z.object({ source: key.optional() }).nullish(),
  viewId: key, viewIds: z.array(key).optional(), entityIds: z.array(key).optional(),
  requirementId: key.optional(), parameter: key.optional(),
  source: inspectionSheet.shape.characteristics.element.shape.source.default({
    path: '历史清单', original: null, status: '来源待核',
  }),
})
const snapshot = z.object({
  schemaVersion: z.literal(1), ruleVersion: key, drawingId: key, versionId: key, parentId: key.nullish(),
  features: z.array(named), views: z.array(named), instances: z.array(instance), characteristics: z.array(characteristic),
})

export type Snapshot = z.infer<typeof snapshot>
type PrintedSheet = Awaited<ReturnType<typeof readFeatureSheet>>

// 旧版将螺纹等级写入每个尺寸。选定快照格式后仍严格比较整份清单。
function legacyGrades(data: Snapshot) {
  return data.characteristics.some(row => /-thread-(?:internal|external)$/u.test(row.featureId) && row.parameter !== 'pitch' && row.designation !== null)
}

function isCountersinkItem(row: Snapshot['characteristics'][number]) {
  return row.featureId === 'countersinks' || row.dimensionId.startsWith('countersink-')
}

// One projected cone represents every hole. Verify the saved links as well as the measured angle.
function countersinkTargets(data: Snapshot) {
  return {
    holes: data.instances.filter(row => row.featureId === 'holes' || row.featureId === 'countersinks'),
    items: data.characteristics.filter(isCountersinkItem),
  }
}

function checkSlotRadii(files: PrintedSheet, data: Snapshot) {
  const { stem, drawing, versionId, inspection } = files.sheet
  if (!stem) return
  const items = data.characteristics.filter(item => item.parameter === 'radius' ||
    item.dimensionId.endsWith('-slot-radius-dimension') || item.id.endsWith('/radius'))
  const radii = drawing.entities.filter(entity => entity.type === 'radius_dimension' ||
    entity.id?.endsWith('-slot-radius-dimension'))
  // Legacy slot drawings have neither a native radius nor a radius characteristic.
  if (!items.length && !radii.length) return
  const parsed = parseLocalDrawing(JSON.stringify(files.drawing))
  const entities = new Map(parsed.entities.map(entity => [entity.id, entity]))
  const requirements = new Map(parsed.requirements?.map(row => [row.id, row]))
  const byDimension = new Map(items.map(item => [item.dimensionId, item]))
  const { views, gap } = stemProjection(stemModel(stem.recipe))
  const slots = views.filter(view => view.segment.slot)
  if (slots.length !== items.length || slots.length !== radii.length) throw new Error('槽端半径标注或检验特性数量与键槽数量不匹配。')
  // 旧版所有槽共用固定留空和详图式注法，只调整本次校验的投影。
  const oldLayout = slots.some(view => view.entities.some(row =>
    row.type === 'radius_dimension' && !isDeepStrictEqual(entities.get(row.id), row)))
  const legacy = oldLayout && {
    ...stemInspection(stem.recipe, stem.drawingId, stem.squareRule, legacyGrades(data)), versionId, parentId: data.parentId,
  }
  for (const view of slots) {
    const { slot } = view.segment
    const radius = view.entities.find(entity => entity.type === 'radius_dimension')
    const target = view.entities.find(entity => entity.id === radius?.targetId)
    const index = view.values.findIndex(value => value.dimensionId === radius?.id)
    const requirement = view.requirements[index]
    if (legacy && radius && requirement) {
      const label = view.entities.find(row => row.id === view.id + '-note-1')
      const expected = legacy.characteristics.find(row => row.dimensionId === radius.id)
      if (label?.type !== 'text' || !expected) throw new Error('槽端半径缺少详图或检验特性。')
      const { center, expected: r } = radius
      const dx = r * 0.6 + gap * 0.8
      const dy = view.segment.radius + gap * 0.65
      const ratio = r / Math.hypot(dx, dy)
      radius.point = [center[0] + dx * ratio, center[1] - dy * ratio]
      radius.base = [center[0] + dx, center[1] - dy]
      expected.statement = `${view.title} ${label.text} · ${expected.name} ${r} ${expected.unit}`
      requirement.statement = expected.statement
      const anchor = files.readback?.dimensions.find(row => row.dimensionId === radius.id)?.anchor
      if (files.readback && !isDeepStrictEqual(anchor, radius.base)) throw new Error('槽端半径回读位置与旧版引线不匹配。')
    }
    if (!slot || !radius || !radius.reference || radius.expected !== slot.width / 2 ||
        target?.type !== 'arc' || target.id !== view.id + '-right-arc-plan' ||
        !isDeepStrictEqual(entities.get(radius.id), radius) || !isDeepStrictEqual(entities.get(target.id), target)) {
      throw new Error('槽端半径标注或目标圆弧与当前键槽不匹配。')
    }
    const item = byDimension.get(radius.id)
    if (!requirement || !item || item.featureId !== view.id || item.viewId !== view.viewId ||
        item.id !== data.drawingId + '/' + view.id + '/radius' || item.parameter !== 'radius' ||
        item.name !== view.values[index]?.name || item.nominal !== radius.expected || item.unit !== 'mm' ||
        !item.reference || item.positions.length || item.requirementId !== requirement.id ||
        !isDeepStrictEqual(item.viewIds, ['longitudinal-profile', view.viewId]) ||
        item.statement !== requirement.statement || !isDeepStrictEqual(item.source, requirement.source) ||
        !isDeepStrictEqual(item.entityIds, requirement.entities) ||
        !isDeepStrictEqual(requirements.get(requirement.id), requirement)) {
      throw new Error('槽端半径检验特性须关联本段槽宽，且仅供参考。')
    }
  }
  if (legacy && !isDeepStrictEqual(inspection, JSON.parse(JSON.stringify(legacy))))
    throw new Error('槽端半径检验特性或键槽关联与旧版详图不匹配。')
}

function checkCenterHoles(files: PrintedSheet, data: Snapshot) {
  const { stem, drawing, inspection, versionId } = files.sheet
  if (!stem) return
  const holeId = /^(?:req-)?stem-detail-\d+-centerHole(?:-|$)/u
  const isHole = (row: { id?: string | undefined }) => holeId.test(row.id ?? '')
  const count = stem.recipe.segments.filter(segment => segment.centerHole).length
  if (!count) {
    if (drawing.entities.some(isHole) || data.features.some(isHole) || data.instances.some(isHole) ||
        data.characteristics.some(item => holeId.test(item.featureId) || holeId.test(item.dimensionId) ||
          item.source.path.includes('.centerHole.'))) throw new Error('当前阀杆图版存在已移除的中心孔关联。')
    return
  }
  if (!files.readback) throw new Error('中心孔图版缺少可信的 DWG 原生尺寸回读报告，请重新出图。')
  const { recipe, drawingId, squareRule } = stem
  // Compare the saved links before the renderer drops end, specification and entity IDs.
  const expected = { ...stemInspection(recipe, drawingId, squareRule, legacyGrades(data)), versionId, parentId: data.parentId }
  const dimensions = files.readback.dimensions.filter(item => holeId.test(item.dimensionId))
  if (dimensions.length !== 5 * count || !isDeepStrictEqual(inspection, JSON.parse(JSON.stringify(expected))))
    throw new Error('中心孔检验特性、端面或测点与当前轴段不匹配。')
  const actual = parseLocalDrawing(JSON.stringify(files.drawing))
  const design = parseLocalDrawing(JSON.stringify(stemManifest(recipe, drawingId, squareRule)))
  const profile = (row: { id?: string | undefined }) => row.id === 'stem-profile'
  if (!isDeepStrictEqual(actual.entities.filter(profile), design.entities.filter(profile)) ||
      !isDeepStrictEqual(actual.requirements?.filter(isHole), design.requirements?.filter(isHole))) {
    throw new Error('中心孔轮廓、尺寸或原始要求与当前轴段不匹配。')
  }
  const holes = actual.entities.filter(isHole)
  if (isDeepStrictEqual(holes, design.entities.filter(isHole))) return
  // 旧版保护锥大径外移两格，改变整行详图的宽度和位置。两端必须同时匹配同一版布局。
  const legacy = stemDetailViews(stemModel(recipe), 2).flatMap(view => view.entities).filter(isHole)
  if (!isDeepStrictEqual(holes, legacy)) throw new Error('中心孔轮廓、尺寸或原始要求与当前轴段不匹配。')
}

function checkSurfaceFinishes(files: PrintedSheet, data: Snapshot) {
  const { stem, drawing } = files.sheet
  if (!stem) return
  const isFinish = (item: Snapshot['characteristics'][number]) =>
    item.parameter === 'roughness' || item.dimensionId.endsWith('-roughness')
  const items = data.characteristics.filter(isFinish)
  const symbols = drawing.entities.filter(item => item.type === 'surface_finish')
  const count = stem.recipe.segments.filter(segment => segment.roughness).length
  if (!count && !items.length && !symbols.length) return
  if (!files.readback || count !== items.length || count !== symbols.length) throw new Error('外圆粗糙度、检验特性与回读记录不完整。')
  const expected = snapshot.parse(stemInspection(stem.recipe, stem.drawingId, stem.squareRule)).characteristics.filter(isFinish)
  const model = stemProjection(stemModel(stem.recipe))
  const parsed = parseLocalDrawing(JSON.stringify(files.drawing))
  const entities = new Map(parsed.entities.map(item => [item.id, item]))
  const requirements = new Map(parsed.requirements?.map(item => [item.id, item]))
  const readings = new Map(files.readback.dimensions.map(row => [row.dimensionId, row]))
  const profile = entities.get('stem-profile')
  if (profile?.type !== 'polyline' || !profile.closed || !isDeepStrictEqual(profile.points, model.profile) ||
      !isDeepStrictEqual(items, expected)) throw new Error('外圆粗糙度的受控表面或检验特性与轴段不匹配。')
  for (const { entity, requirement } of stemSurfaces(model).surfaces) {
    const anchor = readings.get(entity.id)?.anchor
    const [x, y] = surfaceGeometry(entity).anchor
    if (!anchor || Math.hypot(anchor[0] - x, anchor[1] - y) > 1e-6 ||
        !isDeepStrictEqual(entities.get(entity.id), entity) || !isDeepStrictEqual(requirements.get(requirement.id), requirement)) {
      throw new Error('外圆粗糙度的引线、标注或回读位置与当前轴段不匹配。')
    }
  }
}

function present({ sheet, readback }: PrintedSheet, data: Snapshot) {
  const part = sheet.stem ? 'stem' : 'flange'
  const position = positionsOf(data, sheet.flange)
  const features = new Map(data.features.map(row => [row.id, row.name]))
  const views = new Map(data.views.map(row => [row.id, row.name]))
  const entities = new Map(sheet.drawing.entities.map(row => [row.id, row]))
  const dimensions = new Map(readback?.dimensions.map(row => [row.dimensionId, row]))
  const ids = new Set<string>()
  const characteristics = data.characteristics.map((item) => {
    const feature = features.get(item.featureId)
    const entity = entities.get(item.dimensionId)
    if (!feature || !entity || ids.has(item.id) ||
        (entity.type === 'angular_dimension' && item.unit !== '°') ||
        ((entity.type === 'linear_dimension' || entity.type === 'angular_dimension' || entity.type === 'radius_dimension') &&
          (entity.expected === undefined || Math.abs(entity.expected - item.nominal) > 1e-9))) {
      throw new Error('图纸尺寸与检验特性不匹配。')
    }
    ids.add(item.id)
    const labels = (item.viewIds ?? [item.viewId]).map((id) => {
      const label = views.get(id)
      if (!label) throw new Error('检验特性缺少关联视图。')
      return label
    })
    return {
      ...item, views: labels, positions: item.positions.map(point => position(point, item.featureId,
        item.dimensionId === 'flatness-dimension' ? item.name : feature)),
      ...(entity.type === 'text' && item.unit === '°' && { textOnly: true }),
      toleranceSource: item.tolerance?.source ?? null, readback: dimensions.get(item.dimensionId) ?? null,
    }
  })
  return inspectionSheet.parse({ part, versionId: data.versionId, drawingId: data.drawingId,
    ruleVersion: data.ruleVersion, characteristics })
}

/**
 * Load a saved inspection by session and version. First-generation end views
 * only have a manifest, so derive their targets from the saved circle geometry.
 * @param request Renderer selection.
 * @param store Local drawing ownership and canonical path lookup.
 * @returns A view model containing only this version's inspection data.
 */
export async function readInspection(request: unknown, store: Pick<CadLocalResultStore, 'read'>) {
  return (await inspectionDrawing(request, store)).sheet
}

/**
 * @param request Session and version to inspect.
 * @param store Session-owned local deliveries.
 * @returns Geometry and characteristics from the same validated file read.
 */
export async function inspectionDrawing(request: unknown, store: Pick<CadLocalResultStore, 'read'>) {
  const { sessionId, jobId } = requestSchema.parse(request)
  const result = await store.read(sessionId, jobId)
  if (!result || result.jobId !== jobId) throw new Error('所选图版不可用，请重新选择图纸。')
  return validatedInspectionDrawing(await readFeatureSheet(result))
}

/**
 * @param files 已由 readFeatureSheet 核对版本、参数及可用摘要的同一份文件。
 * @returns 经图元、特性和测点关联校验的图版。
 */
export function validatedInspectionDrawing(files: PrintedSheet) {
  const { sheet } = files
  const recipe = sheet.flange?.recipe
  const pattern = sheet.drawing.entities.some(item => item.id?.startsWith('pattern-')) ||
    sheet.drawing.requirements?.some(item => item.id?.startsWith('pattern-'))
  const holeType = recipe?.additionalGroups?.length ? '多组孔' : recipe?.taperPin ? '锥销孔' : recipe?.blindHole ? '盲孔' : undefined
  if (holeType && !files.readback) throw new Error(holeType + '图版缺少可信的 DWG 原生尺寸回读报告，请重新出图。')
  const control = recipe?.position ? '位置度' : recipe?.flatness ? '平面度' : undefined
  if (control && !files.readback) throw new Error('法兰' + control + '缺少可信的 DWG 标注回读报告，请重新出图。')
  let derived: ReturnType<typeof flangeInspection> | undefined
  if (sheet.flange && (sheet.inspection === undefined || sheet.flange.recipe.thickness || holeType || pattern)) {
    const drawing = parseLocalDrawing(JSON.stringify(files.drawing))
    derived = flangeInspection(sheet.versionId, sheet.flange, drawing)
    if (control && !isDeepStrictEqual(sheet.inspection, derived)) {
      throw new Error(control + '检验特性、受控面、孔组基准或测点与当前图版不匹配。')
    }
    // The renderer projection drops the face, hole count, instance IDs and section regions.
    if (holeType && !isDeepStrictEqual(sheet.inspection, derived)) {
      throw new Error(holeType + '检验特性、孔位或剖面关联与当前图版不匹配。')
    }
  }
  const parsed = snapshot.safeParse(sheet.inspection === undefined ? derived : sheet.inspection)
  if (!parsed.success) throw new Error('本版缺少可用的检验特性，请核对清单或重新出图。')
  if (recipe && !recipe.flatness && parsed.data.characteristics.some(item => item.dimensionId === 'flatness-dimension' ||
    item.parameter === 'flatness.tolerance' || item.requirementId === 'flatness')) throw new Error('当前法兰存在已移除的平面度检验特性。')
  if (recipe && !recipe.position && parsed.data.characteristics.some(item => item.dimensionId === 'position-dimension' ||
    item.parameter === 'position.tolerance' || item.requirementId === 'position' || item.source.path === 'flange.recipe.position.tolerance')) {
    throw new Error('当前法兰存在已移除的位置度检验特性。')
  }
  // 改为通孔后误用上版清单时，先指出仍在引用的孔型，便于定位错误的测点。
  if (sheet.flange && !holeType && (
    sheet.drawing.entities.some(item => /^(blind|taper)-/u.test(item.id ?? '')) ||
    parsed.data.features.some(item => item.id === 'holes' && ['盲孔组', '锥销孔组'].includes(item.name)) ||
    parsed.data.characteristics.some(item => /^(blind|taper)-/u.test(item.dimensionId) ||
      /^(blind|taper)-/u.test(item.requirementId ?? '') || /^(blindHole|taperPin)\./u.test(item.parameter ?? '') ||
      /^flange\.recipe\.(blindHole|taperPin)\./u.test(item.source.path) ||
      item.entityIds?.some(id => /^(blind|taper)-/u.test(id)))
  )) throw new Error('通孔图版存在盲孔或锥销孔标注或检验特性，请核对检验清单。')
  const version = sheet.stem ?? sheet.flange
  if (!version || parsed.data.drawingId !== version.drawingId || parsed.data.versionId !== sheet.versionId ||
      (parsed.data.parentId ?? null) !== (version.parentId ?? null)) throw new Error('检验特性与所选图版不匹配。')
  if (recipe && !recipe.additionalGroups?.length) {
    const extra = /^g\d+-/u
    if (sheet.drawing.entities.some(item => extra.test(item.id ?? '')) ||
        parsed.data.features.some(item => extra.test(item.id)) || parsed.data.instances.some(item => extra.test(item.id)) ||
        parsed.data.characteristics.some(item => extra.test(item.dimensionId) || extra.test(item.featureId))) {
      throw new Error('当前图版存在已移除的附加孔组或检验特性。')
    }
  }
  checkSlotRadii(files, parsed.data)
  checkCenterHoles(files, parsed.data)
  checkSurfaceFinishes(files, parsed.data)
  checkStemInspection(files, legacyGrades(parsed.data))
  if (sheet.flange && !sheet.flange.recipe.countersink && parsed.data.characteristics.some(isCountersinkItem)) {
    throw new Error('当前图版没有锥形沉孔，请核对检验清单。')
  }
  if (derived && sheet.flange?.recipe.countersink && sheet.inspection !== undefined &&
      !isDeepStrictEqual(countersinkTargets(parsed.data), countersinkTargets(snapshot.parse(derived)))) {
    throw new Error('锥形沉孔检验特性或测点与当前图版不匹配。')
  }
  if (derived && pattern && !holeType && !isDeepStrictEqual(sheet.inspection, derived)) {
    throw new Error('含首孔角的图版与检验清单不匹配，请核对孔位和检验特性。')
  }
  const result = present(files, parsed.data)
  if (sheet.flange && !recipe?.thickness && !holeType && !pattern && sheet.inspection !== undefined) {
    const drawing = parseLocalDrawing(JSON.stringify(files.drawing))
    const expected = flangeInspection(sheet.versionId, sheet.flange, drawing)
    const pitchLinks = (items: typeof parsed.data.characteristics) =>
      items.filter(item => item.dimensionId === 'pitch-dimension' || item.entityIds?.includes('pitch-circle'))
    if (!isDeepStrictEqual(pitchLinks(parsed.data.characteristics), pitchLinks(snapshot.parse(expected).characteristics))) {
      throw new Error('分度圆检验特性与当前图版不匹配。')
    }
  }
  if (derived && recipe?.thickness) {
    flangeProjections(result, recipe, derived, new Set(sheet.drawing.entities.map(row => row.id)), sheet.positionViews)
  }
  return { sheet: result, drawing: files.drawing, parentId: parsed.data.parentId ?? null,
    ...(files.readback && sheet.maiyulaoAudit !== undefined && { maiyulaoAudit: sheet.maiyulaoAudit }) }
}
