import { expect, it } from 'vitest'
import { connectionGeometry } from '../src/cad-precision-contract.ts'
import { connectionGeometryToRecognition } from '../src/cad-connection-recognition.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { restoreManifest } from '../src/cad-restore-manifest.ts'
import { cadRestoreRecognitionSchema } from '../src/cad-restore-recognition.ts'

const attachmentId = `sha256:${'c'.repeat(64)}`
const sourceFile = { attachmentId, sha256: 'c'.repeat(64), name: 'Q944F-40C DN80小样图.pdf', bytes: 100, format: 'pdf' as const }
const page = { id: 'q944f-page', sourceAttachmentId: attachmentId, pageNumber: 1, kind: 'vector-pdf' as const,
  coordinateSpace: 'pdf-points' as const, width: 595.276, height: 841.89 }
const segments = [
  ['14AD', [330, 211], [332, 211]], ['14AE', [332, 211], [332, 245]], ['14AF', [332, 245], [356, 245]],
  ['14B0', [356, 245], [356, 45]], ['14B1', [356, 45], [332, 45]], ['14B2', [332, 45], [332, 79]],
  ['14B3', [332, 79], [330, 79]], ['14B4', [330, 79], [330, 211]], ['14B5', [610, 211], [608, 211]],
  ['14B6', [608, 211], [608, 245]], ['14B7', [608, 245], [584, 245]], ['14B8', [584, 245], [584, 45]],
  ['14B9', [584, 45], [608, 45]], ['14BA', [608, 45], [608, 79]], ['14BB', [608, 79], [610, 79]],
  ['14BC', [610, 79], [610, 211]], ['14BF', [404, 285], [536, 285]],
].map(([handle, start, end]) => ({ handle, start, end }))

const evidence = connectionGeometry.parse({
  version: 1, units: 'mm', sourceLayer: 'CONNECTION_GEOMETRY_MM', confidence: .99,
  connectionEnd: {
    id: 'connection-end-A', view: 'end', center: [130, 145], bounds: [30, 45, 230, 245],
    outer: { handle: '14A0', diameter: 200 }, bore: { handle: '14A1', diameter: 132 },
    pitch: { handle: '14A2', diameter: 160, source: 'geometry' }, holeDiameter: 18, holeCount: 8,
    holes: [22.5, 67.5, 112.5, 157.5, 202.5, 247.5, 292.5, 337.5].map((angleDegrees, index) => {
      const radians = angleDegrees * Math.PI / 180
      return { handle: (0x14a3 + index).toString(16), center: [130 + 80 * Math.cos(radians), 145 + 80 * Math.sin(radians)],
        radius: 9, angleDegrees }
    }),
    entityHandles: ['14A0', '14A1', '14A2', ...Array.from({ length: 8 }, (_, index) => (0x14a3 + index).toString(16))],
  },
  sectionView: { id: 'section-view', view: 'section', layer: 'CONNECTION_GEOMETRY_MM', handles: segments.map(item => item.handle),
    segments, bounds: [330, 45, 610, 285] },
  projectionCandidates: [{ sourceView: 'connection-end-A', targetView: 'section-view', relation: 'orthographic', axis: 'x',
    evidence: { sourceHandles: ['14A0', '14A2'], targetHandles: segments.map(item => item.handle) }, needsConfirmation: true, reason: '待核对' }],
  dimensions: [
    { name: 'D', value: 200, handles: ['14A0'] }, { name: 'D1', value: 160, handles: ['14A2'] },
    { name: 'D2', value: 132, handles: ['14A1'] }, { name: 'holeDiameter', value: 18, handles: ['14A3'] },
    { name: 'holeCount', value: 8, handles: ['14A3'] },
  ], tableChecks: [],
})

