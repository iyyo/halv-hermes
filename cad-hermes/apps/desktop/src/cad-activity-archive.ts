import { open } from 'node:fs/promises'
import { basename } from 'node:path'
import { z } from 'zod'
import { cadManagementAccess } from './cad-management.ts'
import { logCadRequest } from './cad-request-log.ts'
import type { FlangeOperation } from './cad-flange.ts'
import type { RuleScope } from './cad-rule-contract.ts'

export type RuleUsage = RuleScope & { releaseId: string | null; version: number; side: number }

const fileLimit = 8 * 1024 * 1024
const archiveReceipt = z.object({ code: z.literal(200) })
const inspectionReceipt = archiveReceipt.extend({ data: z.object({ inspectionArchived: z.literal(true) }) })

async function drawingBlob(path: string, type: string): Promise<Blob> {
  const file = await open(path, 'r')
  try {
    const metadata = await file.stat()
    if (!metadata.isFile() || metadata.size > fileLimit) throw new Error('cad_archive_file_size')
    const buffer = new Uint8Array(fileLimit + 1)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, null)
      if (!bytesRead) break
      length += bytesRead
    }
    if (length > fileLimit) throw new Error('cad_archive_file_size')
    return new Blob([buffer.subarray(0, length)], { type })
  } finally {
    await file.close()
  }
}

/**
 * @param id 当前图版编号。
 * @param dwgPath 待归档的 DWG 路径。
 * @param preview PDF 路径或原生绘图的几何预览。
 * @param usage 选用企标时随图归档的规则快照。
 * @param inspection 同版检验 JSON，携带时须由后台确认已归档，省略时只校验原回执。
 * @returns 后台确认归档后完成，上传或回执校验失败时拒绝。
 */
export async function archiveDrawing(
  id: string, dwgPath: string, preview: string | readonly FlangeOperation[], usage?: RuleUsage, inspection?: string,
): Promise<void> {
  try {
    const { origin, key, device } = await cadManagementAccess()
    const body = new FormData()
    const name = basename(dwgPath)
    body.set('name', name)
    if (usage) body.set('ruleUsage', JSON.stringify(usage))
    if (inspection !== undefined) {
      if (Buffer.byteLength(inspection, 'utf8') > fileLimit) throw new Error('cad_archive_file_size')
      body.set('inspection', new Blob([inspection], { type: 'application/json' }), 'inspection.json')
    }
    body.set('dwg', await drawingBlob(dwgPath, 'application/octet-stream'), name)
    if (typeof preview === 'string') body.set('pdf', await drawingBlob(preview, 'application/pdf'), 'drawing.pdf')
    else body.set('geometry', JSON.stringify(preview))
    const response = await fetch(new URL('/cad/desktop/drawing-archive/' + encodeURIComponent(id), origin), {
      method: 'POST',
      headers: { 'x-cad-desktop-key': key, 'x-cad-desktop-device': device },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(45_000),
    })
    const receipt: unknown = response.ok ? await response.json() : null
    const expected = inspection === undefined ? archiveReceipt : inspectionReceipt
    if (!expected.safeParse(receipt).success) throw new Error('cad_archive_rejected')
    logCadRequest('cad_archive_completed', { requestId: id })
  } catch (error) {
    logCadRequest('cad_archive_failed', { requestId: id, errorType: error instanceof Error ? error.name : 'unknown' })
    throw error
  }
}
