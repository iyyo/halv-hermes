import { open } from 'node:fs/promises'
import { basename } from 'node:path'
import { cadManagementAccess } from './cad-management.ts'
import { logCadRequest } from './cad-request-log.ts'
import type { FlangeOperation } from './cad-flange.ts'

const fileLimit = 8 * 1024 * 1024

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

export async function archiveDrawing(id: string, dwgPath: string, preview: string | readonly FlangeOperation[]): Promise<void> {
  try {
    const { origin, key, device } = await cadManagementAccess()
    const body = new FormData()
    const name = basename(dwgPath)
    body.set('name', name)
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
    if (!response.ok || (await response.json()).code !== 200) throw new Error('cad_archive_rejected')
    logCadRequest('cad_archive_completed', { requestId: id })
  } catch (error) {
    logCadRequest('cad_archive_failed', { requestId: id, errorType: error instanceof Error ? error.name : 'unknown' })
    throw error
  }
}
