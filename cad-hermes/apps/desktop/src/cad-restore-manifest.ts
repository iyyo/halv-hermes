import type { CadRestoreRecognition } from './cad-restore-recognition.ts'

type Point = [number, number]
type ReviewState = 'needs_review' | 'accepted' | 'ignored'
type Dimension = CadRestoreRecognition['dimensions'][number]
type Review = {
  recognition: CadRestoreRecognition
  dimensionReviews: Readonly<Record<string, ReviewState>>
  entityReviews: Readonly<Record<string, ReviewState>>
}

function millimetres(dimension: Dimension): number {
  if (dimension.unit === 'unknown') throw new Error('基准尺寸的单位尚未确认。')
  const factors = { mm: 1, cm: 10, in: 25.4 }
  return dimension.value * factors[dimension.unit]
}

function measurementLength(dimension: Dimension): number {
  if (!dimension.measurement) throw new Error('基准尺寸缺少原图测量两点，请补充后再校准。')
  const { start, end, angle } = dimension.measurement
  const x = end[0] - start[0]
  const y = end[1] - start[1]
  const radians = (angle ?? 0) * Math.PI / 180
  const length = angle === undefined ? Math.hypot(x, y) : Math.abs(x * Math.cos(radians) + y * Math.sin(radians))
  if (!Number.isFinite(length) || length <= 0) throw new Error('基准尺寸的原图测量长度须大于零。')
  return length
}

/** Build the existing writer manifest from reviewed source coordinates and a uniform page scale. */
export function restoreManifest(review: Review, mode: 'model_calibrated' | 'estimated', baselineDimensionId?: string) {
  const { recognition, dimensionReviews, entityReviews } = review
  const dimensions: Dimension[] = recognition.dimensions
  const baseline = dimensions.find(item => item.id === baselineDimensionId)
  if (mode === 'model_calibrated' && (!baseline || dimensionReviews[baseline.id] !== 'accepted')) {
    throw new Error('请先确认一条带原图测量两点的基准尺寸。')
  }
  const entities: Record<string, unknown>[] = []
  const transforms: { pageId: string; matrix: number[] }[] = []
  const residuals: { dimensionId: string; expected: number; actual: number; absoluteError: number }[] = []
  let offset = 0
  let sheetHeight = 0
  for (const page of recognition.pages) {
    const pageEntities = recognition.entities.filter(item => item.pageId === page.id && entityReviews[item.id] !== 'ignored')
    if (!pageEntities.length) continue
    if (mode === 'model_calibrated' && baseline?.pageId !== page.id) {
      throw new Error('每个独立页面都需要确认比例。本次请选择单页识别稿后校准生成。')
    }
    const scale = mode === 'model_calibrated' && baseline ? millimetres(baseline) / measurementLength(baseline) : 1
    const target = ([x, y]: readonly [number, number]): Point => [offset + x * scale, (page.height - y) * scale]
    transforms.push({ pageId: page.id, matrix: [scale, 0, offset, 0, -scale, page.height * scale, 0, 0, 1] })
    sheetHeight = Math.max(sheetHeight, page.height * scale)
    for (const item of pageEntities) {
      const source = { pageId: page.id, region: item.sourceRegion, confidence: item.confidence,
        attachmentId: page.sourceAttachmentId, reviewState: entityReviews[item.id] ?? 'needs_review' }
      const common = { id: item.id, layer: item.layer, source }
      const geometry = item.geometry
      switch (geometry.type) {
        case 'line': entities.push({ ...common, type: 'line', start: target(geometry.start), end: target(geometry.end) }); break
        case 'circle': entities.push({ ...common, type: 'circle', center: target(geometry.center), radius: geometry.radius * scale }); break
        case 'arc':
          entities.push({ ...common, type: 'arc', center: target(geometry.center), radius: geometry.radius * scale,
            start_angle: -geometry.endAngle, end_angle: -geometry.startAngle }); break
        case 'polyline': entities.push({ ...common, type: 'polyline', points: geometry.points.map(target), closed: geometry.closed }); break
        case 'spline': entities.push({ ...common, type: 'spline', points: geometry.points.map(target) }); break
        case 'feature_control_frame':
          entities.push({ ...common, type: 'feature_control_frame', insert: target([geometry.insert[0], geometry.insert[1] + geometry.height]),
            height: geometry.height * scale, cells: geometry.cells.map(cell => ({ ...cell, width: cell.width * scale })) }); break
        case 'text':
          entities.push({ ...common, type: 'text', insert: target(geometry.insert), text: geometry.value,
            height: geometry.height * scale, rotation: -geometry.rotation }); break
      }
    }
    for (const dimension of dimensions.filter(item => item.pageId === page.id && dimensionReviews[item.id] === 'accepted' && item.measurement)) {
      if (mode === 'estimated' && dimension.unit === 'unknown') continue
      const expected = millimetres(dimension)
      const actual = measurementLength(dimension) * scale
      residuals.push({ dimensionId: dimension.id, expected, actual, absoluteError: Math.abs(expected - actual) })
      if (mode === 'model_calibrated' && Math.abs(expected - actual) > Math.max(1, expected) * 1e-6) {
        throw new Error(`尺寸 ${dimension.id} 与所选基准比例冲突，请核对原图测量两点或忽略该项。`)
      }
      if (dimension.kind !== 'linear') continue
      const { start, end, angle } = dimension.measurement!
      const direction = angle ?? Math.atan2(end[1] - start[1], end[0] - start[0]) * 180 / Math.PI
      const [left, top, right, bottom] = dimension.sourceRegion.bounds
      entities.push({ id: dimension.id, type: 'linear_dimension', layer: 'DIMENSIONS',
        start: target(start), end: target(end), base: target([(left + right) / 2, (top + bottom) / 2]),
        angle: -direction, ...(mode === 'model_calibrated' ? { expected } : {}), source: dimension.sourceRegion })
    }
    offset += page.width * scale + 20
  }
  if (!entities.length) throw new Error('识别稿没有可生成的图元，请先检查识别结果。')
  const pending = recognition.entities.filter(item => entityReviews[item.id] !== 'accepted' && entityReviews[item.id] !== 'ignored').length
  const summary = mode === 'model_calibrated'
    ? `模型已按确认基准尺寸缩放，${residuals.length} 项源图尺寸约束一致。`
    : '已按图像像素比例生成，每像素对应 1 mm。模型实际尺寸未校准。'
  const title = recognition.sourceFiles[0]!.name.replace(/\.[^.]+$/u, '')
  return { manifest: { version: 1, units: 'mm', title, sheet: { bounds: [0, 0, offset - 20, sheetHeight] }, entities }, transforms, residuals,
    summary: `${summary}${pending ? ` ${pending} 个识别图元待复核。` : ''}` }
}
