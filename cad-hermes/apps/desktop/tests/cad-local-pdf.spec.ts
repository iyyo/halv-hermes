import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { deliverLocalDrawing } from '../src/cad-local-delivery.ts'
import { createPdfRetry } from '../src/cad-local-pdf.ts'
import { CadLocalResultStore } from '../src/cad-local-result-store.ts'

type Args = [string, string, string, string, string, ...string[]]
const run = vi.hoisted(() => vi.fn<(program: string, args: Args) => Promise<void>>())
vi.mock('node:child_process', () => ({
  execFile: Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: run }),
}))

const request = { action: 'local-retry-pdf', sessionId: 'session', jobId: '6de31263-2a85-4d41-affc-2618259e944d' }
const other = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
const owner = 'a'.repeat(64)
const dwg = 'AC1015'.padEnd(1200)
const pdf = '%PDF-1.7'.padEnd(1200)
const script = 'deliver_drawing.py'
const input = JSON.stringify({ sheet: { bounds: [0, 0, 297, 210] } })
const summary = '端视图 PDF 导出失败，已保留 DWG。'
let root: string
let store: CadLocalResultStore
const archive = vi.fn(async () => {})
const register = vi.fn()

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'halv-pdf-retry-'))
  store = new CadLocalResultStore(join(root, 'results'), root)
  vi.stubEnv('HALV_CAD_PYTHON', join(root, 'python'))
  vi.stubEnv('HALV_CAD_DXF2DWG', join(root, 'dxf2dwg'))
  vi.stubEnv('HALV_CAD_DWGREAD', join(root, 'dwgread'))
  run.mockImplementation(async (_python, [, folder, stage, , name]) => {
    if (stage === 'convert') await writeFile(join(folder, name + '.dwg'), dwg)
    if (stage === 'render-existing') {
      expect(await readFile(join(folder, 'drawing.dwg'), 'utf8')).toBe(dwg)
      expect(await readFile(join(folder, 'input.json'), 'utf8')).toBe(input)
      await writeFile(join(folder, 'drawing.pdf'), pdf)
    }
  })
})

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
  await rm(root, { recursive: true, force: true })
})

async function partial(jobId = request.jobId) {
  const files = await deliverLocalDrawing({ root, script, input, name: '法兰', progress: vi.fn() })
  if (!files.pdfSource) throw new Error('缺少回读摘要')
  await store.save(request.sessionId, { jobId, ...files, summary, pdfSource: { ...files.pdfSource, owner } })
  return files.dwgPath
}

it('补导旧版只重试一次回读，不移动最新版，重开后保留图框和 PDF', async () => {
  const path = await partial()
  await partial(other)
  const retry = createPdfRetry({ script, store, register, archive, owner: () => owner })
  const task = retry(request)
  expect(retry(request)).toBe(task)
  const receipt = { jobId: request.jobId, summary: '端视图', hasPdf: true }
  expect(await task).toEqual(receipt)
  expect(await retry(request)).toEqual(receipt)
  expect(run.mock.calls.map(([, args]) => args[2])).toEqual([
    'build', 'convert', 'render', 'build', 'convert', 'render', 'render-existing',
  ])
  expect(archive).toHaveBeenCalledTimes(1)
  expect(register).toHaveBeenCalledWith(join(dirname(path), '法兰.pdf'))
  expect(store.current(request.sessionId)?.jobId).toBe(other)
  const reopened = new CadLocalResultStore(join(root, 'results'), root)
  expect(await reopened.list(request.sessionId, [])).toMatchObject([receipt, { jobId: other, canRetryPdf: true }])
  expect((await reopened.read(request.sessionId))?.jobId).toBe(other)
  expect(await readFile(path, 'utf8')).toBe(dwg)
})

it('拒绝跨会话、外部路径及变更后的 DWG，授权变化不将文件归档到其他企业', async () => {
  const path = await partial()
  const retry = createPdfRetry({ script, store, register, archive, owner: () => 'b'.repeat(64) })
  await expect(retry({ ...request, sessionId: 'other' })).rejects.toThrow('失效')
  expect(() => retry({ ...request, dwgPath: path })).toThrow()
  await writeFile(path, dwg + 'changed')
  await expect(retry(request)).rejects.toThrow('已修改')
  await writeFile(path, dwg)
  await expect(retry(request)).resolves.toMatchObject({ hasPdf: true })
  expect(archive).not.toHaveBeenCalled()
})

it('失败和已有同名文件都保留源件，修复后可重试', async () => {
  const path = await partial()
  const retry = createPdfRetry({ script, store, register, archive, owner: () => owner })
  run.mockRejectedValueOnce(new Error('reader failed'))
  await expect(retry(request)).rejects.toThrow('PDF 补导失败')
  const preview = join(dirname(path), '法兰.pdf')
  await writeFile(preview, '用户文件')
  await expect(retry(request)).rejects.toMatchObject({ code: 'EEXIST' })
  expect(await readFile(preview, 'utf8')).toBe('用户文件')
  expect(await readFile(path, 'utf8')).toBe(dwg)
  expect(archive).not.toHaveBeenCalled()
  await unlink(preview)
  await retry(request)
  expect(await readdir(dirname(path))).toEqual(['法兰.dwg', '法兰.pdf'])
  expect(store.current(request.sessionId)?.summary).toBe('端视图')
})

it('旧版仅凭校验匹配的回读报告恢复补导入口', async () => {
  const dwgPath = await partial()
  const { jobId, sessionId } = request
  const flange = { drawingId: jobId, recipe: {
    units: 'mm' as const, outerDiameter: 200, boreDiameter: 100, pitchDiameter: 150, holeDiameter: 18,
    holeCount: 4, startAngleDegrees: 0, direction: 'counterclockwise' as const,
  } }
  const hash = (data: string) => createHash('sha256').update(data).digest('hex')
  const feature = join(dirname(dwgPath), '图纸特性.json')
  const bytes = JSON.stringify({
    versionId: jobId, flange, drawing: { drawing_id: jobId, entities: [], sheet: { bounds: [0, 0, 297, 210] } },
    cadReadback: { schemaVersion: 1, dwgSha256: hash(dwg), dimensions: [] },
  })
  await store.save(sessionId, { jobId, dwgPath, summary, flange, featureHash: hash(bytes) })
  await writeFile(feature, bytes + ' ')
  expect((await store.list(sessionId, []))[0]).not.toHaveProperty('canRetryPdf')
  await writeFile(feature, bytes)
  expect((await store.list(sessionId, []))[0]).toMatchObject({ canRetryPdf: true })
  const retry = createPdfRetry({ script, store, register, archive, owner: () => owner })
  await expect(retry(request)).resolves.toMatchObject({ hasPdf: true })
  expect(archive).not.toHaveBeenCalled()
})
