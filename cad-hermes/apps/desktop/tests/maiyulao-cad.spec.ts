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

it('publishes nonempty cad_eval workbooks and skips empty ones', async () => {
  vi.mocked(runKernel).mockImplementationOnce(async (cwd) => {
    await writeFile(join(cwd, 'inspection.xlsx'), 'workbook')
    await writeFile(join(cwd, 'empty.xlsx'), '')
    return { ok: true }
  })
  const request = JSON.stringify({ operation: 'cad_eval', files: 'none', code: 'return 1;' })
  const result = await runMaiyulao(request, root)
  const [folder] = await readdir(root)
  expect(folder).toMatch(/^HALV-CAD-/u)
  const output = join(root, folder ?? '')
  expect(await readdir(output)).toEqual(['inspection.xlsx'])
  const workbook = join(output, 'inspection.xlsx')
  expect(await readFile(workbook, 'utf8')).toBe('workbook')
  expect(JSON.parse(result)).toMatchObject({ files: [workbook] })
})

it('publishes output.xlsx when measure generates the requested workbook', async () => {
  const drawing = join(root, 'drawing.dwg')
  await writeFile(drawing, 'original')
  vi.mocked(runKernel).mockImplementationOnce(async (cwd) => {
    await writeFile(join(cwd, 'output.xlsx'), 'quantities')
    return { ok: true }
  })
  const request = JSON.stringify({ operation: 'measure', optionsJson: '{"xlsx":true}' })
  const result = await runMaiyulao(request, root, async () => [drawing])
  const folder = (await readdir(root)).find(name => name.startsWith('HALV-CAD-'))
  expect(folder).toBeDefined()
  const workbook = join(root, folder ?? '', 'output.xlsx')
  expect(await readFile(workbook, 'utf8')).toBe('quantities')
  expect(JSON.parse(result)).toMatchObject({ files: [workbook] })
})

it('rejects measure without the requested output.xlsx before publishing any files', async () => {
  const drawing = join(root, 'drawing.dwg')
  await writeFile(drawing, 'original')
  vi.mocked(runKernel).mockImplementationOnce(async (cwd) => {
    await writeFile(join(cwd, 'quantities.csv'), 'quantity')
    await writeFile(join(cwd, 'other.xlsx'), 'other workbook')
    return { ok: true }
  })
  const request = JSON.stringify({ operation: 'measure', optionsJson: '{"xlsx":true}' })
  await expect(runMaiyulao(request, root, async () => [drawing])).rejects.toThrow()
  expect(runKernel).toHaveBeenCalledOnce()
  expect(await readdir(root)).toEqual(['drawing.dwg'])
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

it.each([
  ['measure', '{"spec":true}'],
  ['audit', '{"xlsx":true}'],
  ['measure', '{"xlsx":"custom.xlsx"}'],
  ['measure', '{"xlsx":"../outside.xlsx"}'],
])('rejects %s options %s', (operation, optionsJson) => {
  expect(() => command(requestSchema.parse({ operation, optionsJson }), ['drawing.dwg'])).toThrow()
})

it('uses native flags for audits, redlines, quantities and tile export', () => {
  const args = (operation: string, optionsJson: string) =>
    command(requestSchema.parse({ operation, optionsJson }), ['a.dwg', 'b.dwg'])
  expect(args('stats', '{}')).toEqual(['measure', '--json', 'a.dwg'])
  expect(args('audit', '{"spec":true}')).toEqual(['audit', '--json', 'a.dwg', '--spec'])
  expect(args('measure', '{"xlsx":true}')).toEqual(['measure', '--json', 'a.dwg', '--xlsx', 'output.xlsx'])
  expect(args('diff', '{"pdf":true}')).toEqual(['diff', '--json', 'a.dwg', 'b.dwg', '--pdf', 'redline.pdf'])
  expect(args('measure', '{"csv-dir":true}')).toContain('--csv-dir')
  expect(args('render', '{"format":"geojson"}')).toContain('--tiles')
})

it('imports just the requested PDF page and requires the selected drawing format', async () => {
  const file = join(root, 'output.pdf')
  await writeFile(file, 'original')
  const pick = vi.fn(async () => [file])
  const input = JSON.stringify({ operation: 'import-pdf', optionsJson: '{"page":2,"format":"dwg"}' })
  vi.mocked(runKernel).mockImplementationOnce(async (cwd, request, inputs) => {
    expect(command(request, inputs)).toEqual([
      'import-pdf', '--json', 'input-output.pdf', '--out', 'output.dwg', '--page', '2', '--mode', 'recover', '--scale', 'auto',
    ])
    await writeFile(join(cwd, 'output.dxf'), 'wrong format')
    return { ok: true }
  })
  await expect(runMaiyulao(input, root, pick)).rejects.toThrow('可编辑图纸')
  expect(pick).toHaveBeenCalledWith(expect.any(String), false, ['pdf'])
  expect(await readdir(root)).toEqual(['output.pdf'])
})

it.each(['{"page":0}', '{"page":1.5}', '{"format":"../other"}', '{"out":"other.dwg"}'])(
  'rejects unsafe PDF import options %s before opening the picker', async (optionsJson) => {
    const pick = vi.fn()
    await expect(runMaiyulao(JSON.stringify({ operation: 'import-pdf', optionsJson }), root, pick)).rejects.toThrow()
    expect(pick).not.toHaveBeenCalled()
  })
