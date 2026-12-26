import { randomUUID } from 'node:crypto'
import { closeSync, constants, openSync } from 'node:fs'
import { copyFile, rename, unlink, writeFile } from 'node:fs/promises'
import { app, ipcMain, shell } from 'electron'
import type { IpcMainInvokeEvent } from 'electron'
import { basename, extname, join, parse } from 'node:path'
import type { BrowserWindow } from 'electron'
import { DESKTOP_IPC } from './ipc.ts'

const MAX_CAD_BYTES = 64 * 1024 * 1024

/** Install the CAD-only byte transfer and save-and-reveal entry point. */
export function installCadFileOpen(assertOwner: (event: IpcMainInvokeEvent) => BrowserWindow): void {
  ipcMain.handle(DESKTOP_IPC.cadFileOpen, async (event, value: unknown) => {
    assertOwner(event)
    if (typeof value !== 'object' || value === null || !('name' in value) || typeof value.name !== 'string'
      || !('bytes' in value) || !(value.bytes instanceof Uint8Array)) throw new Error('Invalid CAD file request')
    const safeName = basename(value.name)
    if (safeName !== value.name || safeName !== parse(safeName).base || !/\.(dxf|dwg)$/i.test(safeName)) {
      throw new Error('Only DXF and DWG files with a valid filename can be saved')
    }
    const bytes = value.bytes
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_CAD_BYTES) throw new Error('CAD file is empty or exceeds the 64 MB limit')

    return saveCadDownload(safeName, bytes)
  })
}

/** Copy a main-process verified drawing or preview into Downloads. */
export function downloadLocalDrawing(source: string) {
  return saveCadDownload(basename(source), source)
}

async function saveCadDownload(name: string, source: string | Uint8Array) {
  const path = reserveDownloadPath(name)
  const temporaryPath = `${path}.${randomUUID()}.partial`
  let completed = false
  try {
    if (typeof source === 'string') await copyFile(source, temporaryPath, constants.COPYFILE_EXCL)
    else await writeFile(temporaryPath, source, { flag: 'wx' })
    await rename(temporaryPath, path)
    completed = true
    shell.showItemInFolder(path)
    return { status: 'saved', path }
  } finally {
    await unlink(temporaryPath).catch(() => undefined)
    if (!completed) await unlink(path).catch(() => undefined)
  }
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
