import type { ExecFileOptionsWithBufferEncoding } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { precisionImage } from '../src/cad-precision-image.ts'

type Complete = (error: Error | null, stdout: Buffer) => void
const execFile = vi.hoisted(() => vi.fn((
  _file: string, _args: string[], _options: ExecFileOptionsWithBufferEncoding, _done: Complete,
) => ({ stdin: new PassThrough(), kill: vi.fn() })))
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(), execFile,
}))

beforeEach(() => {
  vi.stubGlobal('process', { ...process, platform: 'win32', env: { SystemRoot: 'C:\\Windows', TOKEN: 'private' } })
})

afterEach(() => {
  vi.unstubAllGlobals()
  execFile.mockClear()
})

function finish(index: number, width: number) {
  const png = Buffer.alloc(33)
  png.write('89504e470d0a1a0a0000000d49484452', 'hex')
  png.writeUInt32BE(width, 16)
  png.writeUInt32BE(600, 20)
  execFile.mock.calls[index]![3](null, png)
}

it('shares one isolated render across independent reads and releases a completed page', async () => {
  const requests = Array.from({ length: 12 }, () => precisionImage(Buffer.from('drawing'), 2))
  expect(execFile).toHaveBeenCalledTimes(1)
  const [file, args, options] = execFile.mock.calls[0]!
  expect(file).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
  expect(args).toEqual(['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', expect.any(String)])
  expect(options).toEqual({
    env: { SystemRoot: 'C:\\Windows', CAD_PAGE: '2', CAD_EDGE: '2048' },
    windowsHide: true, encoding: 'buffer', timeout: 15_000, maxBuffer: 8 * 1024 * 1024,
  })
  finish(0, 800)
  const images = await Promise.all(requests)
  expect(images.every(image => image.width === 800 && image.data === images[0]!.data)).toBe(true)
  expect(images[1]).not.toBe(images[0])

  const reopened = precisionImage(Buffer.from('drawing'), 2)
  expect(execFile).toHaveBeenCalledTimes(2)
  finish(1, 900)
  await expect(reopened).resolves.toMatchObject({ width: 900 })
})

it('limits workers, coalesces queued reads and keeps document bytes and pages independent', async () => {
  const first = precisionImage(Buffer.from('A'), 1)
  const second = precisionImage(Buffer.from('A'), 2)
  const input = Buffer.from('B')
  const queued = precisionImage(input, 1)
  input.fill(0)
  const duplicate = precisionImage(Buffer.from('B'), 1)
  const last = precisionImage(Buffer.from('A'), 3)
  expect(execFile).toHaveBeenCalledTimes(2)

  finish(1, 200)
  await expect(second).resolves.toMatchObject({ width: 200 })
  expect(execFile).toHaveBeenCalledTimes(3)
  const queuedProcess = execFile.mock.results[2]!
  if (queuedProcess.type !== 'return') throw new Error('Queued render did not start')
  expect(queuedProcess.value.stdin.read()).toEqual(Buffer.from('B'))
  const joined = precisionImage(Buffer.from('B'), 1)
  finish(0, 100)
  await expect(first).resolves.toMatchObject({ width: 100 })
  expect(execFile.mock.calls.map(call => call[2].env?.CAD_PAGE)).toEqual(['1', '2', '1', '3'])
  finish(3, 300)
  finish(2, 400)
  const images = await Promise.all([queued, duplicate, joined, last])
  expect(images.map(image => image.width)).toEqual([400, 400, 400, 300])
  expect(execFile).toHaveBeenCalledTimes(4)
})

it('bounds PDF waiting pages across documents and admits retries as soon as a slot opens', async () => {
  const read = (page: number) => precisionImage(Buffer.from('A'), page)
  const pages = [1, 2, 3, 4, 5, 6].map(read)
  const active = read(1)
  const queued = read(6)
  await expect(read(7)).rejects.toThrow('队列已满，请稍后重试')
  await expect(precisionImage(Buffer.from('B'), 1)).rejects.toThrow('队列已满，请稍后重试')
  expect(execFile).toHaveBeenCalledTimes(2)

  finish(0, 100)
  await expect(active).resolves.toMatchObject({ width: 100 })
  pages.push(read(7))
  for (let index = 1; index < pages.length; index++) {
    finish(index, (index + 1) * 100)
    await pages[index]
  }
  await expect(queued).resolves.toMatchObject({ width: 600 })
  await expect(pages[6]).resolves.toMatchObject({ width: 700 })
  expect(execFile.mock.calls.map(call => call[2].env?.CAD_PAGE)).toEqual(['1', '2', '3', '4', '5', '6', '7'])
})

it.each([
  [Object.assign(new Error(), { killed: true }), '预览超时'],
  [new Error('spawn failed'), '页面渲染失败'],
  [null, '预览格式无效'],
] as const)('releases the slot and permits a retry after %s (%s)', async (error, message) => {
  const read = () => precisionImage(Buffer.from('A'), 1)
  const failures = Promise.all([read(), read()].map(request => expect(request).rejects.toThrow(message)))
  const other = precisionImage(Buffer.from('A'), 2)
  const waiting = precisionImage(Buffer.from('A'), 3)
  expect(execFile).toHaveBeenCalledTimes(2)
  execFile.mock.calls[0]![3](error, Buffer.alloc(0))
  await failures
  expect(execFile).toHaveBeenCalledTimes(3)
  finish(2, 300)
  await expect(waiting).resolves.toMatchObject({ width: 300 })

  const retry = read()
  expect(execFile).toHaveBeenCalledTimes(4)
  finish(3, 100)
  finish(1, 200)
  await expect(retry).resolves.toMatchObject({ width: 100 })
  await expect(other).resolves.toMatchObject({ width: 200 })
})
