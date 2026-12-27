import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CadOutputFolder } from '../src/cad-output-folder.ts'
import { CadLocalResultStore } from '../src/cad-local-result-store.ts'
import { createLocalCadChannel } from '../src/cad-local-drawing.ts'
import { validateLocalDwg } from '../src/cad-restore-result.ts'

let base: string
let documents: string
let custom: string
let output: CadOutputFolder
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'cad-output-')))
  documents = join(base, 'Documents')
  custom = join(base, '阀门 设计图')
  await Promise.all([mkdir(documents), mkdir(custom)])
  output = await CadOutputFolder.load(base, documents)
})
afterEach(async () => { await rm(base, { recursive: true, force: true }) })

it('persists a native selection across restart, cancellation and reset', async () => {
  expect(await output.status()).toMatchObject({ path: documents, isDefault: true })
  expect(await output.change(async () => custom)).toMatchObject({ path: custom, isDefault: false })
  expect(await readdir(custom)).toEqual([])
  const restarted = await CadOutputFolder.load(base, documents)
  const cancel = vi.fn(async () => undefined)
  expect(await restarted.change(cancel)).toMatchObject({ path: custom, isDefault: false })
  expect(cancel).toHaveBeenCalledWith(custom)
  await restarted.change()
  expect((await CadOutputFolder.load(base, documents)).path).toBe(documents)
})

it('leaves the current choice intact for a failed picker, unavailable folder or failed persistence', async () => {
  expect(await output.change(async () => join(base, 'missing'))).toHaveProperty('error', expect.stringContaining('可写'))
  expect(await output.change(async () => { throw new Error() })).toHaveProperty('error', expect.stringContaining('设置失败'))
  await writeFile(join(base, 'desktop'), 'blocked')
  expect(await output.change(async () => custom)).toHaveProperty('error', expect.stringContaining('设置失败'))
  expect(output.roots).toEqual([documents])
})

it('does not silently redirect writes when the selected drive disappears', async () => {
  await output.change(async () => custom)
  await rm(custom, { recursive: true })
  await expect(output.writablePath()).rejects.toThrow('重新选择')
  expect(await output.status()).toMatchObject({ path: custom, isDefault: false })
  expect((await output.status()).error).toContain('重新选择')
  await output.change()
  expect(await output.writablePath()).toBe(documents)
})

it('recovers old results after changing folders without accepting a third root', async () => {
  const results = join(base, 'results')
  const store = new CadLocalResultStore(results, output)
  await output.change(async () => custom)
  const drawing = async (root: string) => {
    const dwgPath = join(await mkdtemp(join(root, 'HALV-CAD-')), 'test.dwg')
    await writeFile(dwgPath, 'AC1015'.padEnd(1200))
    return dwgPath
  }
  for (const path of [documents, custom]) {
    await store.save(path, { jobId: randomUUID(), dwgPath: await drawing(path), summary: 'ok' })
  }
  await output.change()
  const restarted = await CadOutputFolder.load(base, documents)
  const recovered = new CadLocalResultStore(results, restarted)
  for (const path of [documents, custom]) {
    expect(await recovered.read(path)).toEqual(store.current(path))
  }
  await expect(validateLocalDwg(restarted, await drawing(base))).rejects.toThrow('不属于本机输出目录')
})

it('serves the current vector conversion target and preview roots without restarting the host', async () => {
  const channel = createLocalCadChannel(output, '', vi.fn(), vi.fn())
  const request = (operation: string) => new Promise((resolve) => {
    const receive = channel.attach({ connected: true, send(message) { resolve(message); return true }, kill: vi.fn() },
      { fail: vi.fn(), stopping: () => false })
    receive({ type: 'halv-cad-local', operation, requestId: randomUUID() })
  })
  expect(await request('output-root')).toMatchObject({ value: documents })
  await output.change(async () => custom)
  expect(await request('output-root')).toMatchObject({ value: custom })
  await output.change()
  expect(await request('output-roots')).toMatchObject({ value: JSON.stringify([documents, custom]) })
})
