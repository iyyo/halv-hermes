import { createHash } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { flangeVersion } from './cad-flange-manifest.ts'
import { stemVersion } from './cad-part-version.ts'
import { squareRuleVersion } from './cad-stem-manifest.ts'
import { readbackEntity, verifyReadback } from './cad-readback.ts'
import type { LocalDrawingFiles } from './cad-local-delivery.ts'

const featureSheet = z.object({
  versionId: z.uuid(),
  stem: stemVersion.optional(),
  flange: flangeVersion.optional(),
  drawing: z.object({
    drawing_id: z.uuid(),
    requirements: z.array(z.object({ id: z.string().optional() })).optional(),
    entities: z.array(readbackEntity).max(2000),
  }),
  inspection: z.unknown().optional(),
  positionViews: z.unknown().optional(),
  restore: z.object({ sessionId: z.string().min(1).max(256), jobId: z.uuid(), revision: z.int().positive(),
    mode: z.enum(['model_calibrated', 'estimated']) }).optional(),
  cadReadback: z.unknown().optional(),
  maiyulaoAudit: z.unknown().optional(),
})

/**
 * Resolve the sidecar only from a session-owned, validated DWG. A historical export
 * without a stored digest may supply design data, never trusted DWG observations.
 * @param result Persisted version selected through CadLocalResultStore.
 * @returns Original bytes for download and the matched inspection snapshot.
 */
export async function readFeatureSheet(result: LocalDrawingFiles & { jobId: string }) {
  const { dwgPath, jobId, featureHash, stem, flange } = result
  const path = join(dirname(dwgPath), '图纸特性.json')
  if (await realpath(path) !== path) throw new Error('清单路径无效。')
  const info = await stat(path)
  if (!info.isFile() || info.size > 64 * 1024 * 1024) throw new Error('清单文件无效。')
  const bytes = await readFile(path)
  if (featureHash && createHash('sha256').update(bytes).digest('hex') !== featureHash) {
    throw new Error('图纸特性清单已变化，请恢复原文件或重新出图。')
  }
  const data: unknown = JSON.parse(bytes.toString('utf8'))
  const parsed = featureSheet.safeParse(data)
  if (!parsed.success) throw new Error('图纸特性清单格式无效，请重新出图。')
  const sheet = parsed.data
  const version = stem ?? flange
  if (sheet.restore) {
    if (version || sheet.versionId !== jobId || sheet.restore.jobId !== jobId ||
        sheet.drawing.drawing_id !== jobId || sheet.restore.sessionId.trim() === '') {
      throw new Error('清单与当前还原图版不匹配。')
    }
  } else if (!version || Boolean(stem) === Boolean(flange) || sheet.versionId !== jobId ||
    sheet.drawing.drawing_id !== version.drawingId ||
    JSON.stringify(sheet.stem) !== JSON.stringify(stemVersion.optional().parse(stem)) ||
    JSON.stringify(sheet.flange) !== JSON.stringify(flangeVersion.optional().parse(flange))) {
    throw new Error('清单与当前图版不匹配。')
  }
  if (stem?.squareRule) {
    const expected = squareRuleVersion(stem.squareRule)
    if (!z.object({ ruleVersion: z.literal(expected) }).safeParse(sheet.inspection).success) {
      throw new Error('清单中的方头企标版本与当前图版不匹配。')
    }
  }
  const readback = featureHash && sheet.cadReadback != null
    ? await verifyReadback(sheet.cadReadback, dwgPath, sheet.drawing.entities, Boolean(flange), Boolean(sheet.restore))
    : undefined
  return { bytes, sheet, readback, drawing: z.object({ drawing: z.unknown() }).parse(data).drawing }
}
