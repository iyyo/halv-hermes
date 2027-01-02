import { expect, it } from 'vitest'
import { connectionGeometryToRecognition, type CadConnectionRecognitionSource } from '../src/cad-connection-recognition.ts'
import { connectionGeometry } from '../src/cad-precision-contract.ts'
import { cadRestoreRecognitionSchema } from '../src/cad-restore-recognition.ts'

type Point = [number, number]
const sha256 = 'c'.repeat(64)
const attachmentId = 'sha256:' + sha256
const source: CadConnectionRecognitionSource = {
  sourceFile: { attachmentId, sha256, name: 'connection.pdf', bytes: 1024, format: 'pdf' },
  page: { id: 'sheet-2', sourceAttachmentId: attachmentId, pageNumber: 2, kind: 'vector-pdf',
    coordinateSpace: 'image-pixels', width: 1600, height: 800 },
  pdfPageSize: { width: 800, height: 400 },
}

const left: Point[] = [[330, 211], [332, 211], [332, 245], [356, 245], [356, 45],
  [332, 45], [332, 79], [330, 79], [330, 211]]
const right: Point[] = left.map(([x, y]) => [940 - x, y])
const regions = [left, right].map((points, side) => ({
  id: side === 0 ? 'left' : 'right', points, bounds: side === 0 ? [330, 45, 356, 245] : [584, 45, 610, 245],
  handles: points.slice(1).map((_, index) => (0x14ad + side * 8 + index).toString(16).toUpperCase()),
  area: 24 * 200 + 2 * 132, kind: 'material', category: 'material', needsConfirmation: true,
}))
const segments = regions.flatMap(({ handles, points }) => handles.map((handle, index) => ({
  handle, start: points[index]!, end: points[index + 1]!,
})))
segments.push({ handle: '14BF', start: [404, 285], end: [536, 285] })
const handles = segments.map(segment => segment.handle)

// 留出 PDF 取整误差，确保识别稿采用配准后的 CAD 坐标。
function pdfPoint([x, y]: Point): Point {
  return [x + 40.02, y + 15]
}

function imagePoint([x, y]: Point): Point {
  return [2 * (x + 40), 800 - 2 * (y + 15)]
}

