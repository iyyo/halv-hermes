import { createHash, randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { mkdtemp, readFile, readdir, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { deliverLocalDrawing, type LocalDrawingFiles } from '../src/cad-local-delivery.ts'
import { createPdfRetry } from '../src/cad-local-pdf.ts'
import { CadLocalResultStore } from '../src/cad-local-result-store.ts'

type Args = [string, string, string, string, string, ...string[]]
const run = vi.hoisted(() => vi.fn<(program: string, args: Args) => Promise<void>>())
vi.mock('node:fs/promises', async original => ({ ...await original<typeof fs>() }))
vi.mock('node:child_process', () => ({
  execFile: Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: run }),
}))

const request = { action: 'local-retry-pdf', sessionId: 'pdf-delivery', jobId: randomUUID() }
const { sessionId, jobId } = request
const owner = 'a'.repeat(64)
const dwg = Buffer.from('AC1032'.padEnd(1200))
const pdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(1200, 0xff)])
const userPdf = Buffer.from('%PDF-1.7 user copy'.padEnd(1200))
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const pdfHash = digest(pdf)
const script = 'deliver_drawing.py'
let root: string

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'halv-pdf-delivery-')))
  vi.stubEnv('HALV_CAD_PYTHON', join(root, 'python'))
  vi.stubEnv('HALV_CAD_DXF2DWG', join(root, 'dxf2dwg'))
  vi.stubEnv('HALV_CAD_DWGREAD', join(root, 'dwgread'))
  run.mockImplementation(async (_program, [, folder, stage, , name]) => {
    if (stage === 'convert') await writeFile(join(folder, name + '.dwg'), dwg)
    if (stage === 'render' || stage === 'render-existing') await writeFile(join(folder, name + '.pdf'), pdf)
  })
})

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  run.mockReset()
  await rm(root, { recursive: true, force: true })
})

function deliver() {
  return deliverLocalDrawing({ root, script, input: '{}', name: '法兰', progress: vi.fn() })
}

async function pending() {
  const directory = await mkdtemp(join(root, 'HALV-CAD-'))
  const dwgPath = join(directory, '法兰.dwg')
  const pdfPath = join(directory, '法兰.pdf')
  await writeFile(dwgPath, dwg)
  const reopen = () => new CadLocalResultStore(join(root, 'results'), root)
  const store = reopen()
  await store.save(sessionId, {
    jobId, dwgPath, summary: '法兰 PDF 导出失败，已保留 DWG。', pdfSource: { dwgHash: digest(dwg), owner },
  })
  const register = vi.fn()
  const archived = vi.fn()
  const archive = async (session: string, job: string, _drawing: string, preview: string, files: LocalDrawingFiles) => {
    archived(session, job, preview, await readFile(preview), files)
  }
  const bind = vi.spyOn(store, 'bindPdf')
  const retry = createPdfRetry({ script, store, register, archive, owner: () => owner })
  return { dwgPath, pdfPath, reopen, store, register, archived, bind, retry }
}

it('首次交付按私有 PDF 原始二进制计算小写摘要', async () => {
  const files = await deliver()
  expect(files.pdfHash).toBe(pdfHash)
  expect(await readFile(join(dirname(files.dwgPath), '法兰.pdf'))).toEqual(pdf)
})

it('输出盘不支持硬链接时首次导出仍能独占发布 PDF', async () => {
  vi.spyOn(fs, 'link').mockRejectedValueOnce(Object.assign(new Error('unsupported'), { code: 'ENOTSUP' }))
  const files = await deliver()
  expect(files.pdfHash).toBe(pdfHash)
  expect(await readFile(join(dirname(files.dwgPath), '法兰.pdf'))).toEqual(pdf)
})

