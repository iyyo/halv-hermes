import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { saveCadRestoreDraft, readCadRestoreDraft } from '../src/cad-restore-recognition-journal.ts'
import { CadRestoreController } from '../src/cad-restore-controller.ts'
import { CadRestoreGeneration } from '../src/cad-restore-generation.ts'
import { LocalDrawingDeliveryError } from '../src/cad-local-delivery.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import type { LocalCadChannel } from '../src/cad-local-drawing.ts'

const jobId = '2ab08a91-cd33-483e-a768-d720a8263c61'
const sessionId = 'restore-session'
const attachmentId = `sha256:${'a'.repeat(64)}`
const region = { pageId: '1', bounds: [0, 0, 100, 100] }
const input = { sourceEventSeq: 10, recognition: { schemaVersion: 1, units: 'mm',
  sourceFiles: [{ attachmentId, sha256: 'a'.repeat(64), name: '图纸.png', bytes: 100, format: 'png' }],
  pages: [{ id: '1', sourceAttachmentId: attachmentId, pageNumber: 1, kind: 'image', coordinateSpace: 'image-pixels', width: 100, height: 100 }],
  entities: [{ id: 'line', pageId: '1', geometry: { type: 'line', start: [0, 0], end: [30, 40] }, sourceRegion: region, confidence: 0.95 }],
  dimensions: [{ id: 'height', pageId: '1', kind: 'linear', value: 80, unit: 'mm', source: 'printed-dimension',
    sourceRegion: region, confidence: 0.95, measurement: { start: [0, 0], end: [30, 40], angle: 90 } }],
} }
const acceptedPartReviews = {
  'part-unknown-entity-line': 'accepted' as const,
  'part-unknown-dimension-height': 'accepted' as const,
}
const limits = { maxJournalBytes: 4 * 1024 * 1024, maxEvents: 64, maxSourceFileBytes: 1000, maxSourceFiles: 1,
  maxPages: 4, maxEntities: 2000, maxDimensions: 2000, maxReviewChangesPerEvent: 4001, maxCoordinateMagnitude: 1e6, maxTextLength: 2000 }
let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'halv-restore-flow-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

it('persists recognition once, validates ownership, and rejects stale desktop review revisions', async () => {
  const first = await saveCadRestoreDraft(root, sessionId, jobId, input, limits)
  expect(first).toMatchObject({ revision: 1, state: 'awaiting_review', duplicate: false })
  expect(await saveCadRestoreDraft(root, sessionId, jobId, input, limits)).toMatchObject({ duplicate: true })
  expect(await readCadRestoreDraft(root, 'another-session', jobId, limits)).toBeUndefined()
  const generation = new CadRestoreGeneration(join(root, 'execution'), vi.fn(), vi.fn())
  const controller = new CadRestoreController(root, limits, generation, vi.fn())
  const review = { action: 'restore-review', sessionId, jobId, revision: 1, units: 'mm',
    dimensions: [{ id: 'height', value: 80, unit: 'mm', accepted: true }], entityReviews: { line: 'accepted' },
    partReviews: acceptedPartReviews }
  expect(await controller.handle(review)).toMatchObject({ revision: 2, state: 'reviewed', dimensionReviews: { height: 'accepted' } })
  await expect(controller.handle(review)).rejects.toThrow('stale_revision')
  expect((await readCadRestoreDraft(root, sessionId, jobId, limits))!.snapshot).toMatchObject({
    revision: 2, partReviews: acceptedPartReviews,
  })
})

it('blocks model calibration until every recognized part is explicitly accepted', async () => {
  await saveCadRestoreDraft(root, sessionId, jobId, input, limits)
  const draw = vi.fn<LocalCadChannel['draw']>()
  const generation = new CadRestoreGeneration(join(root, 'execution'), draw, vi.fn())
  const controller = new CadRestoreController(root, limits, generation, vi.fn())
  await controller.handle({ action: 'restore-review', sessionId, jobId, revision: 1, units: 'mm',
    dimensions: [{ id: 'height', value: 80, unit: 'mm', accepted: true }], entityReviews: { line: 'accepted' } })

  await expect(controller.handle({ action: 'restore-generate', sessionId, jobId, revision: 2,
    mode: 'model_calibrated', baselineDimensionId: 'height' })).rejects.toThrow('部件待确认')
  expect(draw).not.toHaveBeenCalled()
})

