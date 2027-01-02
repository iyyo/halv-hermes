import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as atomic from '@deepseek-ai/dsh-atomic-write'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { CadLocalResultStore } from '../src/cad-local-result-store.ts'

vi.mock('@deepseek-ai/dsh-atomic-write', async original => ({ ...await original<typeof atomic>() }))
afterEach(() => { vi.restoreAllMocks() })

const session = 'pdf-bind'
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const pdf = '%PDF-1.7'.padEnd(1200)
const pdfHash = hash(pdf)

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'halv-bind-pdf-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const directory = join(root, 'records')
  const archive = join(directory, hash(session) + '.json')
  const reopen = () => new CadLocalResultStore(directory, root)
  const store = reopen()
  async function drawing() {
    const folder = await mkdtemp(join(root, 'HALV-CAD-'))
    const dwgPath = join(folder, '法兰.dwg')
    const bytes = ('AC1032' + randomUUID()).padEnd(1200)
    await writeFile(dwgPath, bytes)
    return { jobId: randomUUID(), dwgPath, summary: '法兰', pdfSource: { dwgHash: hash(bytes) } }
  }
  const first = await drawing()
  const pdfPath = join(dirname(first.dwgPath), '补导.pdf')
  await writeFile(pdfPath, pdf)
  const bind = () => store.bindPdf(session, first.jobId, first.dwgPath, pdfPath, pdfHash)
  return { store, reopen, archive, drawing, first, pdfPath, bind }
}

it('补导旧版只更新原位置，重开后仍默认读取最新图', async () => {
  const { store, reopen, drawing, first, pdfPath, bind } = await fixture()
  const latest = await drawing()
  await store.save(session, first)
  await store.save(session, latest)
  await bind()
  await bind()
  expect(store.current(session)).toBe(latest)
  expect(await reopen().list(session, [])).toMatchObject([
    { jobId: first.jobId, hasPdf: true }, { jobId: latest.jobId, hasPdf: false },
  ])
  for (const source of [store, reopen()]) {
    expect(await source.read(session)).toEqual(latest)
    expect(await source.read(session, first.jobId)).toMatchObject({ pdfPath, pdfHash })
  }
})

it('更新同版缓存与归档，PDF 被移走后仍返回已归档摘要', async () => {
  const { store, reopen, first, pdfPath, bind } = await fixture()
  const previous = { ...first, summary: '法兰 PDF 导出失败，已保留 DWG。', pdfHash: hash('旧版预览') }
  await store.save(session, previous)
  expect(await reopen().read(session)).toEqual(previous)
  await bind()
  expect(store.current(session)).toEqual({ ...first, pdfPath, pdfHash })
  await unlink(pdfPath)
  for (const source of [store, reopen()]) {
    expect(await source.read(session, first.jobId)).toEqual({ ...first, pdfHash })
  }
})

it('兼容单条旧记录，拒绝重复图版编号', async () => {
  const { store, archive, reopen, first, pdfPath } = await fixture()
  await store.save(session, first)
  const legacy = { ...first, version: 1, sessionId: session }
  await writeFile(archive, JSON.stringify(legacy))
  const restored = reopen()
  await restored.bindPdf(session, first.jobId, first.dwgPath, pdfPath, pdfHash)
  expect(await reopen().read(session)).toMatchObject({ pdfPath, pdfHash })
  const duplicate = JSON.stringify({ version: 2, records: [legacy, legacy] })
  await writeFile(archive, duplicate)
  await expect(restored.bindPdf(session, first.jobId, first.dwgPath, pdfPath, pdfHash)).rejects.toThrow()
  expect(await readFile(archive, 'utf8')).toBe(duplicate)
})

it('拒绝错会话、错图版、错 DWG 路径和非法摘要，缓存与归档保持一致', async () => {
  const { store, archive, first, pdfPath } = await fixture()
  const { jobId, dwgPath } = first
  await store.save(session, first)
  const before = await readFile(archive, 'utf8')
  await expect(store.bindPdf('other', jobId, dwgPath, pdfPath, pdfHash)).rejects.toThrow()
  await expect(store.bindPdf(session, randomUUID(), dwgPath, pdfPath, pdfHash)).rejects.toThrow()
  await expect(store.bindPdf(session, jobId, dwgPath + '.dwg', pdfPath, pdfHash)).rejects.toThrow()
  for (const invalid of [pdfHash.toUpperCase(), pdfHash.slice(1), 'g'.repeat(64), pdfHash + '0']) {
    await expect(store.bindPdf(session, jobId, dwgPath, pdfPath, invalid)).rejects.toThrow()
    await expect(store.save(session, { ...first, pdfHash: invalid })).rejects.toThrow()
  }
  expect(await readFile(archive, 'utf8')).toBe(before)
  expect(store.current(session)).toEqual(first)
  expect(await store.read('other')).toBeUndefined()
})

it('原子写入失败时保留旧绑定并允许重试', async () => {
  const { store, reopen, first, pdfPath, bind } = await fixture()
  const previous = { ...first, pdfHash: hash('上次导出') }
  await store.save(session, { ...previous })
  vi.spyOn(atomic, 'writeFileAtomic').mockRejectedValueOnce(new Error('disk full'))
  await expect(bind()).rejects.toThrow('disk full')
  expect(store.current(session)).toEqual(previous)
  expect(await reopen().read(session)).toEqual(previous)
  await bind()
  expect(await reopen().read(session)).toMatchObject({ pdfPath, pdfHash })
})

it('补导写盘期间完成新图，旧版回执不能覆盖新图缓存', async () => {
  const { store, reopen, drawing, first, bind } = await fixture()
  const latest = await drawing()
  await store.save(session, first)
  const write = atomic.writeFileAtomic
  let delivery: Promise<void> | undefined
  vi.spyOn(atomic, 'writeFileAtomic').mockImplementationOnce(async (...args) => {
    delivery = store.save(session, latest)
    await write(...args)
  })
  await bind()
  await delivery
  expect(store.current(session)).toBe(latest)
  expect(await reopen().read(session)).toEqual(latest)
  expect(await reopen().read(session, first.jobId)).toMatchObject({ pdfHash })
})
