import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runMaiyulao } from '../src/maiyulao-cad.ts'
import { command, requestSchema } from '../src/maiyulao-commands.ts'
import { runKernel } from '../src/maiyulao-kernel.ts'

vi.mock('../src/maiyulao-kernel.ts', () => ({ runKernel: vi.fn() }))

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'halv-cad-test-'))
})
afterEach(async () => {
  vi.clearAllMocks()
  await rm(root, { recursive: true, force: true })
})

it('keeps both same-name revisions, protects originals and publishes only new CAD output', async () => {
  const file = join(root, 'output.dwg')
  await writeFile(file, 'original')
  vi.mocked(runKernel).mockImplementationOnce(async (cwd, _request, inputs) => {
    expect(new Set(inputs).size).toBe(2)
    await writeFile(join(cwd, inputs[0] ?? ''), 'changed')
    await writeFile(join(cwd, 'output.dwg'), 'new')
    await writeFile(join(cwd, 'ignored.cmd'), 'ignored')
    return { ok: true }
  })
  const result = await runMaiyulao('{"operation":"diff"}', root, async () => [file])
  expect(await readFile(file, 'utf8')).toBe('original')
  const folder = (await readdir(root)).find(name => name.startsWith('HALV-CAD-'))
  expect(folder).toBeDefined()
  const output = join(root, folder ?? '')
  expect(await readdir(output)).toEqual(['output.dwg'])
  expect(JSON.parse(result)).toMatchObject({ files: [join(output, 'output.dwg')] })
})

it('cancels before the kernel when the second selection is dismissed', async () => {
  const pick = vi.fn().mockResolvedValueOnce(['a.dwg']).mockResolvedValueOnce([])
  expect(await runMaiyulao('{"operation":"diff"}', root, pick)).toContain('取消')
  expect(runKernel).not.toHaveBeenCalled()
})

it('discards generated files on cancellation', async () => {
  const controller = new AbortController()
  vi.mocked(runKernel).mockImplementationOnce(async (cwd) => {
    await writeFile(join(cwd, 'drawing.dwg'), 'partial')
    controller.abort()
    return { ok: true }
  })
  const request = JSON.stringify({ operation: 'cad_eval', files: 'none', code: 'return 1;' })
  await expect(runMaiyulao(request, root, undefined, undefined, controller.signal)).rejects.toThrow()
  expect(await readdir(root)).toEqual([])
})

it.each(['out', 'allow-external-xrefs', 'lisp', 'accore-plugin', 'workspace', 'file'])('rejects path option %s', (key) => {
  const optionsJson = JSON.stringify({ [key]: '../outside' })
  const request = requestSchema.parse({ operation: 'render', optionsJson })
  expect(() => command(request, ['drawing.dwg'])).toThrow()
})

it('uses native flags for redlines, quantities and tile export', () => {
  const args = (operation: string, optionsJson: string) =>
    command(requestSchema.parse({ operation, optionsJson }), ['a.dwg', 'b.dwg'])
  expect(args('diff', '{"pdf":true}')).toEqual(['diff', '--json', 'a.dwg', 'b.dwg', '--pdf', 'redline.pdf'])
  expect(args('measure', '{"csv-dir":true}')).toContain('--csv-dir')
  expect(args('render', '{"format":"geojson"}')).toContain('--tiles')
})
