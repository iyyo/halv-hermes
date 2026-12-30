import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { precisionReview, projectionId } from '../src/cad-precision-contract.ts'
import { sheetPreview } from '../src/cad-precision-preview-contract.ts'
import { PrecisionStore } from '../src/cad-precision-store.ts'
import { PrecisionViewports } from '../src/cad-precision-viewports.ts'
import { configureCadRuntimeEnvironment } from '../src/cad-runtime-environment.ts'
import { runKernel } from '../src/maiyulao-kernel.ts'
import { maiyulaoVersion } from '../src/maiyulao-runtime.ts'
import { isExcelWorkbook } from '../src/cad-workbook.ts'

vi.mock('../src/maiyulao-kernel.ts', () => ({ runKernel: vi.fn() }))

const kernel = vi.mocked(runKernel)
const skills = fileURLToPath(new URL('../../../skills/', import.meta.url))
const scripts = join(skills, 'omnicad-drafting', 'scripts')
const rx = fileURLToPath(new URL('../../../../.codex/valve-references-20261227/UC_001_07_04.dwg', import.meta.url))
const environment = { ...process.env }
configureCadRuntimeEnvironment(environment)
const runtime = join('HALV-CAD', 'cad-runtimes', 'maiyulao-' + maiyulaoVersion)
const exe = 'maiyulao-cad.exe'
const native = process.platform === 'win32' && process.arch === 'x64' &&
  existsSync(join(process.env.LOCALAPPDATA ?? '', runtime, exe))
const sessionId = 'external'
let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'halv-viewport-test-'))
})

