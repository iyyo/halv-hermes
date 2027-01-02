import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'

type RunCommand = (file: string, args: string[], options: { env: NodeJS.ProcessEnv }) => Promise<{ stdout: string }>
const commands = vi.hoisted(() => ({ run: vi.fn<RunCommand>(), spawn: vi.fn() }))
vi.mock('node:child_process', () => ({
  execFile: Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: commands.run }),
  spawn: commands.spawn,
}))
vi.mock('../src/cad-request-log.ts', () => ({ logCadRequest: vi.fn() }))

import { openDownloadedCad } from '../src/cad-open-file.ts'

afterEach(() => { vi.resetAllMocks(); vi.unstubAllEnvs() })

it.skipIf(process.platform !== 'win32')('opens in the running 2019 instance without spawning another editor', async () => {
  vi.stubEnv('SystemRoot', 'C:\\Windows')
  commands.run.mockResolvedValue({ stdout: 'attached\r\n' })
  await openDownloadedCad('C:\\图纸\\valve.dwg')
  expect(commands.spawn).not.toHaveBeenCalled()
  const [, args, options] = commands.run.mock.calls[0]!
  const script = Buffer.from(args.at(-1)!, 'base64').toString('utf16le')
  expect(script).toContain("GetActiveObject('AutoCAD.Application.23')")
  expect(script).toContain("GetActiveObject('AutoCAD.Application.26')")
  expect(script).toContain("@('23.0', '26.0')")
  expect(script).toContain('$cad.Documents.Open($path)')
  expect(script).not.toContain('New-Object -ComObject')
  expect(options.env.HALV_CAD_OPEN_FILE).toBe('C:\\图纸\\valve.dwg')
})

it.skipIf(process.platform !== 'win32')('launches the registered editor only when no running instance is available', async () => {
  vi.stubEnv('SystemRoot', 'C:\\Windows')
  commands.run.mockResolvedValue({ stdout: 'D:\\AutoCAD 2019\\acad.exe\r\n' })
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() })
  commands.spawn.mockImplementation(() => { queueMicrotask(() => child.emit('spawn')); return child })
  await openDownloadedCad('C:\\图纸\\valve.dwg')
  expect(commands.spawn).toHaveBeenCalledWith('D:\\AutoCAD 2019\\acad.exe', ['C:\\图纸\\valve.dwg'],
    expect.objectContaining({ cwd: 'D:\\AutoCAD 2019' }))
  expect(child.unref).toHaveBeenCalledOnce()
})

it.skipIf(process.platform !== 'win32')('reports attachment errors without creating a second instance', async () => {
  vi.stubEnv('SystemRoot', 'C:\\Windows')
  commands.run.mockRejectedValue(new Error('AutoCAD busy'))
  await expect(openDownloadedCad('C:\\图纸\\valve.dwg')).rejects.toThrow('AutoCAD busy')
  expect(commands.spawn).not.toHaveBeenCalled()
})
