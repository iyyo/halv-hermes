/** MY05 只比对法兰基体平面度关联的 A-A 图元、检验特性和公差回读。 */
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { AuditIssue } from './cad-audit-contract.ts'
import { flatnessAnnotation } from './cad-balloon-geometry.ts'
import type { readFeatureSheet } from './cad-feature-sheet.ts'
import { flangeInspection } from './cad-flange-inspection.ts'
import { flangeManifest, type FlangeVersion } from './cad-flange-manifest.ts'
import { parseLocalDrawing } from './cad-local-drawing.ts'

type Snapshot = Awaited<ReturnType<typeof readFeatureSheet>>
const dimensionId = 'flatness-dimension'
const leaderId = 'flatness-leader'
const source = 'flange.recipe.flatness.tolerance'
const fields = z.record(z.string(), z.unknown()).catch({})
const rows = z.array(fields).catch([])
type Row = z.infer<typeof fields>

// 仅用原配方生成预期值，避免清单、图元和回读同时变更后互相印证。
function projection(versionId: string, flange: FlangeVersion) {
  const drawing = parseLocalDrawing(JSON.stringify(flangeManifest(flange)))
  const design = flangeInspection(versionId, flange, drawing)
  const item = design.characteristics.find(row => row.dimensionId === dimensionId)
  const requirement = drawing.requirements?.find(row => row.id === 'flatness')
  const frame = drawing.entities.find(row => row.id === dimensionId)
  const leader = drawing.entities.find(row => row.id === leaderId)
  if (!flange.recipe.flatness || !item || !requirement || frame?.type !== 'feature_control_frame' || leader?.type !== 'leader') {
    throw new Error('当前图版无法还原基体平面度标注')
  }
  const faceId = 'section-' + flange.recipe.flatness.face
  const face = drawing.entities.find(row => row.id === faceId)
  const profile = drawing.entities.find(row => row.id === leader.targetId)
  if (face?.type !== 'text' || profile?.type !== 'polyline') throw new Error('当前图版缺少 A-A 基体受控面')
  return { item, requirement, frame, leader, face, profile }
}

function compare(actual: Row[], expected: unknown, label: string, details: string[]) {
  if (actual.length !== 1) details.push(label + '缺失或重复')
  else if (!isDeepStrictEqual(actual[0], expected)) details.push(label + '与本版要求不符')
}

function checkInspection(inspection: Row, items: Row[], expected: ReturnType<typeof projection>,
  sheet: Snapshot['sheet'], details: string[]) {
  if (items.length !== 1) {
    details.push('检验特性缺失或重复')
    return
  }
  if (inspection.drawingId !== sheet.drawing.drawing_id || inspection.versionId !== sheet.versionId) {
    details.push('检验清单与当前图版不符')
    return
  }
  const { item, leader } = expected
  const body = rows.parse(inspection.features).filter(row => row.id === item.featureId)
  if (body.length !== 1) details.push('法兰基体特征缺失或重复')
  const views = rows.parse(inspection.views).filter(row => row.id === item.viewId)
  const regions = rows.parse(views[0]?.regions).filter(row => row.id === leader.targetId)
  if (views.length !== 1 || regions.length !== 1) details.push('A-A 全剖受控面关联缺失或重复')
  if (!isDeepStrictEqual(items[0]?.positions, item.positions)) details.push('检验特性的受控面测点不符')
  else if (!isDeepStrictEqual(items[0], item)) details.push('检验特性与本版平面度要求不符')
}

/**
 * @param snapshot 已核对图版身份的法兰清单及可用的 DWG 读数。
 * @returns 同一平面度的差异合并为一项，未指定时只提示残留记录。
 */
export function auditFlatness(snapshot: Snapshot): AuditIssue[] {
  const { sheet, readback } = snapshot
  const { flange } = sheet
  if (!flange || sheet.stem || sheet.drawing.drawing_id !== flange.drawingId) return []
  const drawing = fields.parse(snapshot.drawing)
  const inspection = fields.parse(sheet.inspection)
  const entities = rows.parse(drawing.entities)
  const requirements = rows.parse(drawing.requirements).filter(row => row.id === 'flatness' || row.source === source)
  const frames = entities.filter(row => row.id === dimensionId || (row.type === 'feature_control_frame' &&
    (row.source === source || rows.parse(row.cells)[0]?.symbol === 'flatness')))
  const leaders = entities.filter(row => row.id === leaderId || row.annotationId === dimensionId ||
    (row.type === 'leader' && row.source === source))
  const items = rows.parse(inspection.characteristics).filter(row => row.dimensionId === dimensionId ||
    row.parameter === 'flatness.tolerance' || row.requirementId === 'flatness')
  const reading = readback?.dimensions.find(row => row.dimensionId === dimensionId)
  const location = ['A-A 全剖', dimensionId, reading && '句柄 ' + reading.handle].filter(Boolean).join(' · ')
  const issue = { category: 'review', title: '基体平面度待核', location } as const
  const flatness = flange.recipe.flatness
  if (!flatness) {
    const residual = [requirements.length && '图面要求', items.length && '检验特性', leaders.length && '引线',
      frames.length && '公差框', reading && '回读'].filter(Boolean)
    if (!residual.length) return []
    return [{ ...issue, detail: '本版未指定基体平面度，仍有' + residual.join('、') + '记录' }]
  }

  let expected: ReturnType<typeof projection>
  try {
    expected = projection(sheet.versionId, flange)
  } catch (error) {
    const detail = error instanceof Error ? error.message : '请核对基体平面度原始要求'
    return [{ ...issue, detail }]
  }
  const details: string[] = []
  const { requirement, frame, leader, face, profile } = expected
  compare(requirements, requirement, '图面要求', details)
  compare(entities.filter(row => row.id === face.id), face, '受控面标识', details)
  compare(entities.filter(row => row.id === leader.targetId), profile, '受控面轮廓', details)
  compare(leaders, leader, '平面度引线', details)
  compare(frames, frame, '两格公差框', details)
  checkInspection(inspection, items, expected, sheet, details)
  if (reading) {
    if (reading.value !== flatness.tolerance) details.push(`公差回读值 ${reading.value} mm 不符`)
    const [x, y] = flatnessAnnotation(frame).label.at
    if (Math.hypot(reading.anchor[0] - x, reading.anchor[1] - y) > 1e-6) details.push('公差数值格回读位置不符')
  } else if (readback) {
    details.push('缺少平面度公差回读')
  }
  if (!details.length) return []
  return [{ ...issue, detail: ['本版要求 ' + requirement.statement, ...details].join(' · ') }]
}