it('首次渲染期间出现同名文件时保留用户 PDF 和补导依据', async () => {
  run.mockResolvedValueOnce().mockImplementationOnce(async (_program, [, folder]) => {
    await writeFile(join(folder, '法兰.dwg'), dwg)
  }).mockImplementationOnce(async (_program, [, folder]) => {
    const [output] = await readdir(root)
    if (!output) throw new Error('缺少交付目录')
    await writeFile(join(root, output, '法兰.pdf'), userPdf)
    await writeFile(join(folder, '法兰.pdf'), pdf)
  })
  const files = await deliver()
  expect(files.pdfHash).toBeUndefined()
  expect(files.pdfPath).toBeUndefined()
  expect(files.pdfSource?.dwgHash).toBe(digest(dwg))
  expect(await readFile(join(dirname(files.dwgPath), '法兰.pdf'))).toEqual(userPdf)
})

it('补导绑定失败撤回本次文件，重试持久化后仅归档一次，重开仍可核验', async () => {
  const { dwgPath, pdfPath, reopen, store, register, archived, bind, retry } = await pending()
  bind.mockRejectedValueOnce(new Error('disk full'))
  await expect(retry(request)).rejects.toThrow('disk full')
  expect(register).not.toHaveBeenCalled()
  expect(archived).not.toHaveBeenCalled()
  expect(await readdir(dirname(dwgPath))).toEqual(['法兰.dwg'])
  expect(store.current(sessionId)?.pdfHash).toBeUndefined()
  expect(await reopen().list(sessionId, [])).toMatchObject([{ jobId, canRetryPdf: true }])

  await expect(retry(request)).resolves.toEqual({ jobId, summary: '法兰', hasPdf: true })
  expect(bind).toHaveBeenLastCalledWith(sessionId, jobId, dwgPath, pdfPath, pdfHash)
  expect(register).toHaveBeenCalledExactlyOnceWith(pdfPath)
  expect(await reopen().read(sessionId, jobId)).toMatchObject({ pdfPath, pdfHash })
  await expect(retry(request)).resolves.toMatchObject({ hasPdf: true })
  expect(bind).toHaveBeenCalledTimes(2)
  expect(archived).toHaveBeenCalledExactlyOnceWith(sessionId, jobId, expect.not.stringContaining(pdfPath),
    pdf, expect.objectContaining({ dwgPath, pdfPath, pdfHash }))
  expect(run).toHaveBeenCalledTimes(2)
})

it('同名有效用户 PDF 不能补签摘要或触发归档', async () => {
  const { pdfPath, retry, bind, register, archived } = await pending()
  await writeFile(pdfPath, userPdf)
  await expect(retry(request)).rejects.toMatchObject({ code: 'EEXIST' })
  expect(await readFile(pdfPath)).toEqual(userPdf)
  expect(bind).not.toHaveBeenCalled()
  expect(register).not.toHaveBeenCalled()
  expect(archived).not.toHaveBeenCalled()
})

it('补导后用户替换了 PDF，重复请求不能沿用旧摘要返回成功', async () => {
  const { pdfPath, retry, bind, register, archived } = await pending()
  await retry(request)
  await writeFile(pdfPath, userPdf)
  await expect(retry(request)).rejects.toMatchObject({ code: 'EEXIST' })
  expect(await readFile(pdfPath)).toEqual(userPdf)
  expect(bind).toHaveBeenCalledTimes(1)
  expect(register).toHaveBeenCalledTimes(1)
  expect(archived).toHaveBeenCalledTimes(1)
})

it.each(['原位修改', '同内容替换'])('绑定失败回滚时保留用户的%s', async (mode) => {
  const { pdfPath, retry, bind, register, archived } = await pending()
  const replacement = mode === '同内容替换' ? pdf : userPdf
  bind.mockImplementationOnce(async () => {
    if (mode === '同内容替换') await unlink(pdfPath)
    await writeFile(pdfPath, replacement)
    throw new Error('disk full')
  })
  await expect(retry(request)).rejects.toThrow('disk full')
  expect(await readFile(pdfPath)).toEqual(replacement)
  await expect(retry(request)).rejects.toMatchObject({ code: 'EEXIST' })
  expect(bind).toHaveBeenCalledTimes(1)
  expect(register).not.toHaveBeenCalled()
  expect(archived).not.toHaveBeenCalled()
})