const pdfSegments = segments.map(({ start, end }) => ({
  start: pdfPoint(start), end: pdfPoint(end), length: Math.hypot(end[0] - start[0], end[1] - start[1]),
  directionDegrees: start[0] === end[0] ? 90 : 0,
}))
const closedContours = regions.map(({ points, area }) => {
  const projected = points.map(pdfPoint)
  const xs = projected.map(point => point[0])
  return { points: projected, bounds: [Math.min(...xs), 60, Math.max(...xs), 260], area, closed: true }
})
function match(index: number) {
  return { status: 'matched', candidateIndices: [index], confidence: 0.99, needsConfirmation: true }
}
const bindings = handles.map((handle, index) => ({
  ...match(index), handle, evidenceFingerprint: handle.toLowerCase().padStart(64, '0'),
}))
const regionBindings = regions.map(({ id, category }, index) => ({
  ...match(index), regionId: id, category, evidenceFingerprint: String(index + 1).repeat(64),
}))
const projection = { id: 'connection-end-A->section-view:x', evidenceFingerprint: 'e'.repeat(64) }
const holes = Array.from({ length: 8 }, (_, index) => {
  const angleDegrees = 22.5 + index * 45
  const radians = angleDegrees * Math.PI / 180
  return { handle: (0x14a3 + index).toString(16), angleDegrees, radius: 9,
    center: [130 + 80 * Math.cos(radians), 145 + 80 * Math.sin(radians)] }
})
const holeHandles = holes.map(hole => hole.handle)
const evidence = connectionGeometry.parse({
  version: 1, units: 'mm', sourceLayer: 'END', confidence: 0.99,
  connectionEnd: {
    id: 'connection-end-A', view: 'end', center: [130, 145], bounds: [30, 45, 230, 245],
    outer: { handle: '14A0', diameter: 200 }, bore: { handle: '14A1', diameter: 132 },
    pitch: { handle: '14A2', diameter: 160, source: 'geometry' }, holeDiameter: 18, holeCount: 8,
    holes, entityHandles: ['14A0', '14A1', '14A2', ...holeHandles],
  },
  dimensions: [
    { name: 'D', value: 200, handles: ['14A0'] }, { name: 'D1', value: 160, handles: ['14A2'] },
    { name: 'D2', value: 132, handles: ['14A1'] }, { name: 'holeDiameter', value: 18, handles: holeHandles },
    { name: 'holeCount', value: 8, handles: holeHandles },
  ],
  tableChecks: [],
  pageAnchor: { method: 'vector-hole-pattern', page: 2, modelCenter: [130, 145], pdfCenter: [150, 160],
    pointsPerUnit: 1, confidence: 0.99, boundsRatio: [50 / 800, 60 / 400, 250 / 800, 260 / 400] },
  sectionView: { id: 'section-view', view: 'section', layer: 'CAD_PROFILE', handles, segments, regions,
    bounds: [330, 45, 610, 285] },
  projectionCandidates: [{ ...projection, sourceView: 'connection-end-A', targetView: 'section-view',
    relation: 'orthographic', axis: 'x', evidence: { sourceHandles: ['14A0', '14A1'], targetHandles: handles },
    needsConfirmation: true, reason: '两端侧视轮廓待核对' }],
  pdfSectionEvidence: {
    page: 2, method: 'vector-section-binding', previewBounds: [0.46, 0.14, 0.82, 0.76],
    segmentCount: 17, contourCount: 2, segments: pdfSegments, closedContours, bindings, regionBindings,
    viewPartitions: [
      { id: 'section-view', role: 'section', bounds: [368, 56, 656, 304], segmentIndices: segments.map((_, i) => i),
        contourIndices: [0, 1], coordinateTransform: [1, 0, 0, 1, 40, 15], status: 'located', confidence: 0.99,
        needsConfirmation: true, reason: '侧视轮廓已配准', evidenceFingerprint: 'a'.repeat(64) },
      { id: 'front-view', role: 'front-view', bounds: [368, 56, 656, 304], segmentIndices: [], contourIndices: [],
        status: 'unresolved', confidence: 0.12, needsConfirmation: true, reason: '缺少独立主视证据',
        evidenceFingerprint: 'b'.repeat(64) },
    ],
  },
})

function recognize(input: CadConnectionRecognitionSource) {
  const { entities } = cadRestoreRecognitionSchema.parse(connectionGeometryToRecognition(evidence, input))
  expect(entities.filter(item => item.layer === 'PDF_SECTION_TRACE')).toHaveLength(0)
  return entities
}

it('同页侧视已配准时，即使主视未定位也保留 17 个 CAD 句柄、坐标和待确认状态', () => {
  const entities = recognize(source)
  const lines = entities.filter(item => item.geometry.type === 'line')
  expect(lines).toHaveLength(17)
  for (const { handle, start, end } of segments) {
    expect(lines.find(item => item.id === 'section-view-' + handle)).toMatchObject({
      pageId: 'sheet-2', layer: 'CAD_PROFILE', geometry: { start: imagePoint(start), end: imagePoint(end) },
      featureAssociation: { view: 'section', featureGroup: 'section-view', evidenceType: 'projection',
        projectionSource: 'connection-end-A', needsConfirmation: true },
    })
  }
  expect(entities.filter(item => item.geometry.type === 'polyline' || item.geometry.type === 'hatch')).toHaveLength(0)
})