it('手动非比例标记跨修订保留，重开后拦截校准，明确撤销后才可恢复', async () => {
  await saveCadRestoreDraft(root, sessionId, jobId, input, limits)
  const draw = vi.fn().mockRejectedValue(new LocalDrawingDeliveryError('本次只验证下发参数。', false))
  const generation = new CadRestoreGeneration(join(root, 'execution'), draw, vi.fn())
  const controller = new CadRestoreController(root, limits, generation, vi.fn())
  const review = { action: 'restore-review', sessionId, jobId, revision: 1, units: 'mm',
    dimensions: [{ id: 'height', value: 80, unit: 'mm', accepted: true }], entityReviews: { line: 'accepted' },
    partReviews: acceptedPartReviews }
  for (const ids of [['2'], ['1', '1']]) {
    await expect(controller.handle({ ...review, notToScalePageIds: ids })).rejects.toThrow('页码重复或不存在')
  }
  await controller.handle({ ...review, notToScalePageIds: ['1'] })
  await controller.handle({ ...review, revision: 2 })
  const reopened = new CadRestoreController(root, limits, generation, vi.fn())
  expect(await reopened.handle({ action: 'restore-draft', sessionId, jobId })).toMatchObject({
    revision: 3, notToScalePageIds: ['1'], partReviews: acceptedPartReviews,
  })
  const request = { action: 'restore-generate', sessionId, jobId, revision: 3, mode: 'model_calibrated', baselineDimensionId: 'height' }
  await expect(reopened.handle(request)).rejects.toThrow(/非比例|不按比例|NTS/u)
  expect(draw).not.toHaveBeenCalled()
  await reopened.handle({ ...request, mode: 'estimated' })
  await vi.waitFor(async () => {
    const receipt = await generation.read(sessionId, jobId)
    expect(receipt).toMatchObject({ state: 'failed', calibration: { mode: 'estimated', residuals: [] } })
    expect(receipt?.calibration?.baselineDimensionId).toBeUndefined()
  })
  await reopened.handle({ ...review, revision: 3, notToScalePageIds: [] })
  await reopened.handle({ ...request, revision: 4 })
  await vi.waitFor(async () => {
    expect(await generation.read(sessionId, jobId)).toMatchObject({
      state: 'failed', calibration: { mode: 'model_calibrated', baselineDimensionId: 'height' },
    })
  })
})

it('uses the reviewed baseline, writes once, and restores an interrupted write as reconciling', async () => {
  await saveCadRestoreDraft(root, sessionId, jobId, input, limits)
  let finish!: () => void
  const waiting = new Promise<void>((resolve) => { finish = resolve })
  const draw = vi.fn<LocalCadChannel['draw']>(async (_manifest, _session, _job, _summary) => {
    await waiting
    const dwgPath = join(root, 'drawing.dwg')
    const pdfPath = join(root, 'drawing.pdf')
    await Promise.all([writeFile(dwgPath, 'AC1015 fixture'), writeFile(pdfPath, '%PDF-1.7 fixture')])
    return { dwgPath, pdfPath, live: false }
  })
  const directory = join(root, 'execution')
  const generation = new CadRestoreGeneration(directory, draw, vi.fn())
  const controller = new CadRestoreController(root, limits, generation, vi.fn())
  await controller.handle({ action: 'restore-review', sessionId, jobId, revision: 1, units: 'mm',
    dimensions: [{ id: 'height', value: 80, unit: 'mm', accepted: true }], entityReviews: { line: 'accepted' },
    partReviews: acceptedPartReviews })
  const request = { action: 'restore-generate', sessionId, jobId, revision: 2, mode: 'model_calibrated', baselineDimensionId: 'height' }
  try {
    expect(await controller.handle(request)).toEqual({ jobId, state: 'generating' })
    expect(await controller.handle(request)).toEqual({ jobId, state: 'generating' })
    expect(draw).toHaveBeenCalledTimes(1)
    expect(draw.mock.calls[0]?.[4]?.featureSheet).toEqual(expect.stringContaining('"restore"'))
    const manifest = parseLocalDrawing(draw.mock.calls[0]?.[0])
    expect(manifest).toMatchObject({ drawing_id: jobId })
    expect(manifest.entities[0]).toMatchObject({ start: [0, 200], end: [60, 120] })
    expect(await new CadRestoreGeneration(directory, vi.fn(), vi.fn()).read(sessionId, jobId)).toMatchObject({ state: 'reconciling' })
  } finally {
    finish()
    await vi.waitFor(async () => {
      const receipt = await generation.read(sessionId, jobId)
      expect(receipt?.state).toBe('completed')
      expect(receipt?.artifacts?.dwg.sha256).toMatch(/^[a-f0-9]{64}$/u)
      expect(receipt?.artifacts?.pdf?.path).toBe(join(root, 'drawing.pdf'))
      expect(receipt?.artifacts?.pdf?.sha256).toMatch(/^[a-f0-9]{64}$/u)
    })
  }
})

it('allows an explicit retry after a confirmed clean conversion failure', async () => {
  const draw = vi.fn().mockRejectedValue(new LocalDrawingDeliveryError('转换器未配置。', false))
  const generation = new CadRestoreGeneration(join(root, 'execution'), draw, vi.fn())
  await generation.start(sessionId, jobId, 1, '{}', '模型尺寸未校准。')
  await vi.waitFor(async () => {
    expect(await generation.read(sessionId, jobId)).toMatchObject({ state: 'failed', attempt: 1 })
  })
  await generation.start(sessionId, jobId, 1, '{}', '模型尺寸未校准。')
  await vi.waitFor(async () => {
    expect(await generation.read(sessionId, jobId)).toMatchObject({ state: 'failed', attempt: 2 })
  })
  expect(draw).toHaveBeenCalledTimes(2)
})
