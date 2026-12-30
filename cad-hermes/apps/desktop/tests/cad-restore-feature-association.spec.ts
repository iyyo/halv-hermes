import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { CadRestoreController } from '../src/cad-restore-controller.ts'
import { CadRestoreGeneration } from '../src/cad-restore-generation.ts'
import { restoreManifest } from '../src/cad-restore-manifest.ts'
import { saveCadRestoreDraft, readCadRestoreDraft } from '../src/cad-restore-recognition-journal.ts'
import { q944fInput, q944fRecognition, restoreLimits } from './cad-restore-feature-association.fixture.ts'

const jobId = '3ab08a91-cd33-483e-a768-d720a8263c61'
const sessionId = 'q944f-association-session'
let root: string

beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'halv-restore-association-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

it('keeps Q944F hole-group semantics in the generated editable manifest', () => {
  const result = restoreManifest({ recognition: q944fRecognition,
    dimensionReviews: Object.fromEntries(q944fRecognition.dimensions.map(item => [item.id, 'accepted'])), entityReviews: {} }, 'estimated')
  const drawing = parseLocalDrawing(JSON.stringify(result.manifest))
  expect(drawing.drawing_id).toBeUndefined()
  expect(drawing.entities.find(item => item.id === 'hole-pattern-a')?.source).toMatchObject({
    featureAssociation: { featureGroup: 'connection-end-A', projectionSource: 'front-view' },
  })
  expect(drawing.entities.find(item => item.id === 'hole-callout-a')?.source).toMatchObject({
    featureAssociation: { annotationTarget: 'hole-pattern-a', needsConfirmation: true },
  })
})

it('emits reviewed diameter dimensions as editable Ø callouts linked to the hole group', () => {
  const result = restoreManifest({ recognition: q944fRecognition,
    dimensionReviews: Object.fromEntries(q944fRecognition.dimensions.map(item => [item.id, 'accepted'])), entityReviews: {} }, 'estimated')
  const drawing = parseLocalDrawing(JSON.stringify(result.manifest))
  expect(drawing.entities.find(item => item.id === 'pcd-a')).toMatchObject({
    type: 'diameter_dimension', targetId: 'hole-pattern-a', center: [340, 490],
  })
  expect(drawing.entities.find(item => item.id === 'hole-diameter-a')).toMatchObject({
    type: 'diameter_dimension', targetId: 'hole-pattern-a', center: [339, 490],
  })
})

it('rejects a reviewed diameter without a same-page circle or hole-group target', () => {
  const recognition = structuredClone(q944fRecognition)
  const dimension = recognition.dimensions.find(item => item.id === 'pcd-a')
  if (!dimension) throw new Error('missing diameter fixture')
  delete dimension.featureAssociation
  const review = {
    recognition,
    dimensionReviews: Object.fromEntries(recognition.dimensions.map(item => [item.id, 'accepted' as const])),
    entityReviews: Object.fromEntries(recognition.entities.map(item => [item.id, 'accepted' as const])),
  }
  expect(() => restoreManifest(review, 'estimated')).toThrow('缺少目标圆或孔组图元')
})

it('blocks calibrated generation while a connection-end association is unresolved', () => {
  const review = {
    recognition: q944fRecognition,
    dimensionReviews: Object.fromEntries(q944fRecognition.dimensions.map(item => [item.id, 'accepted' as const])),
    entityReviews: Object.fromEntries(q944fRecognition.entities.map(item => [item.id, 'accepted' as const])),
  }
  expect(() => restoreManifest(review, 'model_calibrated', 'pcd-a')).toThrow('特征关联待确认')
  expect(restoreManifest(review, 'estimated').summary).toContain('待确认特征关联')
})

it('persists reviewed connection-end associations and rejects duplicate association edits', async () => {
  await saveCadRestoreDraft(root, sessionId, jobId, q944fInput, restoreLimits)
  const generation = new CadRestoreGeneration(join(root, 'execution'), vi.fn(), vi.fn())
  const controller = new CadRestoreController(root, restoreLimits, generation, vi.fn())
  const featureAssociations = [{ itemType: 'dimension' as const, itemId: 'pcd-a', association: {
    view: 'end' as const, featureGroup: 'connection-end-A', annotationTarget: 'hole-pattern-a', projectionSource: 'front-view',
    evidenceType: 'user-confirmed' as const, ambiguity: undefined, needsConfirmation: false,
  } }]
  await controller.handle({ action: 'restore-review', sessionId, jobId, revision: 1, units: 'mm',
    dimensions: q944fRecognition.dimensions.map(item => ({ id: item.id, value: item.value, unit: item.unit, accepted: true })),
    entityReviews: Object.fromEntries(q944fRecognition.entities.map(item => [item.id, 'accepted'])), featureAssociations })
  const draft = await readCadRestoreDraft(root, sessionId, jobId, restoreLimits)
  expect(draft?.snapshot.recognition.dimensions.find(item => item.id === 'pcd-a')?.featureAssociation)
    .toEqual(featureAssociations[0]?.association)
  await expect(controller.handle({ action: 'restore-review', sessionId, jobId, revision: 2, units: 'mm', dimensions: [],
    featureAssociations: [featureAssociations[0]!, featureAssociations[0]!] })).rejects.toThrow('特征关联对象重复')
})
