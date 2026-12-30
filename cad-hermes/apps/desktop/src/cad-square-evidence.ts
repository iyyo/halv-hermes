/** 根据图版保存的方头要求核查两端，复核时不查询当前生效的企业规则。 */
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { AuditIssue } from './cad-audit-contract.ts'
import type { readFeatureSheet } from './cad-feature-sheet.ts'
import type { StemVersion } from './cad-part-version.ts'
import type { StemSquare } from './cad-stem-features.ts'
import type { stemInspection } from './cad-stem-manifest.ts'
import { squareLabel } from './cad-stem-views.ts'

type Snapshot = Awaited<ReturnType<typeof readFeatureSheet>>
type Design = ReturnType<typeof stemInspection>
type Side = Extract<Design['characteristics'][number], { viewIds: string[] }>
const row = z.record(z.string(), z.unknown())
const rows = z.array(row).catch([])
const point = z.tuple([z.number(), z.number()])
type Point = z.infer<typeof point>
const face = z.object({ type: z.literal('polyline'), closed: z.literal(true), points: z.array(point).length(4) })
const circle = z.object({ type: z.literal('circle'), center: point, radius: z.number() })
const dimension = z.object({
  type: z.literal('linear_dimension'), start: point, end: point, expected: z.number(), angle: z.number(), source: z.string(),
})

function unique(records: z.infer<typeof rows>, id: string) {
  const matches = records.filter(item => item.id === id)
  return matches.length === 1 ? matches[0] : undefined
}

function near(a: Point, b: Point) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]) <= 1e-9
}

// 以端视图毛坯圆心为原点，兼容历史详图整体平移。右端沿 X 镜像。
function checkFace(entities: z.infer<typeof rows>, expected: Side, square: StemSquare, right: boolean, diameter: number) {
  const { featureId, dimensionId } = expected
  const stock = circle.safeParse(unique(entities, featureId + '-stock')).data
  const outline = face.safeParse(unique(entities, featureId + '-face')).data
  const span = dimension.safeParse(unique(entities, dimensionId)).data
  if (!stock || stock.radius * 2 !== diameter || !outline) return '毛坯圆或方头端面轮廓缺失、重复或规格不符'
  const { angleDegrees, side } = square
  const radians = angleDegrees * Math.PI / 180
  const dx = Math.cos(radians) * side / 2
  const dy = Math.sin(radians) * side / 2
  const [x, y] = stock.center
  const sign = right ? -1 : 1
  const corner = (u: number, v: number): Point => [x + sign * (u * dx - v * dy), y + u * dy + v * dx]
  const start = corner(-1, 1)
  const end = corner(1, 1)
  const corners = [corner(-1, -1), corner(1, -1), end, start]
  if (outline.points.some((value, index) => !corners[index] || !near(value, corners[index]))) {
    return '端面轮廓与方头对边或转角不符'
  }
  const angle = right && angleDegrees > 0 ? 180 - angleDegrees : angleDegrees
  if (!span || span.source !== expected.source.path || span.expected !== side || span.angle !== angle ||
      !near(span.start, start) || !near(span.end, end)) return '对边标注未对应本端方头棱边'
}

function matchesItem(records: z.infer<typeof rows>, expected: Design['characteristics'][number]) {
  const matches = records.filter(item => item.dimensionId === expected.dimensionId || item.id === expected.id ||
    item.requirementId === expected.requirementId || (item.featureId === expected.featureId && item.parameter === expected.parameter))
  return matches.length === 1 && isDeepStrictEqual(matches[0], expected)
}

