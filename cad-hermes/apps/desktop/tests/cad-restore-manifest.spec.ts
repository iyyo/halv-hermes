import { expect, it } from 'vitest'
import { restoreManifest } from '../src/cad-restore-manifest.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import type { CadRestoreRecognition } from '../src/cad-restore-recognition.ts'

const attachmentId = `sha256:${'a'.repeat(64)}`
const region = { pageId: '1', bounds: [0, 0, 100, 100] as [number, number, number, number] }
const recognition: CadRestoreRecognition = {
  schemaVersion: 1, units: 'mm',
  sourceFiles: [{ attachmentId, sha256: 'a'.repeat(64), name: '图纸.png', bytes: 100, format: 'png' }],
  pages: [{ id: '1', sourceAttachmentId: attachmentId, pageNumber: 1, kind: 'image', coordinateSpace: 'image-pixels', width: 100, height: 100 }],
  entities: [
    { id: 'line', pageId: '1', geometry: { type: 'line', start: [0, 0], end: [30, 40] }, sourceRegion: region, confidence: 0.95 },
    { id: 'arc', pageId: '1', geometry: { type: 'arc', center: [50, 50], radius: 10, startAngle: 0, endAngle: 90 }, sourceRegion: region, confidence: 0.9 },
  ],
  dimensions: [],
}

function reviewed() {
  return { recognition, dimensionReviews: { baseline: 'accepted' as const }, entityReviews: { line: 'accepted' as const } }
}

it('scales the selected baseline and flips source coordinates into CAD model space', () => {
  const review = reviewed()
  const dimension = { id: 'baseline', pageId: '1', kind: 'linear' as const, value: 80, unit: 'mm' as const,
    source: 'printed-dimension' as const, sourceRegion: region, confidence: 0.95,
    measurement: { start: [0, 0] as [number, number], end: [30, 40] as [number, number], angle: 90 } }
  review.recognition = { ...recognition, dimensions: [dimension] }
  const result = restoreManifest(review, 'model_calibrated', 'baseline')
  expect(result.manifest.entities[0]).toMatchObject({ type: 'line', start: [0, 200], end: [60, 120] })
  expect(result.manifest.entities[1]).toMatchObject({ type: 'arc', radius: 20, start_angle: -90, end_angle: -0 })
  expect(result.residuals).toEqual([{ dimensionId: 'baseline', expected: 80, actual: 80, absoluteError: 0 }])
  expect(parseLocalDrawing(JSON.stringify(result.manifest)).entities).toHaveLength(3)
})

it('refuses model calibration when a confirmed pixel baseline is missing', () => {
  expect(() => restoreManifest(reviewed(), 'model_calibrated', 'baseline')).toThrow('带原图测量两点')
})

it('preserves the explicit uncalibrated scale and excludes ignored entities', () => {
  const result = restoreManifest({ ...reviewed(), entityReviews: { arc: 'ignored' } }, 'estimated')
  expect(result.manifest.entities).toHaveLength(1)
  expect(result.manifest.entities[0]).toMatchObject({ start: [0, 100], end: [30, 60] })
  expect(result.summary).toContain('每像素对应 1 mm')
  expect(result.summary).toContain('模型实际尺寸未校准')
})

it('reuses spline and semantic feature-control-frame drawing capabilities', () => {
  const source: CadRestoreRecognition = { ...recognition, entities: [
    { id: 'spline', pageId: '1', sourceRegion: region, confidence: 0.9,
      geometry: { type: 'spline', points: [[0, 0], [20, 40], [40, 20]] } },
    { id: 'frame', pageId: '1', sourceRegion: region, confidence: 0.9,
      geometry: { type: 'feature_control_frame', insert: [20, 10], height: 4, cells: [
        { symbol: 'symmetry', width: 5 }, { value: '0.1', width: 6 }, { datum: 'A', width: 4 },
      ] } },
  ] }
  const result = restoreManifest({ ...reviewed(), recognition: source }, 'estimated')
  const drawing = parseLocalDrawing(JSON.stringify(result.manifest))
  expect(drawing.entities[0]).toMatchObject({ type: 'spline', points: [[0, 100], [20, 60], [40, 80]] })
  expect(drawing.entities[1]).toMatchObject({ type: 'feature_control_frame', insert: [20, 86], cells: [{ symbol: 'symmetry' }, {}, { datum: 'A' }] })
})

it('rejects contradictory accepted dimension constraints', () => {
  const dimension = { id: 'baseline', pageId: '1', kind: 'linear' as const, value: 80, unit: 'mm' as const,
    source: 'printed-dimension' as const, sourceRegion: region, confidence: 0.95,
    measurement: { start: [0, 0] as [number, number], end: [30, 40] as [number, number], angle: 90 } }
  const review = { recognition: { ...recognition, dimensions: [dimension, { ...dimension, id: 'conflict', value: 100 }] },
    dimensionReviews: { baseline: 'accepted' as const, conflict: 'accepted' as const }, entityReviews: {} }
  expect(() => restoreManifest(review, 'model_calibrated', 'baseline')).toThrow('比例冲突')
})

it('keeps multiple page borders within the explicit combined source-page sheet', () => {
  const source: CadRestoreRecognition = { ...recognition, pages: [1, 2].map(number => ({
    id: String(number), sourceAttachmentId: attachmentId, pageNumber: number, kind: 'raster-pdf',
    coordinateSpace: 'image-pixels', width: 300, height: 200,
  })), sourceFiles: [{ ...recognition.sourceFiles[0]!, format: 'pdf' }], entities: [1, 2].map(number => ({
    id: `border-${number}`, pageId: String(number), confidence: 1,
    sourceRegion: { pageId: String(number), bounds: [0, 0, 300, 200] },
    geometry: { type: 'polyline', points: [[0, 0], [300, 0], [300, 200], [0, 200]], closed: true },
  })) }
  const output = restoreManifest({ recognition: source, dimensionReviews: {}, entityReviews: {} }, 'estimated')
  expect(output.manifest.sheet.bounds).toEqual([0, 0, 620, 200])
  expect(parseLocalDrawing(JSON.stringify(output.manifest)).entities).toHaveLength(2)
})
