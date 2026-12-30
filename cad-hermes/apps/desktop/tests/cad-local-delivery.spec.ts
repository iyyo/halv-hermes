import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildArchiveInspection } from '../src/cad-archive-inspection.ts'
import { deliverLocalDrawing, type LocalDrawingFiles } from '../src/cad-local-delivery.ts'
import { createLocalCadChannel, parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { CadLocalResultStore, localResultView } from '../src/cad-local-result-store.ts'
import { reviseFlange, reviseStem } from '../src/cad-flange-revision.ts'

type ScriptArguments = [script: string, directory: string, stage: string, flag: string, name: string, ...options: string[]]
const run = vi.hoisted(() => vi.fn<(program: string, args: ScriptArguments) => Promise<void>>())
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

it.each([
  ['中心孔', 'stem-detail-1-centerHole-depth-dimension', 7],
  ['倒角', 'stem-detail-1-chamfer-size-dimension', 2],
] as const)('阀杆%s缺少原生回读时拒绝交付', async (name, id, expected) => {
  const featureSheet = JSON.stringify({
    stem: { recipe: { segments: [] } },
    drawing: { entities: [{ id, type: 'linear_dimension', expected }] },
  })
  await expect(deliverLocalDrawing({ ...request(), featureSheet })).rejects.toThrow(name + '原生尺寸回读报告')
  expect(await readdir(root)).toEqual([])
})

it('缺少锥销孔另一端直径回读报告时拒绝发布图纸', async () => {
  const featureSheet = JSON.stringify({
    flange: { recipe: { taperPin: { face: 'front', datum: 'small', ratio: 50, specification: '按图' } } },
    drawing: { entities: [{ id: 'taper-other-dimension', type: 'linear_dimension', expected: 3.32 }] },
  })
  await expect(deliverLocalDrawing({ ...request(), featureSheet })).rejects.toThrow('锥销孔两端直径回读报告')
  expect(await readdir(root)).toEqual([])
})

it('缺少盲孔原生尺寸回读报告时拒绝发布图纸', async () => {
  const featureSheet = JSON.stringify({
    flange: { recipe: { blindHole: { face: 'front', depth: 8, tipDepth: 0 } } },
    drawing: { entities: [{ id: 'blind-depth-dimension', type: 'linear_dimension', expected: 8 }] },
  })
  await expect(deliverLocalDrawing({ ...request(), featureSheet })).rejects.toThrow('盲孔深度回读报告')
  expect(await readdir(root)).toEqual([])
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

it('resolves the parent within its session and reuses one verified revision on duplicate submission and restart', async () => {
  const sessionId = 'flange-session'
  const jobId = '6de31263-2a85-4d41-affc-2618259e944d'
  const requestId = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
  const recipe = { units: 'mm', outerDiameter: 200, boreDiameter: 100, pitchDiameter: 150,
    holeDiameter: 18, holeCount: 4, startAngleDegrees: 0, direction: 'counterclockwise' }
  run.mockImplementation(async (_program, [, folder, stage, , name]) => {
    if (stage === 'convert') await writeFile(join(folder, name + '.dwg'), fixture)
    if (stage === 'render') await writeFile(join(folder, name + '.pdf'), pdf)
  })
  const channel = () => {
    const store = new CadLocalResultStore(join(root, 'results'), root)
    return createLocalCadChannel(root, 'deliver_drawing.py', vi.fn(),
      (session, id, files, summary) => store.save(session, { ...files, jobId: id, summary }),
      undefined, undefined, undefined, undefined, undefined, undefined, (session, id) => store.read(session, id))
  }
  const original = channel()
  await original.draw(JSON.stringify({ flange: recipe }), sessionId, jobId)
  const skills = [{ skillId: 'omnicad-drafting', name: '制图', description: '', enabled: true }]
  const edit = { action: 'flange-revise', sessionId, requestId, jobId, holeCount: 8 }
  await expect(reviseFlange(edit, original, [])).rejects.toThrow('启用')
  await expect(reviseFlange({ ...edit, sessionId: 'other' }, original, skills)).rejects.toThrow('原法兰版本')
  await Promise.all([reviseFlange(edit, original, skills), reviseFlange(edit, original, skills)])
  await reviseFlange(edit, channel(), skills)
  await expect(reviseFlange({ ...edit, holeCount: 6 }, channel(), skills)).rejects.toThrow('其他图纸')
  expect(run).toHaveBeenCalledTimes(6)
  const store = new CadLocalResultStore(join(root, 'results'), root)
  const result = await store.read(sessionId, requestId)
  expect(result?.flange).toMatchObject({ drawingId: jobId, parentId: jobId, recipe: { ...recipe, holeCount: 8 } })
  const sheet: unknown = JSON.parse(await readFile(join(dirname(result!.dwgPath), '图纸特性.json'), 'utf8'))
  expect(sheet).toHaveProperty('drawing.requirements.length', 4)
  expect((await store.read(sessionId, jobId))?.flange?.recipe.holeCount).toBe(4)
})

it('keeps review focus in completion, history and restored results outside the drawing and feature sheet', async () => {
  const session = 'review-session'
  const jobId = randomUUID()
  const group = { id: 'g2', holeCount: 6, holeDiameter: 6, pitchDiameter: 110, startAngleDegrees: 0, direction: 'clockwise' }
  const recipe = { units: 'mm', outerDiameter: 200, boreDiameter: 100, pitchDiameter: 150, holeDiameter: 18,
    holeCount: 4, startAngleDegrees: 0, direction: 'clockwise', additionalGroups: [group] }
  const input = JSON.stringify({ flange: recipe })
  const options = { retryFromReview: true, reviewOrigin: 'b'.repeat(64), focusGroupId: 'g2' } as const
  run.mockImplementation(async (_program, [, folder, stage, , name]) => {
    if (stage === 'convert') {
      const source = await readFile(join(folder, 'input.json'), 'utf8')
      expect(source).not.toContain('focusGroupId')
      const dimensions = parseLocalDrawing(source).entities.flatMap((item, index) => item.type === 'linear_dimension'
        ? [{ dimensionId: item.id, handle: (index + 1).toString(16), value: item.expected, anchor: item.base }] : [])
      const dwgSha256 = createHash('sha256').update(fixture).digest('hex')
      await writeFile(join(folder, name + '.dwg'), fixture)
      await writeFile(join(folder, 'readback.json'), JSON.stringify({ schemaVersion: 1, dimensions, dwgSha256 }))
    }
    if (stage === 'render') await writeFile(join(folder, name + '.pdf'), pdf)
  })
  const directory = join(root, 'results')
  const store = new CadLocalResultStore(directory, root)
  const channel = createLocalCadChannel(root, 'deliver_drawing.py', vi.fn(),
    (id, job, files, summary) => store.save(id, { ...files, jobId: job, summary }),
    undefined, undefined, undefined, undefined, undefined, undefined, (id, job) => store.read(id, job))
  const files = await channel.draw(input, session, jobId, undefined, options)
  expect(await readFile(join(dirname(files.dwgPath), '图纸特性.json'), 'utf8')).not.toContain('focusGroupId')
  const completed = store.current(session)
  const reopened = new CadLocalResultStore(directory, root)
  const restored = await reopened.read(session)
  if (!completed || !restored) throw new Error('Missing delivery')
  const expected = { jobId, flange: { drawingId: jobId, recipe }, focusGroupId: 'g2' }
  expect(localResultView(completed)).toMatchObject(expected)
  expect(localResultView(restored)).toStrictEqual(localResultView(completed))
  expect(localResultView(restored)).not.toHaveProperty('reviewOrigin')
  expect(await reopened.list(session, [{ turn: 1, dwgPath: files.dwgPath }])).toMatchObject([expected])
  expect(await channel.draw(input, session, jobId, undefined, options)).toMatchObject(expected)
  expect(run).toHaveBeenCalledTimes(3)
  for (const focusGroupId of ['g1', 'g3']) {
    await expect(reopened.save(session, { ...restored, focusGroupId })).rejects.toThrow()
  }
})

it('keeps stem limits, parent identity and edit history across app restarts', async () => {
  const sessionId = 'stem-session'
  const jobId = '6de31263-2a85-4d41-affc-2618259e944d'
  const requestId = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
  const recipe = { units: 'mm', segments: [
    { length: 50, diameter: 30 }, { id: 'fit', length: 90, diameter: 40, designation: 'k6' }, { length: 40, diameter: 24 },
  ] }
  run.mockImplementation(async (_program, [, folder, stage, , name]) => {
    if (stage === 'convert') await writeFile(join(folder, name + '.dwg'), fixture)
    if (stage === 'render') await writeFile(join(folder, name + '.pdf'), pdf)
  })
  const createStore = () => new CadLocalResultStore(join(root, 'results'), root)
  const store = createStore()
  const channel = createLocalCadChannel(root, 'deliver_drawing.py', vi.fn(),
    (session, id, files, summary) => store.save(session, { ...files, jobId: id, summary }),
    undefined, undefined, undefined, undefined, undefined, undefined, (session, id) => store.read(session, id))
  await channel.draw(JSON.stringify({ stem: recipe }), sessionId, jobId)
  const skills = [{ skillId: 'omnicad-drafting', name: '制图', description: '', enabled: true }]
  const edit = { action: 'stem-revise', sessionId, jobId, requestId, index: 1, length: 100, diameter: 42 }
  await expect(reviseStem(edit, channel, [], store)).rejects.toThrow('启用')
  await expect(reviseStem({ ...edit, sessionId: 'other' }, channel, skills, store)).rejects.toThrow('原阀杆')
  await expect(reviseStem({ ...edit, index: 3 }, channel, skills, store)).rejects.toThrow('轴段')
  await reviseStem(edit, channel, skills, store)
  await reviseStem(edit, channel, skills, createStore())
  expect(run).toHaveBeenCalledTimes(6)
  const saved = await createStore().read(sessionId, requestId)
  expect(saved?.stem).toMatchObject({ drawingId: jobId, parentId: jobId })
  expect(saved?.stem?.recipe.segments[1]).toEqual({ id: 'fit', length: 100, diameter: 42, designation: 'k6' })
  const sheet: unknown = JSON.parse(await readFile(join(dirname(saved!.dwgPath), '图纸特性.json'), 'utf8'))
  expect(sheet).toMatchObject({ versionId: requestId, inspection: { drawingId: jobId, versionId: requestId, parentId: jobId } })
  expect(sheet).toHaveProperty('inspection.characteristics.3.lowerLimit', 42.002)
  expect(sheet).toHaveProperty('inspection.characteristics.3.upperLimit', 42.018)
  expect((await createStore().list(sessionId, [])).map(row => row.stem?.recipe.segments[1]?.diameter)).toEqual([40, 42])
})

it.each([
  { part: 'stem', recipe: { units: 'mm', segments: [{ length: 50, diameter: 30 }, { length: 90, diameter: 40 }] } },
  { part: 'flange', recipe: { units: 'mm', outerDiameter: 200, boreDiameter: 100, pitchDiameter: 150,
    holeDiameter: 18, holeCount: 4, startAngleDegrees: 0, direction: 'counterclockwise' } },
])('$part 在交付完成前已向归档回调提供可校验的同版文件', async ({ part, recipe }) => {
  const jobId = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
  run.mockImplementation(async (_program, [, folder, stage, , name]) => {
    if (stage === 'convert') await writeFile(join(folder, name + '.dwg'), fixture)
    if (stage === 'render') await writeFile(join(folder, name + '.pdf'), pdf)
  })
  const complete = vi.fn()
  const capture = vi.fn<(id: string, drawing: string, preview: string, files: LocalDrawingFiles) => void>()
  const channel = createLocalCadChannel(root, 'deliver_drawing.py', vi.fn(), complete,
    undefined, undefined, undefined, undefined, (_session, id) => ({
      async save(drawing, preview, files) {
        capture(id, drawing, preview, { ...files })
      },
      failed: vi.fn(),
    }))
  const published = await channel.draw(JSON.stringify({ [part]: recipe }), 'archive-session', jobId)
  expect(capture).toHaveBeenCalledOnce()
  expect(complete).toHaveBeenCalledOnce()
  expect(capture).toHaveBeenCalledBefore(complete)
  const [id, drawing, preview, files] = capture.mock.calls[0]!
  expect(id).toBe(jobId)
  expect(drawing).not.toBe(published.dwgPath)
  expect(preview).not.toBe(published.pdfPath)
  expect(files).toMatchObject({
    dwgPath: published.dwgPath, pdfPath: published.pdfPath, featureHash: published.featureHash, [part]: { drawingId: jobId },
  })
  const json = await buildArchiveInspection(id, files)
  if (!json) throw new Error('缺少归档检验清单')
  const manifest: unknown = JSON.parse(json)
  expect(manifest).toMatchObject({ schemaVersion: 1, jobId })
  expect(manifest).toHaveProperty('items.0.design.part', part)
})

it('preserves both files when archiving fails and renders only once', async () => {
  const archive = { save: vi.fn().mockRejectedValue(new Error('offline')), failed: vi.fn() }
  const { dwgPath, pdfPath } = await deliverLocalDrawing({ ...request(), archive })
  await vi.waitFor(() => { expect(archive.failed).toHaveBeenCalledOnce() })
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
    message: expect.stringContaining('HALV_CAD_DXF2DWG') as unknown, mayHaveWritten: false,
  })
  expect(run).not.toHaveBeenCalled()
  expect(await readdir(root)).toEqual([])
})
