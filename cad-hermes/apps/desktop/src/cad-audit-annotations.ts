/** 对照本版零件参数、图面要求、检验特性和已校验的 DWG 读数。 */
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { AuditIssue } from './cad-audit-contract.ts'
import { auditFlatness } from './cad-audit-flatness.ts'
import { auditPosition } from './cad-audit-position.ts'
import type { readFeatureSheet } from './cad-feature-sheet.ts'
import { surfaceSpecification } from './cad-stem-features.ts'
import { stemInspection } from './cad-stem-manifest.ts'
import { shaftSurface } from './cad-stem-surfaces.ts'
import { surfaceGeometry } from './cad-surface-geometry.ts'

type Snapshot = Awaited<ReturnType<typeof readFeatureSheet>>
type Reading = NonNullable<Snapshot['readback']>['dimensions'][number]
type Design = ReturnType<typeof stemInspection>
type Characteristic = Design['characteristics'][number]
type Segment = Extract<Design['features'][number], { radius: number }>
const fields = z.record(z.string(), z.unknown()).catch({})
const rows = z.array(fields).catch([])
const point = z.tuple([z.number(), z.number()])
const finish = z.object({
  ...surfaceSpecification.shape, type: z.literal('surface_finish'), targetId: z.literal('stem-profile'),
  edgeIndex: z.int().nonnegative(), point, base: point, height: z.number().positive(),
})
type Row = z.infer<typeof fields>

// 同一 ID 有多条记录时，保留歧义，不能用最后一条覆盖前面的证据。
function indexBy(input: unknown, key = 'id') {
  const index = new Map<string, Row | null>()
  for (const row of rows.parse(input)) {
    const id = row[key]
    if (typeof id === 'string' && id) index.set(id, index.has(id) ? null : row)
  }
  return index
}

function evidence(snapshot: Snapshot) {
  const drawing = fields.parse(snapshot.drawing)
  const inspection = fields.parse(snapshot.sheet.inspection)
  const otherVersion = (inspection.drawingId != null && inspection.drawingId !== snapshot.sheet.drawing.drawing_id) ||
    (inspection.versionId != null && inspection.versionId !== snapshot.sheet.versionId)
  return {
    entities: indexBy(drawing.entities),
    requirements: indexBy(drawing.requirements),
    otherVersion,
    features: indexBy(otherVersion ? [] : inspection.features),
    items: indexBy(otherVersion ? [] : inspection.characteristics, 'dimensionId'),
    readings: new Map(snapshot.readback?.dimensions.map(row => [row.dimensionId, row])),
    hasReadback: !!snapshot.readback,
  }
}
type Evidence = ReturnType<typeof evidence>

function same(value: unknown, expected: number) {
  return typeof value === 'number' && Math.abs(value - expected) <= 1e-9
}

function issue(id: string, title: string, details: string[], reading?: Reading): AuditIssue {
  const location = ['主视图', id, reading && '句柄 ' + reading.handle].filter(Boolean).join(' · ')
  return { category: 'review', title, detail: details.join(' · '), location }
}

function sourceMatches(value: unknown, path: string, original?: string | null) {
  const source = fields.parse(value)
  return source.path === path && (source.original ?? null) === (original ?? null)
}

function checkRequirement(row: Row | null | undefined, id: string, statement: string, path: string,
  scope: string, original?: string | null) {
  if (!row) return '图面要求缺失或重复'
  if (row.statement !== statement || row.scope !== scope || !sourceMatches(row.source, path, original) ||
      !Array.isArray(row.entities) || !row.entities.includes(id) || !row.entities.includes('stem-profile')) {
    return '图面要求、来源或关联图元不符'
  }
}

const limits = ['lowerDeviation', 'upperDeviation', 'lowerLimit', 'upperLimit'] as const

function hasFit(row: Row | null | undefined) {
  return row?.designation != null || row?.tolerance != null || limits.some(key => row?.[key] != null) ||
    (typeof row?.statement === 'string' && /Ø\s*[\d.]+\s*[a-z]+\d+/iu.test(row.statement))
}

function checkFit(expected: Characteristic, item: Row, details: string[]) {
  if (item.designation !== expected.designation) details.push('检验公差代号不符')
  // 复用该轴段的查表证据（μm）及其换算结果（mm）。DWG 轴径读数只对应基本尺寸。
  if (!isDeepStrictEqual(item.tolerance, expected.tolerance)) details.push('公差查表依据或偏差不符')
  if (limits.some((key) => {
    const value = expected[key]
    return value === null ? item[key] != null : !same(item[key], value)
  })) details.push('检验偏差或极限尺寸不符')
}

