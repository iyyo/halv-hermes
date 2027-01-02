/** Exercise the pinned Windows installer with real ZIPs in a private cache. */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { beforeEach, expect, it, vi } from 'vitest'
import { desktopCadVersion, maiyulaoCli, maiyulaoVersion } from '../src/maiyulao-runtime.ts'

const executable = 'maiyulao-cad.exe'
const binary = strToU8('fixture CLI')
const archiveHash = '0bd060951936fa8ce079e86a6947e1fcd0e350d5b800d849c12c09cc938f8c68'
const binaryHash = 'ac654cd2b856bda2101a18d03e5d6d46ad41b0eb80f43624fc819c2c93e1a2f6'
const releaseHashes = new Map<string, string>()

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, rename: vi.fn(fs.rename) }
})

// Only the exact fixture bytes stand in for the two pinned upstream artifacts.
vi.mock('node:crypto', async (original) => {
  const crypto = await original<typeof import('node:crypto')>()
  return {
    ...crypto,
    hash(algorithm: string, bytes: Uint8Array) {
      const digest = crypto.hash(algorithm, bytes, 'hex')
      return releaseHashes.get(digest) ?? digest
    },
  }
})

function release(files: Record<string, Uint8Array> = { [executable]: binary, 'runtime.dat': strToU8('data') }) {
  const bytes = new Uint8Array(zipSync(files))
  releaseHashes.set(createHash('sha256').update(bytes).digest('hex'), archiveHash)
  return new Response(bytes)
}

const download = vi.fn<typeof fetch>()
const install = (signal = new AbortController().signal) => maiyulaoCli(signal)
let root: string
let target: string
let exe: string

beforeEach(async () => {
  const local = await mkdtemp(join(tmpdir(), 'halv-maiyulao-runtime-'))
  root = join(local, 'HALV-CAD', 'cad-runtimes')
  target = join(root, 'maiyulao-13.4.0')
  exe = join(target, executable)
  releaseHashes.clear()
  releaseHashes.set(createHash('sha256').update(binary).digest('hex'), binaryHash)
  download.mockReset().mockImplementation(async () => release())
  vi.stubGlobal('fetch', download)
  vi.stubGlobal('process', {
    ...process, platform: 'win32', arch: 'x64', env: { ...process.env, LOCALAPPDATA: local },
  })
  return async () => {
    vi.unstubAllGlobals()
    await rm(local, { recursive: true, force: true, maxRetries: 3 })
  }
})

it('runs only the bundled kernel in packaged Electron, including when the old cache exists', async () => {
  await mkdir(target, { recursive: true })
  await writeFile(exe, binary)
  vi.stubGlobal('process', { ...process, defaultApp: false, resourcesPath: root })
  expect(desktopCadVersion()).toBe('14.0.0')
  await expect(install()).rejects.toMatchObject({ code: 'MAIYULAO_EXECUTABLE' })
  const folder = join(root, 'halv', 'maiyulao')
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, executable), binary)
  await expect(install()).resolves.toBe(join(folder, executable))
  expect(download).not.toHaveBeenCalled()
})

it('installs the pinned Windows release alongside the previous version and reuses it offline', async () => {
  const old = join(root, 'maiyulao-13.1.0')
  await mkdir(old, { recursive: true })
  await writeFile(join(old, executable), 'previous CLI')
  expect(maiyulaoVersion).toBe('13.4.0')
  const signal = new AbortController().signal
  await expect(install(signal)).resolves.toBe(exe)
  expect(download).toHaveBeenCalledWith(
    'https://github.com/daugf2527/maiyulao-cad/releases/download/v13.4.0/maiyulao-cad-v13.4.0-windows-x86_64.zip',
    expect.objectContaining({ signal }),
  )
  expect(await readFile(exe)).toEqual(Buffer.from(binary))
  expect(await readFile(join(target, 'runtime.dat'), 'utf8')).toBe('data')
  download.mockRejectedValue(new TypeError('offline'))
  await expect(install()).resolves.toBe(exe)
  expect(download).toHaveBeenCalledTimes(1)
  expect(await readFile(join(old, executable), 'utf8')).toBe('previous CLI')
  expect((await readdir(root)).sort()).toEqual(['maiyulao-13.1.0', 'maiyulao-13.4.0'])
})

