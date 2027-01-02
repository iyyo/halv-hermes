import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { drawingInputHash } from '../src/cad-drawing-replay.ts'
import * as features from '../src/cad-feature-sheet.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { CadLocalResultStore } from '../src/cad-local-result-store.ts'
import { partManifest, resolvePart } from '../src/cad-part-version.ts'
import { PrecisionStore } from '../src/cad-precision-store.ts'

it('recovers the DWG in its owning session with a legacy or DWG-only record', async () => {
  const root = await mkdtemp(join(tmpdir(), 'halv-local-result-'))
  try {
    const folder = await mkdtemp(join(root, 'HALV-CAD-'))
    const dwgPath = join(folder, 'drawing.dwg')
    const pdfPath = join(folder, 'drawing.pdf')
    await Promise.all([
      writeFile(dwgPath, 'AC1015'.padEnd(1200)),
      writeFile(pdfPath, '%PDF-1.7'.padEnd(1200)),
    ])
    const directory = join(root, 'results')
    const jobId = '2ab08a91-cd33-483e-a768-d720a8263c61'
    const summary = '已保留纸面比例，模型尺寸未校准。'
    await new CadLocalResultStore(directory, root).save('session/one', { jobId, dwgPath, pdfPath, summary })
    const recovered = new CadLocalResultStore(directory, root)
    expect(await recovered.read('session/two')).toBeUndefined()
    expect(await recovered.read('session/one')).toEqual({ jobId, dwgPath, pdfPath, summary })
    await recovered.save('session/one', { jobId, dwgPath, summary })
    expect(await new CadLocalResultStore(directory, root).read('session/one')).toEqual({ jobId, dwgPath, pdfPath, summary })
    await writeFile(pdfPath, 'invalid'.padEnd(1200))
    expect(await recovered.read('session/one')).toEqual({ jobId, dwgPath, summary })
    await recovered.save('session/one', { jobId, dwgPath, pdfPath, summary })
    await unlink(pdfPath)
    expect(await recovered.read('session/one')).toEqual({ jobId, dwgPath, summary })
    await recovered.save('session/one', { jobId, dwgPath, summary })
    expect(await recovered.read('session/one')).toEqual({ jobId, dwgPath, summary })
    await unlink(dwgPath)
    expect(await recovered.read('session/one')).toBeUndefined()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

const session = 'panel'
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const cad = hash('original.dwg')
const pdf = hash('original.pdf')

async function panel() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'halv-review-chain-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const directory = join(root, 'results')
  const reopen = () => new CadLocalResultStore(directory, root)
  const store = reopen()
  const precision = new PrecisionStore(root, () => 'owner', vi.fn())
  const origin = precision.uploadOrigin(session, cad, 1, pdf)
  const read = (id: string, job: string) => store.read(id, job)

  async function deliver(holeCount: number, parentId?: string) {
    const jobId = randomUUID()
    const request = { flange: parentId ? { parentId, holeCount } : {
      units: 'mm', outerDiameter: 200, boreDiameter: 100, pitchDiameter: 160, holeDiameter: 18,
      startAngleDegrees: 22.5, direction: 'clockwise', holeCount,
    } }
    const parts = await resolvePart(request, session, jobId, read)
    const { flange } = parts
    if (!flange) throw new Error('缺少法兰参数')
    const drawing = parseLocalDrawing(partManifest(parts, JSON.stringify(request)))
    const dimensions = drawing.entities.flatMap((item, index) => {
      if (item.type !== 'linear_dimension' && item.type !== 'angular_dimension') return []
      return [{ dimensionId: item.id, value: item.expected, handle: (index + 1).toString(16), anchor: item.base }]
    })
    const folder = await mkdtemp(join(root, 'HALV-CAD-'))
    const dwgPath = join(folder, '端视图.dwg')
    const bytes = ('AC1032' + jobId).padEnd(1200)
    const sheet = JSON.stringify({
      versionId: jobId, flange, drawing, inspection: flangeInspection(jobId, flange, drawing),
      cadReadback: { schemaVersion: 1, dwgSha256: hash(bytes), dimensions },
    })
    await writeFile(dwgPath, bytes)
    await writeFile(join(folder, '图纸特性.json'), sheet)
    const record = { jobId, flange, dwgPath, summary: '已回读', featureHash: hash(sheet),
      inputHash: drawingInputHash(drawing, parts), ...(!parentId && { reviewOrigin: origin }) }
    await store.save(session, record)
    return record
  }
  const first = await deliver(8)
  const second = await deliver(10, first.jobId)
  return { root, directory, store, reopen, origin, first, second, deliver, precision }
}

it('面板 8 孔改为 10 孔，重开后仍以 10 孔为父版继续改为 12 孔', async () => {
  const { store, reopen, origin, first, second, deliver } = await panel()
  for (const source of [store, reopen()]) {
    expect(await source.reviewParent(session, origin)).toEqual({ jobId: second.jobId, flange: second.flange })
  }
  const third = await deliver(12, second.jobId)
  expect(await reopen().reviewParent(session, origin)).toMatchObject({
    jobId: third.jobId, flange: { drawingId: first.jobId, parentId: second.jobId, recipe: { holeCount: 12 } },
  })
})

it('继承的来源仍绑定账号、会话、原件、轮次和配套 PDF', async () => {
  const { store, root, precision, origin } = await panel()
  const other = new PrecisionStore(root, () => 'other', vi.fn())
  expect(await store.reviewParent('other', origin)).toBeNull()
  for (const mismatch of [
    other.uploadOrigin(session, cad, 1, pdf), precision.uploadOrigin(session, cad, 2, pdf),
    precision.uploadOrigin(session, hash('other.dwg'), 1, pdf), precision.uploadOrigin(session, cad, 1),
    precision.uploadOrigin(session, cad, 1, hash('other.pdf')),
  ]) {
    await expect(store.reviewParent(session, mismatch)).rejects.toThrow()
  }
})

it('中间图版或审阅首版的文件变化时不能跳过核验', async () => {
  const { store, origin, first, second, deliver } = await panel()
  const third = await deliver(12, second.jobId)
  expect((await store.reviewParent(session, origin))?.jobId).toBe(third.jobId)
  await writeFile(second.dwgPath, 'AC1032'.padEnd(1200))
  await expect(store.reviewParent(session, origin)).rejects.toThrow()
  await writeFile(second.dwgPath, ('AC1032' + second.jobId).padEnd(1200))
  await unlink(first.dwgPath)
  await expect(store.reviewParent(session, origin)).rejects.toThrow()
})

it('拒绝缺失、重复、错图号、循环或摘要不符的父子记录', async () => {
  const { directory, reopen, origin, first, second } = await panel()
  const broken = { ...second, flange: { ...second.flange, parentId: randomUUID() } }
  for (const records of [
    [first, broken], [first, first, second], [first, second, second],
    [first, { ...second, flange: { ...second.flange, parentId: undefined } }],
    [first, { ...second, flange: { ...second.flange, drawingId: randomUUID() } }],
    [first, { ...second, flange: { ...second.flange, parentId: second.jobId } }],
    [{ ...first, inputHash: hash('stale') }, second], [first, { ...second, featureHash: hash('stale') }],
  ]) {
    await writeFile(join(directory, hash(session) + '.json'), JSON.stringify({
      version: 2, records: records.map(record => ({ ...record, version: 1, sessionId: session })),
    }))
    await expect(reopen().reviewParent(session, origin)).rejects.toThrow()
  }
})

it('核验期间出现其他交付时拒绝旧结果，重开后不回退到早期审阅版', async () => {
  const { store, reopen, origin, first } = await panel()
  const read = features.readFeatureSheet
  const spy = vi.spyOn(features, 'readFeatureSheet').mockImplementationOnce(async (result) => {
    const snapshot = await read(result)
    await reopen().save(session, { jobId: randomUUID(), dwgPath: first.dwgPath, summary: '其他交付' })
    return snapshot
  })
  onTestFinished(() => { spy.mockRestore() })
  await expect(store.reviewParent(session, origin)).rejects.toThrow('会话图版已变化')
  spy.mockClear()
  await expect(store.reviewParent(session, origin)).rejects.toThrow('会话图版已变化')
  expect(spy).not.toHaveBeenCalled()
  expect(await reopen().reviewParent(session, origin)).toBeNull()
})