it('保留独立线与左侧区域的确认决定，仅用已确认轮廓替代该区域的 8 条边', () => {
  const entities = recognize({
    ...source,
    projectionDecisions: [{ ...projection, status: 'accepted' }],
    sectionBindingDecisions: [{ handle: '14BF', evidenceFingerprint: bindings[16]!.evidenceFingerprint,
      status: 'accepted', candidateIndex: 16 }],
    sectionRegionDecisions: [{ regionId: 'left', evidenceFingerprint: regionBindings[0]!.evidenceFingerprint,
      status: 'accepted', category: 'material', candidateIndex: 0 }],
  })
  const lines = entities.filter(item => item.geometry.type === 'line')
  expect(lines.map(item => item.id).sort()).toEqual(handles.slice(8).map(handle => 'section-view-' + handle).sort())
  const confirmed = lines.find(item => item.id === 'section-view-14BF')
  expect(confirmed).toMatchObject({
    geometry: { start: [888, 200], end: [1152, 200] },
    featureAssociation: { evidenceType: 'user-confirmed', candidateIndex: 16 },
  })
  expect(confirmed?.featureAssociation).not.toHaveProperty('needsConfirmation')
  expect(lines.filter(item => item.featureAssociation?.needsConfirmation)).toHaveLength(8)
  const contours = entities.filter(item => item.geometry.type === 'polyline')
  expect(contours).toMatchObject([{
    id: 'section-region-left', layer: 'CAD_PROFILE', geometry: { points: left.map(imagePoint), closed: true },
    featureAssociation: { evidenceType: 'user-confirmed', category: 'material', candidateIndex: 0 },
  }])
  expect(contours[0]?.featureAssociation).not.toHaveProperty('needsConfirmation')
  expect(entities.filter(item => item.geometry.type === 'hatch')).toMatchObject([{
    id: 'section-hatch-left', geometry: { points: left.slice(0, -1).map(imagePoint) },
  }])
})

type PdfSection = NonNullable<typeof evidence.pdfSectionEvidence>
type Partition = NonNullable<PdfSection['viewPartitions']>[number]
type Change = (cad: typeof evidence.sectionView, pdf: PdfSection, view: Partition) => void

function changedProfile(change: Change) {
  const copy = structuredClone(evidence)
  const pdf = copy.pdfSectionEvidence!
  change(copy.sectionView, pdf, pdf.viewPartitions![0]!)
  return connectionGeometry.parse(copy)
}

it('按原始标识和分区成员匹配，允许绑定换序及分区外的其他 PDF 图元', () => {
  const reordered = changedProfile((cad, pdf, view) => {
    cad.handles.reverse()
    pdf.bindings.reverse()
    pdf.regionBindings!.reverse()
    view.segmentIndices.reverse()
    view.contourIndices.reverse()
    pdf.segments.unshift({ start: [5, 5], end: [15, 5], length: 10, directionDegrees: 0 })
    pdf.segmentCount++
    view.segmentIndices = view.segmentIndices.map(index => index + 1)
    for (const binding of pdf.bindings) binding.candidateIndices = binding.candidateIndices.map(index => index + 1)
  })
  const { entities } = connectionGeometryToRecognition(reordered, source)
  expect(entities.filter(item => item.layer === 'CAD_PROFILE')).toHaveLength(17)
  expect(entities.some(item => item.layer === 'PDF_SECTION_TRACE')).toBe(false)
})