it('repairs a damaged executable only after a verified replacement is available', async () => {
  await mkdir(target, { recursive: true })
  await writeFile(exe, 'corrupt')
  download.mockResolvedValueOnce(new Response('bad zip'))
  await expect(install()).rejects.toThrow('安装包校验失败')
  expect(await readFile(exe, 'utf8')).toBe('corrupt')
  expect(await readdir(root)).toEqual(['maiyulao-13.4.0'])
  await expect(install()).resolves.toBe(exe)
  expect(await readFile(exe)).toEqual(Buffer.from(binary))
  expect(download).toHaveBeenCalledTimes(2)
})

it('replaces an incomplete nonempty directory without mixing extracted files', async () => {
  await mkdir(target, { recursive: true })
  await writeFile(join(target, 'stale.dll'), 'partial install')
  await expect(install()).resolves.toBe(exe)
  expect((await readdir(target)).sort()).toEqual([executable, 'runtime.dat'])
  expect(await readdir(root)).toEqual(['maiyulao-13.4.0'])
})

it('replaces a junction to an old release without modifying the linked directory', async () => {
  const old = join(root, 'maiyulao-13.1.0')
  await mkdir(old, { recursive: true })
  await writeFile(join(old, executable), 'previous CLI')
  await symlink(old, target, 'junction')
  await expect(install()).resolves.toBe(exe)
  expect(await readFile(exe)).toEqual(Buffer.from(binary))
  expect(await readFile(join(old, executable), 'utf8')).toBe('previous CLI')
  expect(await readdir(old)).toEqual([executable])
})

it('restores the damaged directory if publishing fails and allows a fresh retry', async () => {
  await mkdir(target, { recursive: true })
  await writeFile(exe, 'corrupt')
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  const busy = Object.assign(new Error('busy'), { code: 'EBUSY' })
  vi.mocked(rename).mockImplementationOnce(fs.rename).mockRejectedValueOnce(busy)
  await expect(install()).rejects.toMatchObject({ code: 'MAIYULAO_INSTALL', cause: busy })
  expect(await readFile(exe, 'utf8')).toBe('corrupt')
  expect(await readdir(root)).toEqual(['maiyulao-13.4.0'])
  await expect(install()).resolves.toBe(exe)
  expect(await readFile(exe)).toEqual(Buffer.from(binary))
})

it('finishes rollback when cancelled between moving the old directory and publishing the new one', async () => {
  await mkdir(target, { recursive: true })
  await writeFile(exe, 'corrupt')
  const controller = new AbortController()
  const reason = new DOMException('Cancelled', 'AbortError')
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  vi.mocked(rename).mockImplementationOnce(async (source, destination) => {
    await fs.rename(source, destination)
    controller.abort(reason)
  })
  await expect(install(controller.signal)).rejects.toBe(reason)
  expect(await readFile(exe, 'utf8')).toBe('corrupt')
  expect(await readdir(root)).toEqual(['maiyulao-13.4.0'])
  await expect(install()).resolves.toBe(exe)
  expect(await readFile(exe)).toEqual(Buffer.from(binary))
})

it('rejects a bad archive before extraction and a bad executable before publishing', async () => {
  download.mockResolvedValueOnce(new Response('not a ZIP'))
    .mockResolvedValueOnce(release({ [executable]: strToU8('wrong CLI') }))
    .mockResolvedValueOnce(release({ 'readme.txt': strToU8('missing CLI') }))
  await expect(install()).rejects.toMatchObject({ name: 'MaiyulaoRuntimeError', code: 'MAIYULAO_ARCHIVE' })
  expect(await readdir(root)).toEqual([])
  await expect(install()).rejects.toMatchObject({ name: 'MaiyulaoRuntimeError', code: 'MAIYULAO_EXECUTABLE' })
  expect(await readdir(root)).toEqual([])
  await expect(install()).rejects.toThrow('程序校验失败')
  expect(await readdir(root)).toEqual([])
  await expect(install()).resolves.toBe(exe)
})

