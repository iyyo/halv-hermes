import { randomUUID } from 'node:crypto'
import { closeSync, openSync } from 'node:fs'
import { rename, unlink, writeFile } from 'node:fs/promises'
import { app, ipcMain } from 'electron'
import type { IpcMainInvokeEvent } from 'electron'
import { basename, extname, join, parse } from 'node:path'
import type { BrowserWindow } from 'electron'
import { openDownloadedCad } from './cad-open-file.ts'
import { DESKTOP_IPC } from './ipc.ts'

const MAX_CAD_BYTES = 64 * 1024 * 1024

/** Install the CAD-only byte transfer and local-open entry point. */
export function installCadFileOpen(assertOwner: (event: IpcMainInvokeEvent) => BrowserWindow): void {
  ipcMain.handle(DESKTOP_IPC.cadFileOpen, async (event, value: unknown) => {
    assertOwner(event)
    if (typeof value !== 'object' || value === null || !('name' in value) || typeof value.name !== 'string'
      || !('bytes' in value) || !(value.bytes instanceof Uint8Array)) throw new Error('Invalid CAD file request')
    const safeName = basename(value.name)
    if (safeName !== value.name || safeName !== parse(safeName).base || !/\.(dxf|dwg)$/i.test(safeName)) {
      throw new Error('Only DXF and DWG files with a valid filename can be opened')
    }
    const bytes = value.bytes
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_CAD_BYTES) throw new Error('CAD file is empty or exceeds the 64 MB limit')

    const path = reserveDownloadPath(safeName)
    const temporaryPath = `${path}.${randomUUID()}.partial`
    let completed = false
    try {
      await unlink(path)
      await writeFile(temporaryPath, bytes, { flag: 'wx' })
      await rename(temporaryPath, path)
      completed = true
      const entityCount = await openDownloadedCad(path)
      return { status: 'opened', path, entityCount }
    } catch (error) {
      throw error instanceof Error ? error : new Error(`AutoCAD could not open the drawing saved at ${path}`)
    } finally {
      await unlink(temporaryPath).catch((_error: NodeJS.ErrnoException) => {
        // The temporary file was renamed or was never created.
      })
      if (!completed) await unlink(path).catch((_error: NodeJS.ErrnoException) => {
        // A partial write is removed while a completed drawing is preserved.
      })
    }
  })
}

function reserveDownloadPath(name: string): string {
  const directory = app.getPath('downloads')
  const extension = extname(name)
  const stem = name.slice(0, name.length - extension.length)
  for (let index = 0; ; index++) {
    const path = join(directory, index === 0 ? name : `${stem} (${index})${extension}`)
    try {
      closeSync(openSync(path, 'wx'))
      return path
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST') continue
      throw error
    }
  }
}