function checkSide(snapshot: Snapshot, design: Design, expected: Side, square: StemSquare, right: boolean, diameter: number) {
  const { featureId, dimensionId, requirementId } = expected
  const inspection = row.safeParse(snapshot.sheet.inspection).data
  const drawing = row.safeParse(snapshot.drawing).data
  const entities = rows.parse(drawing?.entities)
  const requirements = rows.parse(drawing?.requirements)
  const requirement = unique(requirements, requirementId)
  const label = unique(entities, featureId + '-note-1')
  const records = rows.parse(inspection?.characteristics)
  const feature = unique(rows.parse(inspection?.features), featureId)
  const target = design.features.find(item => item.id === featureId)
  const reading = snapshot.readback?.dimensions.find(item => item.dimensionId === dimensionId)
  const details: string[] = []
  if (inspection?.ruleVersion !== design.ruleVersion || inspection.drawingId !== design.drawingId ||
      inspection.versionId !== snapshot.sheet.versionId || (inspection.parentId ?? null) !== (snapshot.sheet.stem?.parentId ?? null)) {
    details.push('检验清单版本或企标版本不符')
  }
  if (!feature || !isDeepStrictEqual(feature, target)) details.push('方头检验特征与加工端或规格不符')
  if (!matchesItem(records, expected)) details.push('对边检验项、企标来源或两向测点不符')
  const angle = design.characteristics.find(item => item.featureId === featureId && item.parameter === 'angleDegrees')
  if (!angle || !matchesItem(records, angle)) details.push('转角检验项缺失、重复或与端侧及测点不符')
  const note = angle && unique(requirements, angle.requirementId)
  if (!angle || note?.scope !== 'required' || note.statement !== angle.statement ||
      !isDeepStrictEqual(note.source, angle.source) || !('entityIds' in angle) || !isDeepStrictEqual(note.entities, angle.entityIds)) {
    details.push('转角图面要求或关联图元不符')
  }
  const instance = unique(rows.parse(inspection?.instances), featureId)
  const view = unique(rows.parse(inspection?.views), expected.viewId)
  if (!isDeepStrictEqual(instance, design.instances.find(item => item.id === featureId)) ||
      !isDeepStrictEqual(view, design.views.find(item => item.id === expected.viewId))) details.push('端视图或方头实例对应关系不符')
  if (requirement?.scope !== 'required' || requirement.statement !== expected.statement ||
      !isDeepStrictEqual(requirement.source, expected.source) || !isDeepStrictEqual(requirement.entities, expected.entityIds)) {
    details.push('图面要求、来源或关联图元不符')
  }
  if (label?.type !== 'text' || label.text !== squareLabel(square)) details.push('详图对边或转角注记不符')
  const geometry = checkFace(entities, expected, square, right, diameter)
  if (geometry) details.push(geometry)
  if (snapshot.readback && !reading) details.push('缺少对边原生尺寸回读')
  if (reading && Math.abs(reading.value - square.side) > 1e-9) details.push('几何回读 ' + String(reading.value) + ' mm')
  return { details, reading }
}

/**
 * @param snapshot 已核对图版归属和文件摘要的源数据。
 * @param design 从相同图版配方和企标快照重建的检验清单。
 * @returns 每端归并为一项的证据冲突，保留尺寸及 DWG 句柄。
 */
export function squareConflicts(snapshot: Snapshot, design: Design): AuditIssue[] {
  const stem = snapshot.sheet.stem
  if (!stem || (!stem.ruleScope && !snapshot.readback)) return []
  const issues: AuditIssue[] = []
  const { segments } = stem.recipe
  for (const expected of design.characteristics) {
    if (expected.parameter !== 'side' || !('viewIds' in expected)) continue
    const target = design.features.find(item => item.id === expected.featureId)
    if (!target || !('end' in target)) continue
    const right = target.end === 'right'
    const segment = right ? segments.at(-1) : segments[0]
    if (!segment?.square) continue
    const { details, reading } = checkSide(snapshot, design, expected, segment.square, right, segment.diameter)
    if (!details.length) continue
    const location = [target.name, expected.dimensionId, reading && '句柄 ' + reading.handle].filter(Boolean).join(' · ')
    const end = right ? '右端' : '左端'
    issues.push({
      category: 'review', title: end + '方头对边待核', location,
      detail: ['本版要求 □' + String(expected.nominal) + ' mm', ...details].join(' · '),
    })
  }
  return issues
}

/** @returns 选用企标时保存的依据，包含明确查询后手填的情形。 */
export function squareRuleNote(stem: StemVersion | undefined) {
  const scope = stem?.ruleScope
  if (!scope) return
  const end = scope.end === 'left' ? '左端' : '右端'
  const basis = `${end}方头 · ${scope.series} · ${scope.operation}`
  const rule = stem.squareRule
  if (!rule) return `${basis} · 出图时未命中企标，手填对边尺寸待工程复核。`
  const dates = rule.validUntil ? `${rule.validFrom} 至 ${rule.validUntil}` : `${rule.validFrom} 起`
  return `${basis} · 本版企标 v${rule.version} · □${rule.side} mm · ${rule.location} · ${dates}`
}
