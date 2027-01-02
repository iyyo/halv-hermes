import { readFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { z } from 'zod'
import type { StemVersion } from './cad-part-version.ts'
import { runKernel } from './maiyulao-kernel.ts'
import { desktopCadVersion } from './maiyulao-runtime.ts'

const manifest = z.object({
  schemaVersion: z.literal(1),
  skillId: z.literal('maiyulao-cad'),
  runtime: z.object({ kind: z.literal('host-tool'), tools: z.array(z.string()) }),
})
const count = z.int().nonnegative()
const findings = z.array(z.record(z.string(), z.unknown()))
const drawingNotes = z.array(z.object({
  source_document_id: z.literal(0), space: z.literal('Model'), block_path: z.array(z.unknown()).length(0),
  etype: z.literal('TEXT'), layer: z.literal('NOTES'), handle_hex: z.string().regex(/^(?!0+$)[A-F0-9]{1,16}$/iu),
  text: z.string().max(2000), points: z.tuple([z.tuple([z.number(), z.number()])]),
  height: z.number().positive(), rotation_deg: z.number(),
})).max(2000)
const noteQuery = z.object({
  active_layout: z.literal('Model'), degraded: z.literal(false), truncated: z.literal(false),
  invalid_entities_skipped: z.literal(0), total: count, entities: drawingNotes,
}).refine(result => result.total === result.entities.length)

export const valveAuditReport = z.object({
  total_dims: count,
  dim_anomalies_total: count,
  dim_anomalies: findings.default([]),
  dim_anomalies_truncated: z.boolean().default(false),
  degraded: z.boolean(),
  drawingNotes: drawingNotes.nullish(),
  mcad: z.object({
    pmi: z.object({
      ok: z.boolean(),
      degraded: z.boolean(),
      layout: z.string(),
      balloon_count: count,
      balloons: findings,
      annotation_attributions: findings.optional(),
    }).nullish(),
  }).nullish(),
  spec_audit: z.object({
    error_count: count,
    warning_count: count,
    truncated: z.boolean(),
    findings,
  }),
})

// PMI can omit the square angle or the thread hand. Read complete TEXT separately.
async function readNotes(drawing: string, signal: AbortSignal) {
  try {
    const response = await runKernel(dirname(drawing), {
      operation: 'query',
      optionsJson: { type: 'TEXT', layer: 'NOTES', layout: 'Model', limit: 2000, 'include-points': true, 'no-rotate': true },
    }, [basename(drawing)], signal)
    return noteQuery.parse(response).entities
  } catch (error) {
    console.warn('cad_valve_notes_unavailable', error instanceof Error ? error.name : 'unknown')
    return null
  }
}

/**
 * @param active Directory of active managed skills owned by the desktop.
 * @returns Whether this installation exposes the local drawing tool.
 */
export async function maiyulaoEnabled(active: string) {
  const file = join(active, 'maiyulao-cad', 'skill.json')
  const data = await readFile(file, 'utf8').catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  })
  if (data === undefined) return false
  const skill = manifest.parse(JSON.parse(data))
  return skill.runtime.tools.includes('halv_maiyulao_cad')
}

/**
 * Run a supplementary format check on the private DWG after native readback.
 * @param active Directory containing the enabled managed skills.
 * @param drawing Private DWG path owned by the delivery job.
 * @param progress Notify the drawing channel only once the enabled tool is ready to run.
 * @param stem Saved stem recipe, used to request text evidence for square ends and threads.
 * @returns Findings for the feature sheet and a short status, or nothing for a disabled skill.
 */
export async function auditValveDrawing(active: string, drawing: string, progress?: (message: string) => void,
  stem?: StemVersion) {
  try {
    if (!await maiyulaoEnabled(active)) return
    progress?.('正在检查 DWG 文件规范和尺寸标注')
    const signal = AbortSignal.timeout(12_000)
    const result = await runKernel(dirname(drawing), {
      operation: 'audit', optionsJson: { domain: 'mcad', spec: true },
    }, [basename(drawing)], signal)
    const audit = valveAuditReport.parse(result)
    if (stem?.recipe.segments.some(segment => segment.square || segment.thread)) {
      audit.drawingNotes = await readNotes(drawing, signal)
    }
    const spec = audit.spec_audit
    const detail = spec.truncated || audit.degraded || audit.dim_anomalies_truncated || audit.drawingNotes === null
      ? '部分结果待核。' : ''
    const summary = `DWG 文件规范检查发现 ${spec.error_count} 个错误、${spec.warning_count} 个警告，尺寸异常 ${audit.dim_anomalies_total} 项。${detail}`
    return { summary, record: { version: desktopCadVersion(), status: 'completed', ...audit } }
  } catch (error) {
    console.warn('cad_valve_audit_unavailable', error instanceof Error ? error.name : 'unknown')
    return { summary: 'DWG 文件规范检查未完成，请单独审图。', record: { version: desktopCadVersion(), status: 'unavailable' } }
  }
}
