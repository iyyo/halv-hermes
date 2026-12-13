import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMainInvokeEvent } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({ app: { getPath: vi.fn() }, ipcMain: { handle: vi.fn() } }))
const openCad = vi.hoisted(() => vi.fn<(_: string) => Promise<number>>())
vi.mock('electron', () => electron)
vi.mock('../src/cad-open-file.ts', () => ({ openDownloadedCad: openCad }))

import { installCadFileOpen } from '../src/cad-file-open.ts'
import { DESKTOP_IPC } from '../src/ipc.ts'

let root: string | undefined
afterEach(async () => {
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
  vi.clearAllMocks()
})

async function setup() {
  root = await mkdtemp(join(tmpdir(), 'dsh-cad-open-'))
  electron.app.getPath.mockReturnValue(root)
  openCad.mockResolvedValue(3)
  const assertOwner = vi.fn()
  installCadFileOpen(assertOwner as never)
  const handler = electron.ipcMain.handle.mock.calls.find(([channel]) => channel === DESKTOP_IPC.cadFileOpen)?.[1] as
    (event: IpcMainInvokeEvent, value: unknown) => Promise<unknown>
  return { assertOwner, open: (value: unknown) => handler({} as IpcMainInvokeEvent, value) }
}

it('writes the original bytes and opens the completed drawing', async () => {
  const harness = await setup()
  const bytes = new Uint8Array([0, 1, 13, 10, 255])
  await expect(harness.open({ name: 'drawing.dxf', bytes })).resolves.toEqual({
    status: 'opened', path: join(root!, 'drawing.dxf'), entityCount: 3,
  })
  expect(await readFile(join(root!, 'drawing.dxf'))).toEqual(Buffer.from(bytes))
  expect(openCad).toHaveBeenCalledWith(join(root!, 'drawing.dxf'))
  expect(harness.assertOwner).toHaveBeenCalledOnce()
})

it('keeps existing drawings and preserves the completed file when AutoCAD fails', async () => {
  const harness = await setup()
  await writeFile(join(root!, 'drawing.dxf'), 'existing')
  openCad.mockRejectedValueOnce(new Error('AutoCAD unavailable'))
  await expect(harness.open({ name: 'drawing.dxf', bytes: new Uint8Array([1, 2]) })).rejects.toThrow('AutoCAD unavailable')
  expect(await readFile(join(root!, 'drawing.dxf'), 'utf8')).toBe('existing')
  expect(await readFile(join(root!, 'drawing (1).dxf'))).toEqual(Buffer.from([1, 2]))
  expect(await readdir(root!)).toEqual(['drawing (1).dxf', 'drawing.dxf'])
})

it.each([
  { name: '../drawing.dxf', bytes: new Uint8Array([1]) },
  { name: 'drawing.txt', bytes: new Uint8Array([1]) },
  { name: 'drawing.dxf', bytes: new Uint8Array() },
])('rejects invalid CAD file requests', async value => {
  const harness = await setup()
  await expect(harness.open(value)).rejects.toThrow()
  expect(openCad).not.toHaveBeenCalled()
  expect(await readdir(root!)).toEqual([])
})
