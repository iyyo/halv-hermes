/** Local OCR transport, orientation and original-page word coordinates. */
import type { ChildProcess, ExecFileOptionsWithBufferEncoding } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { recognizeSourceWords } from '../src/cad-source-ocr.ts'
import { readSourceScan } from '../src/cad-source-scan.ts'

type Run = (
  file: string, args: string[], options: ExecFileOptionsWithBufferEncoding,
  done: (error: Error | null, stdout: Buffer) => void,
) => Pick<ChildProcess, 'stdin' | 'kill'>
const execFile = vi.hoisted(() => vi.fn<Run>())
vi.mock('node:child_process', async (importOriginal) => {
  const native = await importOriginal<typeof import('node:child_process')>()
  return { ...native, execFile: execFile.mockImplementation(native.execFile) }
})

afterEach(() => {
  vi.unstubAllGlobals()
  execFile.mockClear()
})

function header(width = 400, height = 200) {
  const png = Buffer.alloc(33)
  png.write('89504e470d0a1a0a0000000d49484452', 'hex')
  png.writeUInt32BE(width, 16)
  png.writeUInt32BE(height, 20)
  return png
}

const page = { rotated: false, width: 600, height: 400, angle: 0, lines: [] }
const rotated = { ...page, rotated: true, width: 400, height: 800 }
const label = { text: 'PCD', x: 60, y: 100, w: 90, h: 20 }
const value = { text: '160', x: 180, y: 100, w: 60, h: 20 }
const png = header()

function respond(pages: unknown, error: Error | null = null) {
  vi.stubGlobal('process', { ...process, platform: 'win32', env: { SystemRoot: 'C:\\Windows', TOKEN: 'private' } })
  const stdin = new PassThrough()
  const kill = vi.fn(() => true)
  execFile.mockImplementationOnce((_file, _args, _options, done) => {
    stdin.on('finish', () => {
      done(error, Buffer.from(JSON.stringify(pages)))
    })
    return { stdin, kill }
  })
  return { stdin, kill }
}

it('passes the PNG only on stdin and preserves non-dimension text, lines and normalized boxes', async () => {
  const note = { text: '法兰 Ø18', x: 0, y: 200, w: 600, h: 200 }
  const { stdin } = respond([{ ...page, lines: [[label, value], [note]] }, rotated])
  await expect(recognizeSourceWords(png)).resolves.toEqual({
    sideways: false,
    lines: [
      [{ text: 'PCD', left: .1, top: .25, right: .25, bottom: .3 },
        { text: '160', left: .3, top: .25, right: .4, bottom: .3 }],
      [{ text: '法兰 Ø18', left: 0, top: .5, right: 1, bottom: 1 }],
    ],
  })
  expect(stdin.read()).toEqual(png)
  const [file, args, options] = execFile.mock.calls[0]!
  expect(file).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
  expect(args).toEqual(['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', expect.any(String)])
  expect(options).toEqual({
    env: { SystemRoot: 'C:\\Windows', CAD_OCR_MODE: 'sheet' },
    encoding: 'buffer', windowsHide: true, timeout: 15_000, maxBuffer: 1024 * 1024,
  })
})

it('maps the richer counterclockwise pass back to the original PNG without duplicating readings', async () => {
  const word = { text: '8-18', x: 40, y: 200, w: 80, h: 100 }
  respond([{ ...page, lines: [[label]] }, { ...rotated, lines: [[word]] }])
  await expect(recognizeSourceWords(png)).resolves.toEqual({
    sideways: true, lines: [[{ text: '8-18', left: .625, top: .1, right: .75, bottom: .3 }]],
  })
})

it('uses only horizontal table output and normalizes each axis against its doubled size', async () => {
  respond([{ ...page, width: 800, lines: [[{ ...label, x: 200, w: 100 }]] }])
  await expect(recognizeSourceWords(png, 'table')).resolves.toEqual({
    sideways: false, lines: [[{ text: 'PCD', left: .25, top: .25, right: .375, bottom: .3 }]],
  })
  expect(execFile.mock.calls[0]?.[2].env?.CAD_OCR_MODE).toBe('table')
})

it('shares only matching PNG bytes and OCR mode, including while waiting for the previous page', async () => {
  respond([{ ...page, lines: [[label]] }])
  const second = respond([{ ...page, lines: [[value]] }])
  respond([{ ...page, lines: [[{ ...value, text: '32' }]] }])
  const first = recognizeSourceWords(png)
  const copy = recognizeSourceWords(Buffer.from(png))
  const other = Buffer.from(png)
  other[32] = 1
  const queued = recognizeSourceWords(other)
  const duplicate = recognizeSourceWords(Buffer.from(other))
  const crop = recognizeSourceWords(png, 'table')
  other[32] = 2
  expect(execFile).toHaveBeenCalledTimes(1)

  const results = await Promise.all([first, copy, queued, duplicate, crop])
  expect(execFile.mock.calls.map(call => call[2].env?.CAD_OCR_MODE)).toEqual(['sheet', 'sheet', 'table'])
  expect(second.stdin.read()).toEqual(Buffer.concat([png.subarray(0, 32), Buffer.from([1])]))
  expect(results.map(result => result.lines[0]?.[0]?.text)).toEqual(['PCD', 'PCD', '160', '160', '32'])
  expect(results[0].lines[0]?.[0]).not.toBe(results[1].lines[0]?.[0])

  respond([page])
  await expect(recognizeSourceWords(png)).resolves.toEqual({ lines: [], sideways: false })
  expect(execFile).toHaveBeenCalledTimes(4)
})