it('turns Q944F connection evidence into editable recognition and a calibrated drawing manifest', () => {
  const recognition = cadRestoreRecognitionSchema.parse(connectionGeometryToRecognition(evidence, {
    sourceFile, page, coordinateScale: .9,
  }))
  expect(recognition.entities.filter(item => item.geometry.type === 'circle')).toHaveLength(11)
  expect(recognition.entities.filter(item => item.geometry.type === 'line')).toHaveLength(17)
  expect(recognition.entities.find(item => item.id === 'hole-pattern-a')?.layer).toBe('CONNECTION_NOTES')
  expect(recognition.dimensions.map(item => item.id)).toEqual(['outer-diameter-a', 'bore-diameter-a', 'pcd-a', 'hole-diameter-a'])
  expect(recognition.dimensions.find(item => item.id === 'pcd-a')?.featureAssociation).toMatchObject({ annotationTarget: 'hole-pattern-a' })

  const confirmed = {
    ...recognition,
    entities: recognition.entities.map(item => item.featureAssociation
      ? { ...item, featureAssociation: { ...item.featureAssociation, needsConfirmation: false } } : item),
    dimensions: recognition.dimensions.map(item => ({ ...item,
      featureAssociation: { ...item.featureAssociation, needsConfirmation: false } })),
  }
  const result = restoreManifest({ recognition: confirmed, entityReviews: Object.fromEntries(confirmed.entities.map(item => [item.id, 'accepted'])),
    dimensionReviews: Object.fromEntries(confirmed.dimensions.map(item => [item.id, 'accepted'])) }, 'model_calibrated', 'outer-diameter-a')
  const drawing = parseLocalDrawing(JSON.stringify(result.manifest))
  const circles = drawing.entities.filter(item => item.type === 'circle')
  expect(circles.filter(item => item.radius === 100)).toHaveLength(1)
  expect(circles.filter(item => item.radius === 9)).toHaveLength(8)
  expect(drawing.entities.filter(item => item.type === 'line')).toHaveLength(17)
  expect(drawing.entities.filter(item => item.type === 'diameter_dimension')).toHaveLength(4)
})

it('maps calibrated connection geometry to the PDF anchor and keeps annotation scale aligned', () => {
  const recognition = cadRestoreRecognitionSchema.parse(connectionGeometryToRecognition({
    ...evidence,
    pageAnchor: {
      page: 1, modelCenter: [130, 145], pdfCenter: [333.84, 653.49], pointsPerUnit: 0.5028,
      confidence: .99, method: 'vector-concentric-circles',
    },
  }, {
    sourceFile, page: { ...page, width: 1200, height: 1600 }, pdfPageSize: { width: 595.276, height: 841.89 },
  }))

  const outer = recognition.entities.find(item => item.id === 'connection-end-A-outer')
  const label = recognition.entities.find(item => item.id === 'outer-callout-a')
  expect(outer?.geometry).toMatchObject({ center: [634.458183373, 358.051526922], radius: 95.556426612 })
  expect(label?.geometry).toMatchObject({ insert: [538.901756762, 472.719238855], height: 4.777821331 })
  expect(recognition.dimensions.find(item => item.id === 'outer-diameter-a')?.measurement).toMatchObject({
    start: [538.901756762, 358.051526922], end: [730.014609985, 358.051526922],
  })

  const accepted = {
    ...recognition,
    entities: recognition.entities.map(item => ({ ...item, featureAssociation: item.featureAssociation
      ? { ...item.featureAssociation, needsConfirmation: false } : undefined })),
    dimensions: recognition.dimensions.map(item => ({ ...item,
      featureAssociation: { ...item.featureAssociation, needsConfirmation: false } })),
  }
  const result = restoreManifest({ recognition: accepted,
    entityReviews: Object.fromEntries(accepted.entities.map(item => [item.id, 'accepted'])),
    dimensionReviews: Object.fromEntries(accepted.dimensions.map(item => [item.id, 'accepted'])),
  }, 'model_calibrated', 'outer-diameter-a')
  const drawing = parseLocalDrawing(JSON.stringify(result.manifest))
  const restored = drawing.entities.find(item => item.id === 'connection-end-A-outer')
  expect(restored?.type).toBe('circle')
  if (restored?.type === 'circle') {
    expect(restored.center[0]).toBeCloseTo(130, 9)
    expect(restored.center[1]).toBeCloseTo(145, 9)
    expect(restored.radius).toBeCloseTo(100, 8)
  }
  expect(result.manifest.sheet.bounds[2]).toBeLessThan(800)
})

it('maps section geometry with its independent PDF transform', () => {
  const transform = [1, 0, 0, 1, -320, -35] as const
  const reviewed = connectionGeometry.parse({
    ...evidence,
    pageAnchor: {
      page: 1, modelCenter: [130, 145], pdfCenter: [333.84, 653.49], pointsPerUnit: 0.5028,
      confidence: .99, method: 'vector-concentric-circles',
    },
    sectionView: { ...evidence.sectionView, segments: [{ handle: '14AD', start: [330, 45], end: [340, 45] }] },
    pdfSectionEvidence: {
      page: 1, method: 'vector-section-binding', segmentCount: 1, contourCount: 0,
      segments: [], closedContours: [], bindings: [], viewPartitions: [{
        id: 'section-view', role: 'section', bounds: [10, 10, 30, 30], segmentIndices: [0], contourIndices: [],
        confidence: .8, needsConfirmation: true, status: 'located', reason: '已建立剖面变换',
        coordinateTransform: transform, evidenceFingerprint: 'f'.repeat(64),
      }],
    },
  })
  const recognition = cadRestoreRecognitionSchema.parse(connectionGeometryToRecognition(reviewed, {
    sourceFile, page: { ...page, width: 1200, height: 1600 }, pdfPageSize: { width: 595.276, height: 841.89 },
  }))
  const line = recognition.entities.find(item => item.id === 'section-view-14AD')
  const imageScale = Math.min(1200 / 595.276, 1600 / 841.89)
  expect(line?.geometry.type).toBe('line')
  if (line?.geometry.type === 'line') {
    expect(line.geometry.start[0]).toBeCloseTo(10 * imageScale, 9)
    expect(line.geometry.start[1]).toBeCloseTo(1600 - 10 * imageScale, 9)
    expect(line.geometry.end[0]).toBeCloseTo(20 * imageScale, 9)
    expect(line.geometry.end[1]).toBeCloseTo(1600 - 10 * imageScale, 9)
  }
})