it('releases the installation lock and stage after offline and HTTP failures', async () => {
  const offline = new TypeError('offline')
  download.mockRejectedValueOnce(offline)
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
  await expect(install()).rejects.toMatchObject({ code: 'MAIYULAO_DOWNLOAD', cause: offline })
  expect(await readdir(root)).toEqual([])
  await expect(install()).rejects.toThrow('HTTP 503')
  expect(await readdir(root)).toEqual([])
  await expect(install()).resolves.toBe(exe)
})

it('shares one download across concurrent first calls', async () => {
  const results = await Promise.all([install(), install(), install()])
  expect(results).toEqual([exe, exe, exe])
  expect(download).toHaveBeenCalledTimes(1)
  expect(await readFile(exe)).toEqual(Buffer.from(binary))
  expect(await readdir(root)).toEqual(['maiyulao-13.4.0'])
})

it('keeps a verified installation published by another process during the download', async () => {
  download.mockImplementationOnce(async () => {
    await mkdir(target)
    await writeFile(exe, binary)
    await writeFile(join(target, 'runtime.dat'), 'other installer')
    return release()
  })
  await expect(install()).resolves.toBe(exe)
  expect(await readFile(join(target, 'runtime.dat'), 'utf8')).toBe('other installer')
  expect(await readdir(root)).toEqual(['maiyulao-13.4.0'])
})

it('rejects an already cancelled caller even on a cache hit', async () => {
  await mkdir(target, { recursive: true })
  await writeFile(exe, binary)
  const signal = AbortSignal.abort()
  await expect(install(signal)).rejects.toBe(signal.reason)
  expect(download).not.toHaveBeenCalled()
})

it('lets a waiting caller cancel independently of the download', async () => {
  const started = Promise.withResolvers<undefined>()
  const pending = Promise.withResolvers<Response>()
  download.mockImplementationOnce(() => {
    started.resolve(undefined)
    return pending.promise
  })
  const first = install()
  await started.promise
  const waiter = new AbortController()
  const second = install(waiter.signal)
  waiter.abort()
  try {
    await expect(second).rejects.toBe(waiter.signal.reason)
  } finally {
    pending.resolve(release())
    await expect(first).resolves.toBe(exe)
  }
  expect(download).toHaveBeenCalledTimes(1)
})

it('allows an immediate retry after cancelling the first download', async () => {
  const started = Promise.withResolvers<undefined>()
  download.mockImplementationOnce((_url, options) => new Promise((_resolve, reject) => {
    const signal = options?.signal
    if (!signal) throw new Error('Missing download signal')
    signal.addEventListener('abort', () => { reject(new DOMException('Cancelled', 'AbortError')) }, { once: true })
    started.resolve(undefined)
  }))
  const controller = new AbortController()
  const first = install(controller.signal)
  await started.promise
  controller.abort()
  const retry = install()
  await expect(first).rejects.toBe(controller.signal.reason)
  await expect(retry).resolves.toBe(exe)
  expect(download).toHaveBeenCalledTimes(2)
  expect(await readdir(root)).toEqual(['maiyulao-13.4.0'])
})

it('discards a response delivered after cancellation and accepts the next attempt', async () => {
  const controller = new AbortController()
  const reason = new DOMException('Audit deadline', 'TimeoutError')
  const response = release()
  const bytes = await response.arrayBuffer()
  vi.spyOn(response, 'arrayBuffer').mockImplementation(async () => {
    controller.abort(reason)
    return bytes
  })
  download.mockResolvedValueOnce(response)
  await expect(install(controller.signal)).rejects.toBe(reason)
  expect(await readdir(root)).toEqual([])
  await expect(install()).resolves.toBe(exe)
})