it('bounds OCR waiting jobs, shares duplicates at capacity and allows a busy crop to be retried', async () => {
  for (let index = 0; index < 7; index++) respond([page])
  const reads = Array.from({ length: 6 }, (_, index) => recognizeSourceWords(header(500 + index)))
  const slot = { left: .3, right: .4, top: .25, bottom: .3 }
  const labels = { data: png.toString('base64'), cells: [{ bounds: slot, slot }] }
  const scan = readSourceScan(png, undefined, labels)
  const active = recognizeSourceWords(header(500))
  const queued = recognizeSourceWords(Buffer.from(png))
  const overflow = recognizeSourceWords(header(900))
  expect(execFile).toHaveBeenCalledOnce()
  await Promise.all([
    expect(scan).rejects.toThrow('OCR 识别队列已满，请稍后重试'),
    expect(overflow).rejects.toThrow('OCR 识别队列已满，请稍后重试'),
    ...reads, active, queued,
  ])
  expect(execFile).toHaveBeenCalledTimes(7)

  respond([page])
  respond([{ ...page, lines: [[value]] }])
  await expect(readSourceScan(png, undefined, labels)).resolves.toMatchObject({ items: [{ text: '160' }] })
  expect(execFile).toHaveBeenCalledTimes(9)
})

it('rejects all callers on timeout, continues the queue and retries the failed page', async () => {
  respond([page], Object.assign(new Error('timeout'), { killed: true }))
  respond([{ ...page, lines: [[value]] }])
  const first = recognizeSourceWords(png)
  const duplicate = recognizeSourceWords(Buffer.from(png))
  const next = recognizeSourceWords(header(800))
  expect(execFile).toHaveBeenCalledOnce()
  await Promise.all([
    expect(first).rejects.toThrow('识别超时'),
    expect(duplicate).rejects.toThrow('识别超时'),
    expect(next).resolves.toMatchObject({ lines: [[{ text: '160' }]] }),
  ])
  expect(execFile).toHaveBeenCalledTimes(2)
  respond([{ ...page, lines: [[label]] }])
  await expect(recognizeSourceWords(png)).resolves.toMatchObject({ lines: [[{ text: 'PCD' }]] })
  expect(execFile).toHaveBeenCalledTimes(3)
})

it('returns an empty upright result for a blank page or uncertain word coordinates', async () => {
  respond([page, rotated])
  await expect(recognizeSourceWords(png)).resolves.toEqual({ lines: [], sideways: false })
  for (const angle of [1.5, -90, null]) {
    respond([{ ...page, angle, lines: [[label]] }, { ...rotated, angle, lines: [[value]] }])
    await expect(recognizeSourceWords(png)).resolves.toEqual({ lines: [], sideways: false })
  }
})

it('rejects invalid and over-budget previews before starting PowerShell', async () => {
  for (const input of [Buffer.alloc(33), png.subarray(0, 24), Buffer.alloc(8 * 1024 * 1024 + 1),
    header(0), header(2049), header(100, 2049)]) {
    await expect(recognizeSourceWords(input)).rejects.toThrow('OCR 预览')
  }
  expect(execFile).not.toHaveBeenCalled()
})

it('rejects unavailable Windows services, timeouts and resource failures even with partial output', async () => {
  vi.stubGlobal('process', { ...process, platform: 'linux' })
  await expect(recognizeSourceWords(png)).rejects.toThrow('Windows')
  for (const [info, message] of [
    [{ code: 2 }, '语言'], [{ code: 3 }, '超限'], [{ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }, '超限'],
    [{ killed: true }, '超时'], [{ code: 'ENOENT' }, '失败'],
  ] as const) {
    respond([page, rotated], Object.assign(new Error('process failed'), info))
    await expect(recognizeSourceWords(png)).rejects.toThrow(message)
  }
})

it('terminates the OCR process and rejects on a failed stdin write', async () => {
  const { stdin, kill } = respond([page, rotated])
  const result = recognizeSourceWords(png)
  stdin.emit('error', new Error('broken pipe'))
  await expect(result).rejects.toThrow('输入失败')
  expect(kill).toHaveBeenCalledOnce()
})

it('rejects invalid output instead of exposing partially valid coordinates', async () => {
  for (const invalid of [{ x: -1 }, { w: 0 }, { y: 390 }, { x: 580 }, { text: '' }]) {
    respond([{ ...page, lines: [[label, { ...value, ...invalid }]] }, rotated])
    await expect(recognizeSourceWords(png)).rejects.toThrow()
  }
})

const reference = new URL('../../../../.codex/1202halv-孔位示例-8MLpcy/pdf-Q944F-40C_DN80-气泡草稿-P2.svg', import.meta.url)

it.runIf(process.platform === 'win32' && existsSync(reference))('reads the original flange labels without the SVG annotations', async () => {
  const image = /<image\b[^>]*href="data:image\/png;base64,([^"]+)"/u.exec(await readFile(reference, 'utf8'))?.[1]
  if (!image) throw new Error('Missing source PNG')
  const { lines, sideways } = await recognizeSourceWords(Buffer.from(image, 'base64'))
  expect(sideways).toBe(false)
  const labels = lines.map(line => line.map(item => item.text).join(' '))
  expect(labels).toContain('D 200')
  expect(labels).toContain('D2 132')
  expect(labels).toContainEqual(expect.stringContaining('PCD 160'))
  expect(labels).toContain('8 x Ø18')
  const hole = lines.flat().find(item => item.text === 'Ø18')
  expect(hole?.left).toBeCloseTo(.344, 2)
  expect(hole?.top).toBeCloseTo(.779, 2)
}, 20_000)
