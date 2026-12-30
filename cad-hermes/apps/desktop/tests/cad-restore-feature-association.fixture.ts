import type { CadRestoreRecognition } from '../src/cad-restore-recognition.ts'

const attachmentId = `sha256:${'b'.repeat(64)}`
const region = { pageId: 'q944f-page', bounds: [100, 80, 220, 180] as [number, number, number, number] }

/** Small semantic sample extracted from the Q944F DN80 connection-end review. */
export const q944fRecognition: CadRestoreRecognition = {
  schemaVersion: 1,
  units: 'mm',
  sourceFiles: [{ attachmentId, sha256: 'b'.repeat(64), name: 'Q944F-40C DN80总装图.pdf', bytes: 100, format: 'pdf' }],
  pages: [{ id: 'q944f-page', sourceAttachmentId: attachmentId, pageNumber: 1, kind: 'raster-pdf',
    coordinateSpace: 'image-pixels', width: 1200, height: 800 }],
  entities: [
    { id: 'connection-end-a', pageId: 'q944f-page', geometry: { type: 'circle', center: [340, 310], radius: 140 },
      sourceRegion: region, confidence: .96, featureAssociation: { view: 'end', featureGroup: 'connection-end-A', evidenceType: 'geometry' } },
    { id: 'hole-pattern-a', pageId: 'q944f-page', geometry: { type: 'circle', center: [340, 310], radius: 112 },
      sourceRegion: region, confidence: .89, featureAssociation: { view: 'end', featureGroup: 'connection-end-A', projectionSource: 'front-view', evidenceType: 'geometry', needsConfirmation: true } },
    { id: 'hole-callout-a', pageId: 'q944f-page', geometry: { type: 'text', insert: [470, 180], value: '8-Ø18', height: 8, rotation: 0 },
      sourceRegion: region, confidence: .84, featureAssociation: { view: 'front', featureGroup: 'connection-end-A', annotationTarget: 'hole-pattern-a', evidenceType: 'printed-dimension', needsConfirmation: true } },
  ],
  dimensions: [
    { id: 'pcd-a', pageId: 'q944f-page', kind: 'diameter', value: 160, unit: 'mm', source: 'printed-dimension',
      sourceRegion: region, confidence: .91, measurement: { start: [228, 310], end: [452, 310], angle: 0 },
      featureAssociation: { view: 'end', featureGroup: 'connection-end-A', annotationTarget: 'hole-pattern-a', projectionSource: 'front-view',
        evidenceType: 'printed-dimension', ambiguity: '需确认 Ø160 是否属于连接端 A 的孔组', needsConfirmation: true } },
    { id: 'hole-diameter-a', pageId: 'q944f-page', kind: 'diameter', value: 18, unit: 'mm', source: 'printed-dimension',
      sourceRegion: region, confidence: .93, measurement: { start: [330, 310], end: [348, 310], angle: 0 },
      featureAssociation: { view: 'end', featureGroup: 'connection-end-A', annotationTarget: 'hole-pattern-a', evidenceType: 'printed-dimension', needsConfirmation: true } },
  ],
}

export const q944fInput = { sourceEventSeq: 10, recognition: q944fRecognition }

export const restoreLimits = {
  maxJournalBytes: 4 * 1024 * 1024, maxEvents: 64, maxSourceFileBytes: 1000, maxSourceFiles: 1,
  maxPages: 4, maxEntities: 2000, maxDimensions: 2000, maxReviewChangesPerEvent: 4001,
  maxCoordinateMagnitude: 1e6, maxTextLength: 2000,
}