function checkInspection(expected: Characteristic, segment: Segment, data: Evidence, details: string[]) {
  if (data.otherVersion) {
    details.push('检验清单与当前图版不符')
    return
  }
  const item = data.items.get(expected.dimensionId)
  if (!item) {
    details.push('检验特性缺失或重复')
    return
  }
  const { source } = expected
  if (item.id !== expected.id || item.featureId !== segment.id || item.requirementId !== expected.requirementId ||
      item.parameter !== expected.parameter || item.viewId !== expected.viewId || item.reference === true ||
      !sourceMatches(item.source, source.path, source.original)) details.push('检验特性与轴段、视图或来源不符')
  if (item.statement !== expected.statement || !same(item.nominal, expected.nominal) || item.unit !== expected.unit) {
    details.push('检验要求、名义值或单位不符')
  }
  const feature = data.features.get(segment.id)
  if (!feature) details.push('检验清单的轴段特征缺失或重复')
  if (expected.parameter === 'roughness') {
    if (item.name !== expected.name || !isDeepStrictEqual(item.positions, expected.positions) ||
        !isDeepStrictEqual(item.entityIds, expected.entityIds) || !isDeepStrictEqual(item.instanceIds, expected.instanceIds)) {
      details.push('粗糙度参数、测点或关联图元不符')
    }
    if (feature && !isDeepStrictEqual(feature.roughness, segment.roughness)) details.push('轴段粗糙度与设计参数不符')
  } else {
    checkFit(expected, item, details)
    if (feature && feature.designation !== segment.designation) details.push('轴段公差代号与设计参数不符')
  }
}

/** Derive the insertion point used by PMI and the text center used by native readback. */
export function surfaceCallout(entity: unknown): ReturnType<typeof surfaceGeometry> | undefined {
  const symbol = finish.safeParse(entity).data
  if (!symbol || same(symbol.point[1], symbol.base[1])) return
  return surfaceGeometry(symbol)
}

function checkSurface(segment: Segment, entity: Row, data: Evidence, reading: Reading | undefined, details: string[]) {
  const symbol = finish.safeParse(entity).data
  const spec = segment.roughness
  if (!symbol || !spec) {
    details.push('粗糙度符号、单位或引线信息不完整')
    return
  }
  if (symbol.parameter !== spec.parameter || !same(symbol.value, spec.value) || symbol.removal !== spec.removal) {
    details.push('粗糙度参数、数值或材料去除方式不符')
  }
  const { edgeIndex, point: [x, y], base } = symbol
  const profile = data.entities.get(symbol.targetId)
  const points = profile?.points
  const start = Array.isArray(points) && point.safeParse(points[edgeIndex]).data
  const end = Array.isArray(points) && point.safeParse(points[edgeIndex + 1]).data
  const { first, last } = shaftSurface(segment, segment.start === 0)
  if (profile?.type !== 'polyline' || edgeIndex !== segment.edgeIndices[0] || !start || !end ||
      !same(start[1], y) || !same(end[1], y) || x < start[0] || x > end[0] ||
      !same(y, segment.radius) || x < first[0] || x > last[0] || same(base[1], y)) {
    details.push('粗糙度引线与受控外圆不符')
  } else if (reading) {
    const [cx, cy] = surfaceGeometry(symbol).anchor
    if (Math.hypot(reading.anchor[0] - cx, reading.anchor[1] - cy) > 1e-6) details.push('粗糙度文字回读位置不符')
  }
}

