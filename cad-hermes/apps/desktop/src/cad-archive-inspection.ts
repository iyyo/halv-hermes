/** 从本地发布的图版提取归档所需的标注、原生回读和测点。 */
import { readFeatureSheet } from './cad-feature-sheet.ts'
import type { InspectionItem, InspectionSheet } from './cad-inspection-contract.ts'
import { validatedInspectionDrawing } from './cad-inspection-read.ts'
import type { LocalDrawingFiles } from './cad-local-delivery.ts'
import { measurementDesign, measurementDesignOf, measurementTarget } from './cad-measurement-contract.ts'
import { reportMeta } from './cad-report-contract.ts'

const invalidPoints = '归档检验特性或测点关联无效，请核对漏项、重复项和测点数量。'

function archivePositions(item: InspectionItem) {
  const seen = new Set<string>()
  return item.positions.map(({ id, label }) => {
    if (seen.has(id) || !id.startsWith(item.id + '/') || id.length === item.id.length + 1 || id.includes('\0') ||
        !measurementTarget.shape.positionId.safeParse(id).success ||
        label.includes('\0') || !measurementDesign.shape.positionLabel.safeParse(label).success) throw new Error(invalidPoints)
    seen.add(id)
    return { id, label }
  })
}

function archiveItems(sheet: InspectionSheet) {
  const items = []
  const dimensions = new Set<string>()
  let pointCount = 0
  // 读取时已校验特性 ID 唯一，多个视图共用该特性的标注与测点。
  for (const item of sheet.characteristics) {
    if (item.reference) continue
    const first = item.positions[0]
    pointCount += item.positions.length
    if (!first || !item.id.startsWith(sheet.drawingId + '/') || item.id.includes('\0') ||
        !measurementTarget.shape.itemId.safeParse(item.id).success || dimensions.has(item.dimensionId) ||
        !reportMeta.shape.pointCount.safeParse(pointCount).success) throw new Error(invalidPoints)
    dimensions.add(item.dimensionId)
    const positions = archivePositions(item)
    try {
      const { positionLabel: _positionLabel, ...design } = measurementDesignOf(sheet, item, first)
      items.push({ itemId: item.id, design, positions })
    } catch (cause) {
      throw new Error('图版的测点设计信息无效，请核对检验清单。', { cause })
    }
  }
  if (!items.length) throw new Error(invalidPoints)
  return items
}

/**
 * @param jobId 本次发布的图版 UUID，改版时与图纸族 ID 不同。
 * @param files 本机发布的 DWG、清单摘要及零件参数。
 * @returns inspection.json 的 UTF-8 文本。普通图无附件，检验图校验失败时终止归档。
 */
export async function buildArchiveInspection(jobId: string, files: LocalDrawingFiles): Promise<string | undefined> {
  if (!files.flange && !files.stem) return undefined
  if (!files.featureHash) throw new Error('图版缺少检验清单摘要，请重新出图。')
  const snapshot = await readFeatureSheet({ ...files, jobId }).catch((cause: unknown) => {
    throw new Error('无法核对归档检验清单，请恢复同版清单及 DWG 或重新出图。', { cause })
  })
  // 旧法兰可按几何恢复本地显示，归档只接受发布时实际保存的检验快照。
  if (snapshot.sheet.inspection === undefined) throw new Error('图版缺少归档检验清单，请重新出图。')
  const { sheet, parentId } = validatedInspectionDrawing(snapshot)
  return serializeArchiveInspection(sheet, parentId)
}

/** 为已校验的图版编码归档附件，按 UTF-8 计算传输大小。 */
export function serializeArchiveInspection(sheet: InspectionSheet, parentId: string | null) {
  const jobId = sheet.versionId
  const json = JSON.stringify({ schemaVersion: 1, jobId, parentId: parentId ?? undefined, items: archiveItems(sheet) })
  if (Buffer.byteLength(json, 'utf8') > 8 * 1024 * 1024) throw new Error('归档检验清单超过 8 MiB，请核对检验范围。')
  return json
}
