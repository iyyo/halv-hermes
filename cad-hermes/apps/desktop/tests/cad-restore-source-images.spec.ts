import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { saveCadRestoreDraft } from '../src/cad-restore-recognition-journal.ts'
import { readCadRestoreSourceImage, saveCadRestoreSourceImages } from '../src/cad-restore-source-images.ts'
import type { CadRestoreRecognition } from '../src/cad-restore-recognition.ts'

it('verifies image hashes and restores previews only for their task-owned source page', async () => {
  const root = await mkdtemp(join(tmpdir(), 'halv-restore-preview-'))
  try {
    const jobId = '2ab08a91-cd33-483e-a768-d720a8263c61'
    const sessionId = 'source-session'
    const data = await sharp({ create: { width: 32, height: 16, channels: 3, background: '#ffffff' } }).png().toBuffer()
    const sha256 = createHash('sha256').update(data).digest('hex')
    const attachmentId = `sha256:${sha256}`
    const recognition: CadRestoreRecognition = { schemaVersion: 1, units: 'unknown',
      sourceFiles: [{ attachmentId, sha256, name: '图纸.png', bytes: data.length, format: 'png' }],
      pages: [{ id: '1', sourceAttachmentId: attachmentId, pageNumber: 1, kind: 'image', coordinateSpace: 'image-pixels', width: 32, height: 16 }],
      entities: [], dimensions: [] }
    const image = { pageId: '1', attachmentId, data: data.toString('base64'), bytes: data.length,
      mediaType: 'image/png', width: 32, height: 16 }
    const limits = { maxJournalBytes: 10000, maxEvents: 64, maxSourceFileBytes: 1000, maxSourceFiles: 1,
      maxPages: 4, maxEntities: 2000, maxDimensions: 2000, maxReviewChangesPerEvent: 4001, maxCoordinateMagnitude: 1e6, maxTextLength: 2000 }
    await saveCadRestoreSourceImages(root, sessionId, jobId, [image], recognition)
    await saveCadRestoreDraft(root, sessionId, jobId, { sourceEventSeq: 1, recognition }, limits)
    expect(await readCadRestoreSourceImage(root, sessionId, jobId, '1', limits)).toMatchObject({
      mediaType: 'image/png', width: 32, height: 16, data: expect.any(String),
    })
    await expect(readCadRestoreSourceImage(root, 'another-session', jobId, '1', limits)).rejects.toThrow('来源页不存在')
    await expect(saveCadRestoreSourceImages(root, sessionId, jobId, [{ ...image, attachmentId: `sha256:${'0'.repeat(64)}` }], recognition))
      .rejects.toThrow('来源记录不一致')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