function checkCharacteristic(expected: Characteristic, segment: Segment, data: Evidence) {
  const { dimensionId: id, requirementId, statement, source, nominal, unit, tolerance } = expected
  const item = data.items.get(id)
  const entity = data.entities.get(id)
  const requirement = data.requirements.get(requirementId)
  const feature = data.features.get(segment.id)
  const reading = data.readings.get(id)
  const roughness = expected.parameter === 'roughness'
  if (!roughness && !expected.designation && !hasFit(item) && !hasFit(requirement) && !feature?.designation) return

  const details: string[] = []
  const problem = checkRequirement(requirement, id, statement, source.path, 'required', source.original)
  if (problem) details.push(problem)
  if (!entity) details.push('标注图元缺失或重复')
  else {
    if (entity.source !== source.path) details.push('标注来源与轴段不符')
    if (roughness) checkSurface(segment, entity, data, reading, details)
    else if (entity.type !== 'linear_dimension' || !same(entity.expected, nominal)) details.push('图面基本尺寸不符')
  }
  checkInspection(expected, segment, data, details)
  if (reading && !same(reading.value, nominal)) details.push(`标注回读值 ${reading.value} ${unit} 不符`)
  if (data.hasReadback && !reading) details.push('缺少对应的标注回读')

  if (details.length) {
    const title = roughness ? '外圆粗糙度待核' : '轴径公差待核'
    return issue(id, title, [statement, ...details], reading)
  }
  if (tolerance?.state === 'sample') return issue(id, '样例公差来源待核', [statement, tolerance.source], reading)
  if (tolerance?.state === 'review') return issue(id, '轴径公差待核', [statement, '当前代号缺少可用的公差依据'], reading)
}

function checkDesignDatum(design: Design, data: Evidence) {
  const id = 'stem-datum-design'
  const stem = design.features.find(feature => feature.id === 'stem')
  const expected = stem && 'datums' in stem && stem.datums.find(row => row.role === 'design')
  const entity = data.entities.get(id)
  const requirement = data.requirements.get('req-' + id)
  const records = rows.parse(data.features.get('stem')?.datums)
    .filter(row => row.role === 'design' || row.entityId === id)
  const title = '设计基准待核'
  if (!expected) {
    if (entity !== undefined || requirement !== undefined || records.length) {
      return issue(id, title, ['当前图版未指定设计基准，仍有设计基准记录'])
    }
    return
  }
  const details: string[] = []
  const problem = checkRequirement(requirement, id, expected.statement, expected.path, 'reference')
  if (problem) details.push(problem)
  if (entity?.type !== 'text' || entity.source !== expected.path || entity.text !== expected.statement) {
    details.push('设计基准注记缺失或与指定端面、轴肩不符')
  }
  const [record] = records
  if (data.otherVersion) details.push('检验清单与当前图版不符')
  else if (!record || records.length !== 1) details.push('检验清单的设计基准缺失或重复')
  else if (!data.features.get(expected.featureId)) details.push('设计基准关联的轴段或轴肩缺失或重复')
  else if (record.face !== expected.face || !same(record.x, expected.x) || record.featureId !== expected.featureId ||
      record.role !== expected.role || record.entityId !== id || record.path !== expected.path ||
      record.statement !== expected.statement) details.push('检验清单的基准面、距左端位置或关联特征不符')
  if (details.length) return issue(id, title, [expected.statement, ...details])
}

/**
 * @param snapshot 同一图版的原始图面、检验清单和可用的可信回读。
 * @param projection 本版复核共用的检验清单。
 * @returns 按视图、标注 ID 和可用句柄定位的待核项。
 */
export function auditAnnotations(snapshot: Awaited<ReturnType<typeof readFeatureSheet>>, projection?: Design): AuditIssue[] {
  const { stem, flange } = snapshot.sheet
  if (flange) return [...auditFlatness(snapshot), ...auditPosition(snapshot)]
  if (!stem || snapshot.sheet.drawing.drawing_id !== stem.drawingId) return []
  const data = evidence(snapshot)
  const design = projection ?? stemInspection(stem.recipe, stem.drawingId, stem.squareRule)
  const issues: AuditIssue[] = []
  const segments = new Map<string, Segment>()
  for (const feature of design.features) {
    if ('radius' in feature) segments.set(feature.id, feature)
  }
  for (const expected of design.characteristics) {
    if (expected.parameter !== 'diameter' && expected.parameter !== 'roughness') continue
    const segment = segments.get(expected.featureId)
    if (!segment) continue
    const finding = checkCharacteristic(expected, segment, data)
    if (finding) issues.push(finding)
  }
  for (const segment of segments.values()) {
    const id = segment.id + '-roughness'
    if (!segment.roughness && (data.entities.has(id) || data.requirements.has('req-' + id) ||
        data.items.has(id) || data.readings.has(id) || data.features.get(segment.id)?.roughness)) {
      issues.push(issue(id, '外圆粗糙度待核', [segment.name + ' 未指定粗糙度，仍有外圆粗糙度记录'], data.readings.get(id)))
    }
  }
  const datum = checkDesignDatum(design, data)
  if (datum) issues.push(datum)
  return issues
}
