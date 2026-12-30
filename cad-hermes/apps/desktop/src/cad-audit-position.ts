/** MY05 核对原配方指定的孔组、基准顺序和同一版的逐孔检验记录。 */
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { AuditIssue } from './cad-audit-contract.ts'
import { frameAnnotation } from './cad-balloon-frame.ts'
import type { readFeatureSheet } from './cad-feature-sheet.ts'
import { flangeInspection } from './cad-flange-inspection.ts'
import { flangeManifest } from './cad-flange-manifest.ts'
import { positionSource, positionStatement } from './cad-flange-position.ts'
import { parseLocalDrawing } from './cad-local-drawing.ts'

type Snapshot = Awaited<ReturnType<typeof readFeatureSheet>>
const fields = z.record(z.string(), z.unknown()).catch({})
const rows = z.array(fields).catch([])
type Row = z.infer<typeof fields>
const dimensionId = 'position-dimension'

function annotation(row: Row) {
  return row.source === positionSource || String(row.id).startsWith('position-') ||
    row.annotationId === dimensionId || row.type === 'datum_feature' ||
    (row.type === 'feature_control_frame' && rows.parse(row.cells)[0]?.symbol === 'position')
}

// 清单允许按任意顺序存储图元，但基准格和测点的顺序有实际含义。
function sameRows(actual: Row[], expected: { id?: string | undefined }[]) {
  const byId = new Map(actual.map(row => [row.id, row]))
  return actual.length === expected.length && byId.size === actual.length &&
    expected.every(row => isDeepStrictEqual(byId.get(row.id), row))
}

export function auditPosition(snapshot: Snapshot): AuditIssue[] {
  const { sheet, readback } = snapshot
  const { flange } = sheet
  if (!flange || sheet.stem || sheet.drawing.drawing_id !== flange.drawingId) return []
  const spec = flange.recipe.position
  const drawing = fields.parse(snapshot.drawing)
  const entities = rows.parse(drawing.entities)
  const annotations = entities.filter(annotation)
  const requirements = rows.parse(drawing.requirements).filter(row => row.id === 'position' || row.source === positionSource)
  const inspection = fields.parse(sheet.inspection)
  const items = rows.parse(inspection.characteristics).filter(row => row.dimensionId === dimensionId ||
    row.parameter === 'position.tolerance' || row.requirementId === 'position' || fields.parse(row.source).path === positionSource)
  const reading = readback?.dimensions.find(row => row.dimensionId === dimensionId)
  const location = ['端视图', spec?.groupId.toUpperCase(), dimensionId, reading && '句柄 ' + reading.handle].filter(Boolean).join(' · ')
  const issue = { category: 'review', title: '孔组位置度待核', location } as const
  if (!spec) {
    const residual = [annotations.length && '形位标注', requirements.length && '图面要求',
      items.length && '检验特性', reading && '回读'].filter(Boolean)
    return residual.length ? [{ ...issue, detail: '本版未指定孔组位置度，仍有' + residual.join('、') + '记录' }] : []
  }

  const details: string[] = []
  try {
    const expected = parseLocalDrawing(JSON.stringify(flangeManifest(flange)))
    const design = flangeInspection(sheet.versionId, flange, expected)
    const item = design.characteristics.find(row => row.dimensionId === dimensionId)
    const requirement = expected.requirements?.find(row => row.id === 'position')
    const frame = expected.entities.find(row => row.id === dimensionId)
    if (!item || !requirement || frame?.type !== 'feature_control_frame') throw new Error('无法还原本版位置度要求')
    if (!sameRows(requirements, [requirement])) details.push('图面要求或关联图元不符')
    if (!sameRows(annotations, expected.entities.filter(row => row.source === positionSource))) {
      details.push('公差框、基准顺序或引线落点不符')
    }
    const targets = new Set(requirement.entities.filter(id => !id.startsWith('position-')))
    if (!sameRows(entities.filter(row => targets.has(String(row.id))), expected.entities.filter(row => row.id && targets.has(row.id)))) {
      details.push('受控孔或基准图元不符')
    }
    if (inspection.drawingId !== flange.drawingId || inspection.versionId !== sheet.versionId || !sameRows(items, [item])) {
      details.push('图版、检验特性或逐孔测点不符')
    }
    const controlled = (row: { featureId?: unknown }) => row.featureId === item.featureId
    const instances = rows.parse(inspection.instances).filter(row => controlled(row))
    const features = rows.parse(inspection.features).filter(row => row.id === item.featureId)
    if (!sameRows(features, design.features.filter(row => row.id === item.featureId)) ||
        !sameRows(instances, design.instances.filter(controlled))) details.push('受控孔组或孔位不符')
    if (reading) {
      if (reading.value !== spec.tolerance) details.push('公差带直径回读值不符')
      const [x, y] = frameAnnotation(frame).label.at
      if (Math.hypot(reading.anchor[0] - x, reading.anchor[1] - y) > 1e-6) details.push('直径数值格回读位置不符')
    } else if (readback) details.push('缺少位置度公差回读')
  } catch (error) {
    details.push(error instanceof Error ? error.message : '请核对孔组位置度原始要求')
  }
  return details.length ? [{ ...issue, detail: ['本版要求 ' + positionStatement(spec), ...details].join(' · ') }] : []
}