const invalidProfiles: [string, Change][] = [
  ['原始线句柄重复', (cad) => { cad.segments![0]!.handle = cad.segments![1]!.handle }],
  ['原始句柄清单与线段不符', (cad) => { cad.handles[0] = 'FFFF' }],
  ['线绑定重复', (_, pdf) => { pdf.bindings[0]!.handle = pdf.bindings[1]!.handle }],
  ['线绑定引用未知句柄', (_, pdf) => { pdf.bindings[0]!.handle = 'FFFF' }],
  ['两条线共用同一候选', (_, pdf) => { pdf.bindings[0]!.candidateIndices = [1] }],
  ['线候选有歧义', (_, pdf) => { pdf.bindings[0]!.candidateIndices.push(1) }],
  ['线候选越界', (_, pdf, view) => {
    view.segmentIndices[0] = pdf.segments.length
    pdf.bindings[0]!.candidateIndices = [pdf.segments.length]
  }],
  ['线候选存在但属于其他分区', (_, pdf) => {
    pdf.bindings[0]!.candidateIndices = [pdf.segments.length]
    pdf.segments.push({ start: [5, 5], end: [15, 5], length: 10, directionDegrees: 0 })
    pdf.segmentCount++
  }],
  ['线分区成员重复', (_, _pdf, view) => { view.segmentIndices[0] = 1 }],
  ['同名侧视分区不唯一', (_, pdf, view) => { pdf.viewPartitions!.push(view) }],
  ['侧视分区角色不符', (_, _pdf, view) => { view.role = 'drawing-body' }],
  ['原始区域 ID 重复', (cad) => { cad.regions![0]!.id = 'right' }],
  ['区域边线句柄未知', (cad) => { cad.regions![0]!.handles[0] = 'FFFF' }],
  ['不同区域重复占用边线', (cad) => { cad.regions![0]!.handles[0] = cad.regions![1]!.handles[0]! }],
  ['区域缺少绑定', (_, pdf) => { delete pdf.regionBindings }],
  ['区域绑定重复', (_, pdf) => { pdf.regionBindings![0]!.regionId = 'right' }],
  ['区域绑定引用未知 ID', (_, pdf) => { pdf.regionBindings![0]!.regionId = 'other' }],
  ['区域未匹配', (_, pdf) => { pdf.regionBindings![0]!.status = 'unmatched' }],
  ['区域候选有歧义', (_, pdf) => { pdf.regionBindings![0]!.candidateIndices.push(1) }],
  ['两个区域共用同一候选', (_, pdf) => { pdf.regionBindings![0]!.candidateIndices = [1] }],
  ['区域候选越界', (_, pdf, view) => {
    view.contourIndices[0] = pdf.closedContours.length
    pdf.regionBindings![0]!.candidateIndices = [pdf.closedContours.length]
  }],
  ['区域候选存在但未纳入分区', (_, pdf, view) => {
    view.contourIndices[0] = pdf.closedContours.length
    pdf.closedContours.push(pdf.closedContours[0]!)
    pdf.contourCount++
  }],
  ['区域分区成员重复', (_, _pdf, view) => { view.contourIndices[0] = 1 }],
]

it.each(invalidProfiles)('%s时回退到待核对的 PDF 线稿，每个分区成员只描一次', (_, change) => {
  const invalid = changedProfile(change)
  const { entities } = cadRestoreRecognitionSchema.parse(connectionGeometryToRecognition(invalid, source))
  expect(entities.some(item => item.layer === 'CAD_PROFILE')).toBe(false)
  const traces = entities.filter(item => item.layer === 'PDF_SECTION_TRACE')
  expect(traces.some(item => item.geometry.type === 'line')).toBe(true)
  expect(traces.every(item => item.featureAssociation?.needsConfirmation)).toBe(true)
  expect(new Set(traces.map(item => JSON.stringify(item.geometry))).size).toBe(traces.length)
})

it('侧视绑定失效时，已有区域确认不会与回退线稿叠画', () => {
  const invalid = changedProfile((_, pdf) => { pdf.bindings[0]!.candidateIndices = [1] })
  const { entities } = connectionGeometryToRecognition(invalid, {
    ...source,
    projectionDecisions: [{ ...projection, status: 'accepted' }],
    sectionRegionDecisions: [{ regionId: 'left', evidenceFingerprint: regionBindings[0]!.evidenceFingerprint,
      status: 'accepted', category: 'material' }],
  })
  expect(entities.filter(item => item.geometry.type === 'line')).toHaveLength(17)
  expect(entities.some(item => item.layer === 'CAD_PROFILE' || item.layer === 'HATCH')).toBe(false)
})

// 未旋转裁切框 [20, 10, 720, 350]，每点 2 像素。以已知孔组中心和 PDF 正 X 方向核算相对位移。
const croppedPages = [
  { rotation: 0, width: 1400, height: 680, center: [260, 380], axis: [2, 0] },
  { rotation: 90, width: 680, height: 1400, center: [300, 260], axis: [0, 2] },
  { rotation: 180, width: 1400, height: 680, center: [1140, 300], axis: [-2, 0] },
  { rotation: 270, width: 680, height: 1400, center: [380, 1140], axis: [0, -2] },
] as const

