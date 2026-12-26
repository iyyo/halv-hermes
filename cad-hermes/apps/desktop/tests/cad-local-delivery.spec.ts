import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { deliverLocalDrawing } from '../src/cad-local-delivery.ts'

const run = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({
  execFile: Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: run }),
}))

let root: string
const fixture = 'AC1015'.padEnd(1200)
const pdf = '%PDF-1.7'.padEnd(1200)
const request = () => ({ root, script: 'deliver_drawing.py', input: '{}', name: '安装板', progress: vi.fn() })

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'halv-delivery-test-'))
  vi.stubEnv('HALV_CAD_PYTHON', join(root, 'python'))
  vi.stubEnv('HALV_CAD_DXF2DWG', join(root, 'dxf2dwg'))
  vi.stubEnv('HALV_CAD_DWGREAD', join(root, 'dwgread'))
  run.mockImplementation(async (_program, [, folder, stage]) => {
    if (stage === 'convert') await writeFile(join(folder, '安装板.dwg'), fixture)
    if (stage === 'render') await writeFile(join(folder, '安装板.pdf'), pdf)
  })
})
afterEach(async () => {
  vi.unstubAllEnvs()
  run.mockReset()
  await rm(root, { recursive: true, force: true })
})

it('publishes the verified DWG and PDF without archiving or running an editor', async () => {
  const { dwgPath, pdfPath } = await deliverLocalDrawing(request())
  expect(await readFile(dwgPath, 'utf8')).toBe(fixture)
  expect(await readFile(pdfPath!, 'utf8')).toBe(pdf)
  expect(await readdir(dirname(dwgPath))).toEqual(['安装板.dwg', '安装板.pdf'])
  expect(run.mock.calls.map(([program, args]) => [program, args[2]])).toEqual([
    [join(root, 'python'), 'build'], [join(root, 'python'), 'convert'], [join(root, 'python'), 'render'],
  ])
  expect(run.mock.calls[1]![1].slice(-4)).toEqual(['--converter', join(root, 'dxf2dwg'), '--reader', join(root, 'dwgread')])
})

it('rejects a DXF mislabeled as DWG before publishing', async () => {
  run.mockImplementation(async (_program, [, folder, stage]) => {
    if (stage === 'convert') await writeFile(join(folder, '安装板.dwg'), '0\nSECTION\n'.padEnd(1200))
  })
  await expect(deliverLocalDrawing(request())).rejects.toThrow('CAD 导出文件格式无效')
  expect(await readdir(root)).toEqual([])
})

it('preserves both files when archiving fails and renders only once', async () => {
  const archive = { save: vi.fn().mockRejectedValue(new Error('offline')), failed: vi.fn() }
  const { dwgPath, pdfPath } = await deliverLocalDrawing({ ...request(), archive })
  await vi.waitFor(() => expect(archive.failed).toHaveBeenCalledOnce())
  expect(run).toHaveBeenCalledTimes(3)
  expect(await readFile(dwgPath, 'utf8')).toBe(fixture)
  expect(await readFile(pdfPath!, 'utf8')).toBe(pdf)
})

it('keeps the DWG and omits an invalid PDF when rendering fails', async () => {
  run.mockImplementation(async (_program, [, folder, stage]) => {
    if (stage === 'convert') await writeFile(join(folder, '安装板.dwg'), fixture)
    if (stage === 'render') await writeFile(join(folder, '安装板.pdf'), fixture)
  })
  const archive = { save: vi.fn(), failed: vi.fn() }
  const { dwgPath, pdfPath } = await deliverLocalDrawing({ ...request(), archive })
  expect(pdfPath).toBeUndefined()
  expect(archive.save).not.toHaveBeenCalled()
  expect(await readFile(dwgPath, 'utf8')).toBe(fixture)
  expect(await readdir(dirname(dwgPath))).toEqual(['安装板.dwg'])
})

it('reports a missing converter without opening AutoCAD or publishing a partial file', async () => {
  vi.stubEnv('HALV_CAD_DXF2DWG', '')
  await expect(deliverLocalDrawing(request())).rejects.toMatchObject({
    message: expect.stringContaining('HALV_CAD_DXF2DWG'), mayHaveWritten: false,
  })
  expect(run).not.toHaveBeenCalled()
  expect(await readdir(root)).toEqual([])
})