it('uses same-revision PDF vectors as a reviewable draft when the source DWG lacks a main section', () => {
  const reviewed = connectionGeometry.parse({
    ...evidence,
    pdfSectionEvidence: {
      page: 1, method: 'vector-section-binding', segmentCount: 2, contourCount: 1,
      segments: [
        { start: [100, 100], end: [150, 100], length: 50, directionDegrees: 0 },
        { start: [150, 100], end: [150, 130], length: 30, directionDegrees: 90 },
      ],
      closedContours: [{ points: [[100, 100], [150, 100], [150, 130], [100, 100]],
        bounds: [100, 100, 150, 130], area: 750, closed: true }],
      bindings: [],
      viewPartitions: [
        { id: 'section-view', role: 'section', bounds: [90, 90, 160, 140], segmentIndices: [0, 1], contourIndices: [0],
          confidence: .7, needsConfirmation: true, status: 'located', reason: '剖面矢量候选',
          coordinateTransform: [1, 0, 0, 1, 0, 0], evidenceFingerprint: '1'.repeat(64) },
        { id: 'front-view', role: 'front-view', bounds: [90, 90, 160, 140], segmentIndices: [], contourIndices: [],
          confidence: .1, needsConfirmation: true, status: 'unresolved', reason: '缺少独立主视证据。', evidenceFingerprint: '2'.repeat(64) },
      ],
    },
  })
  const recognition = cadRestoreRecognitionSchema.parse(connectionGeometryToRecognition(reviewed, {
    sourceFile, page,
  }))
  expect(recognition.entities.filter(item => item.id.startsWith('pdf-section-trace-'))).toHaveLength(2)
  expect(recognition.entities.find(item => item.id === 'pdf-section-trace-1')).toMatchObject({
    layer: 'PDF_SECTION_TRACE', featureAssociation: { featureGroup: 'pdf-vector-trace', needsConfirmation: true },
  })
  expect(recognition.entities.find(item => item.id === 'pdf-section-contour-1')?.geometry.type).toBe('polyline')
  expect(recognition.entities.filter(item => item.id.startsWith('section-view-'))).toHaveLength(0)
})

it('does not project section geometry through the end-view transform when section coordinates are missing', () => {
  const reviewed = connectionGeometry.parse({
    ...evidence,
    pdfSectionEvidence: {
      page: 1, method: 'vector-section-binding', segmentCount: 1, contourCount: 0,
      segments: [{ start: [100, 100], end: [150, 100], length: 50, directionDegrees: 0 }],
      closedContours: [], bindings: [],
      viewPartitions: [{ id: 'section-view', role: 'section', bounds: [90, 90, 160, 110],
        segmentIndices: [0], contourIndices: [], confidence: .4, needsConfirmation: true,
        status: 'unresolved', reason: '缺少独立剖面坐标依据。', evidenceFingerprint: '3'.repeat(64) }],
    },
  })
  const recognition = cadRestoreRecognitionSchema.parse(connectionGeometryToRecognition(reviewed, {
    sourceFile, page,
  }))
  expect(recognition.entities.filter(item => item.id.startsWith('section-view-'))).toHaveLength(0)
  expect(recognition.entities.filter(item => item.id.startsWith('pdf-section-trace-'))).toHaveLength(1)
})

it('accepts PDF section candidates while keeping every binding pending confirmation', () => {
  const parsed = connectionGeometry.parse({
    ...evidence,
    pdfSectionEvidence: {
      page: 1, method: 'vector-section-binding', segmentCount: 1, contourCount: 1,
      segments: [{ start: [100, 100], end: [150, 100], length: 50, directionDegrees: 0 }],
      closedContours: [{ points: [[100, 100], [150, 100], [150, 130], [100, 130], [100, 100]],
        bounds: [100, 100, 150, 130], area: 1500, closed: true }],
      bindings: [{ handle: '14AD', candidateIndices: [0], status: 'matched', confidence: .99,
        needsConfirmation: true, evidenceFingerprint: 'd'.repeat(64) }],
    },
  })
  expect(parsed.pdfSectionEvidence?.bindings[0]).toMatchObject({ status: 'matched', needsConfirmation: true })
})