it.each(croppedPages)('裁切后顺时针旋转 $rotation°，端视、侧视和 PDF 回退线共用渲染坐标', (frame) => {
  const { rotation, width, height, center, axis: [u, v] } = frame
  const input: CadConnectionRecognitionSource = {
    ...source, page: { ...source.page, width, height },
    pdfPageSize: { left: 20, bottom: 10, width: 700, height: 340, rotation },
  }
  function offset(dx: number, dy: number): unknown[] {
    return [expect.closeTo(center[0] + u * dx + v * dy, 7), expect.closeTo(center[1] + v * dx - u * dy, 7)]
  }
  const result = cadRestoreRecognitionSchema.parse(connectionGeometryToRecognition(evidence, input))
  const anchor = result.pages[0]!.modelAnchor
  expect(anchor).toMatchObject({ modelCenter: [130, 145], sourceCenter: center })
  expect(anchor?.rotation ?? 0).toBe(rotation)
  const geometry = (id: string) => result.entities.find(item => item.id === id)?.geometry
  expect(geometry('connection-end-A-outer')).toMatchObject({ center, radius: 200 })
  expect(geometry('connection-end-A-bore')).toMatchObject({ center, radius: 132 })
  expect(geometry('hole-pattern-a')).toMatchObject({ center, radius: 160 })
  holes.forEach((hole, index) => {
    expect(geometry(`hole-a-${index + 1}`)).toMatchObject({
      center: offset(hole.center[0]! - 130, hole.center[1]! - 145), radius: 18,
    })
  })
  expect(geometry('hole-callout-a')).toMatchObject({ insert: offset(135, -80), rotation, height: 10 })
  const dx = holes[0]!.center[0]! - 130
  const dy = holes[0]!.center[1]! - 145
  expect(result.dimensions.find(item => item.id === 'hole-diameter-a')).toMatchObject({
    featureAssociation: { annotationTarget: 'hole-a-1', needsConfirmation: true },
    measurement: { start: offset(dx - 9, dy), end: offset(dx + 9, dy), angle: rotation },
  })
  expect(result.dimensions.find(item => item.id === 'pcd-a')).toMatchObject({
    featureAssociation: { annotationTarget: 'hole-pattern-a' },
    measurement: { start: offset(-80, 0), end: offset(80, 0), angle: rotation },
  })
  expect(result.dimensions.find(item => item.id === 'outer-diameter-a')?.measurement).toMatchObject({
    start: offset(-100, 0), end: offset(100, 0), angle: rotation,
  })
  expect(result.entities.some(item => item.layer === 'PDF_SECTION_TRACE')).toBe(false)
  const cadPoint = ([x, y]: Point) => offset(x + 40 - 150, y + 15 - 160)
  for (const { handle, start, end } of segments) {
    expect(geometry('section-view-' + handle)).toMatchObject({ start: cadPoint(start), end: cadPoint(end) })
  }

  const invalid = changedProfile((_, pdf) => { pdf.bindings[0]!.candidateIndices = [1] })
  const fallback = cadRestoreRecognitionSchema.parse(connectionGeometryToRecognition(invalid, input))
  const traces = fallback.entities.filter(item => item.layer === 'PDF_SECTION_TRACE')
  const tracePoint = ([x, y]: Point) => offset(x - 150, y - 160)
  expect(traces.filter(item => item.geometry.type === 'line').map(item => item.geometry)).toMatchObject(
    pdfSegments.map(({ start, end }) => ({ start: tracePoint(start), end: tracePoint(end) })),
  )
  expect(traces.filter(item => item.geometry.type === 'polyline').map(item => item.geometry)).toMatchObject(
    closedContours.map(contour => ({ points: contour.points.map(tracePoint), closed: true })),
  )
})
