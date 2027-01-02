import { expect, it } from 'vitest'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { restoreManifest } from '../src/cad-restore-manifest.ts'
import { cadRestoreRecognitionSchema } from '../src/cad-restore-recognition.ts'

const sha256 = 'c'.repeat(64)
const attachmentId = 'sha256:' + sha256
const sourceRegion = { pageId: '2', bounds: [40, 28, 50, 40] }
const source = { pageId: '2', sourceRegion, confidence: 1 }
const dimension = { ...source, kind: 'linear', source: 'printed-dimension', unit: 'mm' }
const segment = { start: [40, 30], end: [43, 34] }

function reviewed(rotation?: 0 | 90 | 180 | 270) {
  const recognition = cadRestoreRecognitionSchema.parse({
    schemaVersion: 1, units: 'mm',
    sourceFiles: [{ attachmentId, sha256, name: 'rotated.pdf', bytes: 100, format: 'pdf' }],
    pages: [{ id: '2', sourceAttachmentId: attachmentId, pageNumber: 2, kind: 'vector-pdf',
      coordinateSpace: 'image-pixels', width: 120, height: 80,
      modelAnchor: { sourceCenter: segment.start, modelCenter: [100, 200], ...(rotation === undefined ? {} : { rotation }) },
    }],
    entities: [
      { ...source, id: 'edge', geometry: { type: 'line', ...segment } },
      { ...source, id: 'hole', geometry: { type: 'circle', center: segment.end, radius: 5 } },
      { ...source, id: 'arc', geometry: { type: 'arc', center: segment.end, radius: 2, startAngle: 15, endAngle: 75 } },
      { ...source, id: 'note', geometry: { type: 'text', insert: segment.end, value: 'A', height: 2, rotation: 30 } },
    ],
    dimensions: [
      { ...dimension, id: 'baseline', value: 6, measurement: { ...segment, angle: 0 } },
      { ...dimension, id: 'diagonal', value: 10, measurement: segment },
      { ...dimension, id: 'diameter', kind: 'diameter', value: 20, featureAssociation: { annotationTarget: 'hole' },
        measurement: { start: [43, 29], end: [43, 39], angle: 90 } },
    ],
  })
  return { recognition, entityReviews: {}, dimensionReviews: { baseline: 'accepted', diagonal: 'accepted', diameter: 'accepted' } as const }
}

it.each([{ center: [42, 34], radius: 5 }, { center: [43, 34], radius: 40 }])(
  '校准出图前阻止直径误绑到另一个孔或分度圆 %#', (circle) => {
    const review = reviewed(90)
    const hole = review.recognition.entities.find(item => item.id === 'hole')!
    Object.assign(hole.geometry, circle)
    expect(() => restoreManifest(review, 'model_calibrated', 'baseline')).toThrow('测量点与目标圆不一致')
  },
)

// The source delta (3, 4) is scaled by 2 mm/px about a non-origin model anchor.
it.each([
  { rotation: 0, center: [106, 192], base: [110, 192], matrix: [2, 0, 20, 0, -2, 260, 0, 0, 1] },
  { rotation: 90, center: [108, 206], base: [108, 210], matrix: [0, 2, 40, 2, 0, 120, 0, 0, 1] },
  { rotation: 180, center: [94, 208], base: [90, 208], matrix: [-2, 0, 180, 0, 2, 140, 0, 0, 1] },
  { rotation: 270, center: [92, 194], base: [92, 190], matrix: [0, -2, 160, -2, 0, 280, 0, 0, 1] },
] as const)('restores CAD geometry and annotation directions from a $rotation° PDF', ({ rotation, center, base, matrix }) => {
  const result = restoreManifest(reviewed(rotation), 'model_calibrated', 'baseline')
  expect(result.transforms).toEqual([{ pageId: '2', matrix }])
  expect(result.residuals.map(item => item.absoluteError)).toEqual([0, 0, 0])
  expect(result.manifest.sheet.bounds).toEqual([center[0] - 30, center[1] - 30, center[0] + 30, center[1] + 30])
  expect(result.manifest.entities[0]?.source).toMatchObject({ region: sourceRegion })
  const drawing = parseLocalDrawing(JSON.stringify(result.manifest))
  expect(drawing.entities).toMatchObject([
    { type: 'line', start: [100, 200], end: center },
    { type: 'circle', center, radius: 10 },
    { type: 'arc', center, radius: 4, start_angle: rotation - 75, end_angle: rotation - 15 },
    { type: 'text', insert: center, height: 4, rotation: rotation - 30 },
    { type: 'linear_dimension', start: [100, 200], end: center, base, angle: rotation, expected: 6 },
    { type: 'linear_dimension', base, expected: 10 },
    { type: 'diameter_dimension', center, base, angle: rotation - 90, expected: 20, targetId: 'hole' },
  ])
  expect(result.manifest.entities[5]?.angle).toBeCloseTo(rotation - 53.130102354, 8)
})

it('treats a legacy model anchor as zero rotation', () => {
  expect(restoreManifest(reviewed(), 'model_calibrated', 'baseline'))
    .toEqual(restoreManifest(reviewed(0), 'model_calibrated', 'baseline'))
})

it('keeps estimates in display coordinates even with a rotated model anchor', () => {
  const result = restoreManifest(reviewed(90), 'estimated')
  expect(result).toEqual(restoreManifest(reviewed(), 'estimated'))
  expect(result.transforms).toEqual([{ pageId: '2', matrix: [1, 0, 0, 0, -1, 80, 0, 0, 1] }])
  expect(result.manifest.entities[0]).toMatchObject({ start: [40, 50], end: [43, 46] })
  expect(result.manifest.entities[3]).toMatchObject({ insert: [43, 46], rotation: -30 })
})