afterEach(async () => {
  kernel.mockReset()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

async function prepare(path: string, input: object, active: string) {
  const store = new PrecisionStore(root, () => 'owner', vi.fn(), join(scripts, 'deliver_drawing.py'),
    async format => join(root, 'sheet.' + format), active)
  // RX has no machine-readable drawing number/revision. Only its title is a fixture.
  const titleEvidence = { dwg: [{ field: 'number', value: 'RX-001', handle: 'A1' },
    { field: 'revision', value: 'B', handle: 'A2' }], pdf: [] }
  let review = precisionReview.parse(await store.capture(sessionId, 'owner', { ...input, titleEvidence }, path))
  const match = review.viewMatches?.[0]
  assert.isDefined(match)
  const { jobId } = review
  for (const projection of match.projections) {
    review = precisionReview.parse(await store.handle({ action: 'precision-view-save', sessionId, jobId,
      revision: review.revision, id: projectionId(match, projection), status: 'same' }))
  }
  const id = [...match.insertPath, match.circleHandle].join('/')
  const item = { id, name: '检验直径', lower: -0.12, upper: 0.03, basis: '原图及核对记录' }
  const { revision } = precisionReview.parse(await store.handle({ action: 'precision-item-save', sessionId, jobId,
    revision: review.revision, id, item }))
  const request = { sessionId, jobId, revision }
  return {
    store, preview: { ...request, action: 'precision-sheet-preview' },
    select: { ...request, action: 'precision-viewport-save', id, viewport: '74' },
    save: { ...request, action: 'precision-sheet-export' },
  }
}

const local = native && [rx, environment.HALV_CAD_PYTHON, environment.HALV_CAD_DWGREAD].every(path => path && existsSync(path))
let rxReport: object | undefined

async function prepareRx() {
  const python = environment.HALV_CAD_PYTHON
  assert.isDefined(python)
  vi.stubEnv('HALV_CAD_PYTHON', python)
  vi.stubEnv('HALV_CAD_DWGREAD', environment.HALV_CAD_DWGREAD)
  vi.stubEnv('PYTHONDONTWRITEBYTECODE', '1')
  if (!rxReport) {
    const { stdout } = await promisify(execFile)(python, [join(scripts, 'cad_dwg_precision.py'), rx], { windowsHide: true })
    rxReport = JSON.parse(stdout) as object
  }
  const actual = await vi.importActual<typeof import('../src/maiyulao-kernel.ts')>('../src/maiyulao-kernel.ts')
  return { ...await prepare(rx, rxReport, skills), actual }
}

it.runIf(local)('shares the real RX kernel reading across Main preview, SVG and Excel', async () => {
  const { store, preview, save, actual } = await prepareRx()
  kernel.mockImplementation(actual.runKernel)
  const picture = sheetPreview.parse(await store.handle(preview))
  expect(picture.viewportWarning).toBeUndefined()
  expect(picture.svg).toContain('data-viewport="74"')
  expect(picture.targets[0]?.issue).toBeUndefined()
  for (const format of ['svg', 'xlsx']) {
    expect(await store.handle({ ...save, format })).toEqual({ saved: true })
  }
  const svg = await readFile(join(root, 'sheet.svg'), 'utf8')
  const xlsx = await readFile(join(root, 'sheet.xlsx'))
  expect(svg).toContain('data-viewport="74"')
  expect(isExcelWorkbook(xlsx)).toBe(true)
  expect(kernel).toHaveBeenCalledOnce()
  const reply: unknown = await kernel.mock.results[0]?.value
  const { result: rows } = z.object({ result: z.array(z.object({ handle: z.string() })) }).parse(reply)
  expect(rows.map(row => row.handle).sort()).toEqual(['71', '74', '77', '79'])
}, 60_000)

it.runIf(local)('blocks selection and both exports when the kernel omits RX viewport 74', async () => {
  const conflict = await prepareRx()
  kernel.mockImplementationOnce(async (...args) => {
    const reply = await conflict.actual.runKernel(...args)
    const rows = reply.result as { handle: string }[]
    const incomplete = { ok: true, result: rows.filter(row => row.handle !== '74') }
    kernel.mockResolvedValue(incomplete)
    return incomplete
  })
  const blocked = sheetPreview.parse(await conflict.store.handle(conflict.preview))
  expect(blocked.viewportWarning).toContain('卖鱼佬视口待核')
  expect(blocked.viewportWarning).toContain('数量不符')
  expect(blocked.targets[0]?.issue).toBe('frame')
  await expect(conflict.store.handle(conflict.select)).rejects.toThrow('数量不符')
  for (const format of ['svg', 'xlsx']) {
    const target = join(root, 'sheet.' + format)
    await writeFile(target, 'existing')
    await expect(conflict.store.handle({ ...conflict.save, format })).rejects.toThrow('视口待核')
    expect(await readFile(target, 'utf8')).toBe('existing')
  }
  expect(kernel).toHaveBeenCalledTimes(4)
}, 60_000)

it.runIf(local)('shows a degraded RX reading and recovers when the kernel succeeds on retry', async () => {
  const { store, preview, save, actual } = await prepareRx()
  kernel.mockResolvedValue({ ok: true, result: null })
  const warning = sheetPreview.parse(await store.handle(preview))
  expect(warning.viewportWarning).toContain('解析降级')
  expect(warning.targets[0]?.issue).toBe('frame')
  expect(warning.viewportChoices).toBeUndefined()
  await expect(store.handle(save)).rejects.toThrow('视口待核')
  kernel.mockImplementationOnce(actual.runKernel)
  const recovered = sheetPreview.parse(await store.handle(preview))
  expect(recovered.viewportWarning).toBeUndefined()
  expect(recovered.svg).toContain('data-viewport="74"')
  expect(kernel).toHaveBeenCalledTimes(3)
}, 60_000)

describe('optional local viewport reader', () => {
  const digest = createHash('sha256').update('original').digest('hex')
  const evidence = { ok: true, result: [{ handle: '74' }] }
  let path: string
  let reader: PrecisionViewports

  beforeEach(async () => {
    vi.stubGlobal('process', { ...process, platform: 'win32', arch: 'x64', env: { ...process.env, LOCALAPPDATA: root } })
    await mkdir(join(root, runtime), { recursive: true })
    await writeFile(join(root, runtime, exe), 'stub')
    path = join(root, "外图 ' + cad.open().DxF")
    await writeFile(path, 'original')
    reader = new PrecisionViewports(skills)
  })

  it('isolates a verified DXF, shares the in-flight result and only forwards viewport rows', async () => {
    let files: string[] = []
    let content = ''
    kernel.mockImplementationOnce(async (folder) => {
      files = await readdir(folder)
      content = await readFile(join(folder, 'source.dxf'), 'utf8')
      return { ...evidence, logs: ['private'], stats: { other: true } }
    })
    const read = () => reader.read(path, digest, 'job')
    expect(await Promise.all([read(), read()])).toEqual([evidence, evidence])
    expect(await read()).toEqual(evidence)
    expect(kernel).toHaveBeenCalledOnce()
    expect(files).toEqual(['source.dxf'])
    expect(content).toBe('original')
    const call = kernel.mock.calls[0]
    assert.isDefined(call)
    expect(existsSync(call[0])).toBe(false)
    expect(call[2]).toEqual(['source.dxf'])
    const request = call[1]
    assert(request.operation === 'cad_eval')
    expect(request.code).toContain('cad.open(inputs[0])')
    expect(request.code).toContain('info.degraded')
    expect(request.code).toContain('doc.viewports({layout:"all"})')
    expect(request.code).not.toContain('外图')
    await expect(reader.read(path, 'f'.repeat(64), 'job')).rejects.toThrow('换版')
    expect(kernel).toHaveBeenCalledOnce()
  })

  it('checks the skill and installation before using cached evidence and retries an unavailable CLI', async () => {
    expect(await new PrecisionViewports().read(path, digest, 'job')).toBeUndefined()
    reader = new PrecisionViewports(root)
    const read = () => reader.read(path, digest, 'job')
    expect(await read()).toBeUndefined()
    const folder = join(root, 'maiyulao-cad')
    await mkdir(folder)
    const manifest = join(folder, 'skill.json')
    const enabled = await readFile(join(skills, 'maiyulao-cad', 'skill.json'))
    await writeFile(manifest, enabled)
    kernel.mockRejectedValueOnce(Object.assign(new Error('offline'), { code: 'MAIYULAO_DOWNLOAD' }))
    kernel.mockResolvedValue(evidence)
    expect(await read()).toBeUndefined()
    expect(await read()).toEqual(evidence)
    await rm(manifest)
    expect(await read()).toBeUndefined()
    await writeFile(manifest, enabled)
    expect(await read()).toEqual(evidence)
    await rm(join(root, runtime, exe))
    expect(await read()).toBeUndefined()
    expect(kernel).toHaveBeenCalledTimes(3)
  })

  it.each([{ degraded: true }, { truncated: true }, { result: null }, { result: {} }, { ok: false }])(
    'keeps incomplete results pending %#', async (bad) => {
      kernel.mockResolvedValueOnce({ ...evidence, ...bad })
      expect(await reader.read(path, digest, 'job')).toEqual({ ok: false, degraded: true })
      kernel.mockResolvedValueOnce(evidence)
      expect(await reader.read(path, digest, 'job')).toEqual(evidence)
    })

  it('rejects injected evidence, cancelled exports and a replaced drawing before launching the kernel', async () => {
    const raw = { sourceSha256: digest, units: 4, dimensions: [], inserts: [], viewMatches: [{
      insertPath: ['10'], circleHandle: 'AB', viewName: '端视', diameter: 8,
      projections: [{ insertPath: ['20'], viewName: '侧视', axis: 'x', edgeHandles: ['C1', 'C2'] }],
    }] }
    const { store, preview, select, save } = await prepare(path, raw, skills)
    for (const request of [preview, select, save]) {
      await expect(store.handle({ ...request, maiyulaoViewports: evidence })).rejects.toThrow()
    }
    const cancel = new PrecisionStore(root, () => 'owner', vi.fn(), 'drawing.py', async () => undefined, skills)
    expect(await cancel.handle(save)).toEqual({ saved: false })
    await writeFile(path, 'changed')
    for (const request of [preview, select, save]) await expect(store.handle(request)).rejects.toThrow('换版')
    expect(kernel).not.toHaveBeenCalled()
  })
})