it('keeps closed section regions as polylines and requires both region and view confirmation', () => {
  const regionHandles = segments.slice(0, 8).map(item => item.handle)
  const region = {
    id: 'section-region-14AD', handles: regionHandles,
    points: [[330, 45], [356, 45], [356, 245], [330, 245], [330, 45]],
    bounds: [330, 45, 356, 245], area: 5200, kind: 'material' as const, needsConfirmation: true,
  }
  const candidate = { ...evidence.projectionCandidates[0], id: 'connection-end-A->section-view:x',
    evidenceFingerprint: 'e'.repeat(64) }
  const reviewed = connectionGeometry.parse({
    ...evidence, sectionView: { ...evidence.sectionView, regions: [region] }, projectionCandidates: [candidate],
    pdfSectionEvidence: {
      page: 1, method: 'vector-section-binding' as const, segmentCount: 0, contourCount: 1, segments: [],
      closedContours: [{ points: region.points, bounds: region.bounds, area: region.area, closed: true as const }], bindings: [],
      regionBindings: [{ regionId: region.id, candidateIndices: [0], status: 'matched' as const, confidence: .99,
        needsConfirmation: true, evidenceFingerprint: 'd'.repeat(64) }],
    },
  })
  const recognition = cadRestoreRecognitionSchema.parse(connectionGeometryToRecognition(reviewed, {
    sourceFile, page, coordinateScale: .9,
    projectionDecisions: [{ id: candidate.id, evidenceFingerprint: candidate.evidenceFingerprint, status: 'accepted' }],
    sectionRegionDecisions: [{ regionId: region.id, evidenceFingerprint: 'd'.repeat(64), status: 'accepted' }],
  }))
  expect(recognition.entities.filter(item => item.geometry.type === 'polyline')).toHaveLength(1)
  expect(recognition.entities.filter(item => item.geometry.type === 'hatch')).toHaveLength(1)
  expect(recognition.entities.filter(item => item.id.startsWith('section-view-'))).toHaveLength(9)
  expect(recognition.entities.find(item => item.id === 'section-region-section-region-14AD')?.featureAssociation)
    .toMatchObject({ evidenceType: 'user-confirmed' })
  expect(recognition.entities.find(item => item.id === 'section-region-section-region-14AD')?.featureAssociation)
    .not.toHaveProperty('needsConfirmation')
  const manifest = restoreManifest({ recognition, entityReviews: {}, dimensionReviews: {} }, 'estimated').manifest
  const drawing = parseLocalDrawing(JSON.stringify(manifest))
  expect(drawing.entities.filter(item => item.type === 'hatch')).toHaveLength(1)
})

it.each(['shaft', 'fastener', 'adjacent-part'] as const)('keeps confirmed %s as unfilled section polylines', (category) => {
  const region = {
    id: 'section-region-14AD', handles: segments.slice(0, 8).map(item => item.handle),
    points: [[330, 45], [356, 45], [356, 245], [330, 245], [330, 45]],
    bounds: [330, 45, 356, 245] as [number, number, number, number], area: 5200,
    kind: 'material' as const, category, needsConfirmation: true,
  }
  const candidate = { ...evidence.projectionCandidates[0], id: 'connection-end-A->section-view:x',
    evidenceFingerprint: 'f'.repeat(64) }
  const reviewed = connectionGeometry.parse({
    ...evidence, sectionView: { ...evidence.sectionView, regions: [region] }, projectionCandidates: [candidate],
    pdfSectionEvidence: {
      page: 1, method: 'vector-section-binding' as const, segmentCount: 0, contourCount: 1,
      segments: [], closedContours: [{ points: region.points, bounds: region.bounds, area: region.area, closed: true as const }],
      bindings: [], regionBindings: [{ regionId: region.id, candidateIndices: [0], status: 'matched' as const,
        confidence: .99, needsConfirmation: true, evidenceFingerprint: 'a'.repeat(64), category }],
    },
  })
  const recognition = cadRestoreRecognitionSchema.parse(connectionGeometryToRecognition(reviewed, {
    sourceFile, page, coordinateScale: .9,
    projectionDecisions: [{ id: candidate.id, evidenceFingerprint: candidate.evidenceFingerprint, status: 'accepted' }],
    sectionRegionDecisions: [{ regionId: region.id, evidenceFingerprint: 'a'.repeat(64), status: 'accepted', category }],
  }))
  expect(recognition.entities.filter(item => item.geometry.type === 'hatch')).toHaveLength(0)
  expect(recognition.entities.find(item => item.id === 'section-region-section-region-14AD')?.featureAssociation)
    .toMatchObject({ category, evidenceType: 'user-confirmed' })
})
