import type { CadRestoreRecognition } from './cad-restore-recognition.ts'
import { detectedNtsPages } from './cad-restore-scale.ts'
import { buildCadRestoreParts, type CadRestorePartReviewState } from './cad-restore-parts.ts'

type Point = [number, number]
type ReviewState = 'needs_review' | 'accepted' | 'ignored'
type Dimension = CadRestoreRecognition['dimensions'][number]
type Page = CadRestoreRecognition['pages'][number]
type Review = {
  recognition: CadRestoreRecognition
  dimensionReviews: Readonly<Record<string, ReviewState>>
  entityReviews: Readonly<Record<string, ReviewState>>
  partReviews?: Readonly<Record<string, CadRestorePartReviewState>>
  notToScalePageIds?: readonly string[] | undefined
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

function pageTransform(page: Page, scale: number, offset: number, calibrated: boolean) {
  const anchor = calibrated ? page.modelAnchor : undefined
  const [sourceX, sourceY] = anchor?.sourceCenter ?? [0, page.height]
  const [modelX, modelY] = anchor?.modelCenter ?? [offset, 0]
  const rotation = anchor?.rotation ?? 0
  // Undo the PDF quarter turn and flip the display's downward Y axis in one step.
  const axes = {
    0: [scale, 0, 0, -scale],
    90: [0, scale, scale, 0],
    180: [-scale, 0, 0, scale],
    270: [0, -scale, -scale, 0],
  } as const
  const [xx, xy, yx, yy] = axes[rotation]
  const target = ([x, y]: readonly [number, number]): Point => {
    const dx = x - sourceX
    const dy = y - sourceY
    return [modelX + xx * dx + xy * dy, modelY + yx * dx + yy * dy]
  }
  const [tx, ty] = target([0, 0])
  const targetAngle = (degrees: number) => rotation === 0 ? -degrees : rotation - degrees
  return { target, targetAngle, matrix: [xx, xy, tx, yx, yy, ty, 0, 0, 1] }
}

/** Build the existing writer manifest from reviewed source coordinates and a uniform page scale. */
export function restoreManifest(review: Review, mode: 'model_calibrated' | 'estimated', baselineDimensionId?: string,
  drawingId?: string) {
  const { recognition, dimensionReviews, entityReviews } = review
  const ntsPages = detectedNtsPages(recognition)
  for (const pageId of review.notToScalePageIds ?? []) ntsPages.add(pageId)
  const outputEntities = recognition.entities.filter(item => entityReviews[item.id] !== 'ignored')
  const hasNts = outputEntities.some(item => ntsPages.has(item.pageId))
  if (mode === 'model_calibrated' && hasNts) {
    throw new Error('待输出页面含非比例图（NTS），无法校准模型。请选择估算生成。')
  }
  const dimensions: Dimension[] = recognition.dimensions
  const baseline = dimensions.find(item => item.id === baselineDimensionId)
  if (mode === 'model_calibrated' && (!baseline || dimensionReviews[baseline.id] !== 'accepted')) {
    throw new Error('请先确认一条带原图测量两点的基准尺寸。')
  }
  const pendingAssociationCount = [
    ...outputEntities.filter(item => item.featureAssociation?.needsConfirmation),
    ...dimensions.filter(item => dimensionReviews[item.id] !== 'ignored' && item.featureAssociation?.needsConfirmation),
  ].length
  const pendingPartCount = review.partReviews
    ? buildCadRestoreParts(recognition).filter(part => review.partReviews?.[part.id] !== 'accepted').length
    : 0
  if (mode === 'model_calibrated' && pendingPartCount > 0) {
    throw new Error(`还有 ${pendingPartCount} 个部件待确认，无法按基准生成正式模型。请先核对部件类别、剖切和材料区域。`)
  }
  if (mode === 'model_calibrated' && pendingAssociationCount > 0) {
    throw new Error(`还有 ${pendingAssociationCount} 项特征关联待确认，无法按基准生成正式模型。请先核对视图、孔组和标注归属。`)
  }
  const entities: Record<string, unknown>[] = []
  const transforms: { pageId: string; matrix: number[] }[] = []
  const residuals: { dimensionId: string; expected: number; actual: number; absoluteError: number }[] = []
  let anchoredBounds: [number, number, number, number] | undefined
  let offset = 0
  let sheetHeight = 0
  for (const page of recognition.pages) {
    const pageEntities = outputEntities.filter(item => item.pageId === page.id)
    if (!pageEntities.length) continue
    const includePage = (point: Point, radius = 0) => {
      if (!page.modelAnchor || mode !== 'model_calibrated') return
      if (!anchoredBounds) anchoredBounds = [point[0] - radius, point[1] - radius, point[0] + radius, point[1] + radius]
      else anchoredBounds = [Math.min(anchoredBounds[0], point[0] - radius), Math.min(anchoredBounds[1], point[1] - radius),
        Math.max(anchoredBounds[2], point[0] + radius), Math.max(anchoredBounds[3], point[1] + radius)]
    }
    if (mode === 'model_calibrated' && baseline?.pageId !== page.id) {
      throw new Error('每个独立页面都需要确认比例。本次请选择单页识别稿后校准生成。')
    }
    const scale = mode === 'model_calibrated' && baseline ? millimetres(baseline) / measurementLength(baseline) : 1
    const { target, targetAngle, matrix } = pageTransform(page, scale, offset, mode === 'model_calibrated')
    transforms.push({ pageId: page.id, matrix })
    sheetHeight = Math.max(sheetHeight, page.height * scale)
    for (const item of pageEntities) {
      const source = { pageId: page.id, region: item.sourceRegion, confidence: item.confidence,
        attachmentId: page.sourceAttachmentId, reviewState: entityReviews[item.id] ?? 'needs_review',
        ...(item.featureAssociation ? { featureAssociation: item.featureAssociation } : {}) }
      const common = { id: item.id, layer: item.layer, source }
      const geometry = item.geometry
      switch (geometry.type) {
        case 'line': {
          const start = target(geometry.start)
          const end = target(geometry.end)
          includePage(start)
          includePage(end)
          entities.push({ ...common, type: 'line', start, end })
          break
        }
        case 'circle': {
          const center = target(geometry.center)
          includePage(center, geometry.radius * scale)
          entities.push({ ...common, type: 'circle', center, radius: geometry.radius * scale })
          break
        }
        case 'arc':
          includePage(target(geometry.center), geometry.radius * scale)
          entities.push({ ...common, type: 'arc', center: target(geometry.center), radius: geometry.radius * scale,
            start_angle: targetAngle(geometry.endAngle), end_angle: targetAngle(geometry.startAngle) }); break
        case 'polyline': {
          const points = geometry.points.map(target)
          points.forEach((point) => { includePage(point) })
          entities.push({ ...common, type: 'polyline', points, closed: geometry.closed })
          break
        }
        case 'hatch': {
          const points = geometry.points.map(target)
          points.forEach((point) => { includePage(point) })
          entities.push({ ...common, type: 'hatch', points })
          break
        }
        case 'spline': {
          const points = geometry.points.map(target)
          points.forEach((point) => { includePage(point) })
          entities.push({ ...common, type: 'spline', points })
          break
        }
        case 'feature_control_frame':
          includePage(target([geometry.insert[0], geometry.insert[1] + geometry.height]), geometry.height * scale)
          entities.push({ ...common, type: 'feature_control_frame', insert: target([geometry.insert[0], geometry.insert[1] + geometry.height]),
            height: geometry.height * scale, cells: geometry.cells.map(cell => ({ ...cell, width: cell.width * scale })) }); break
        case 'text':
          includePage(target(geometry.insert))
          entities.push({ ...common, type: 'text', insert: target(geometry.insert), text: geometry.value,
            height: geometry.height * scale, rotation: targetAngle(geometry.rotation) }); break
      }
    }
    const pageDimensions = ntsPages.has(page.id) ? [] : dimensions.filter(item =>
      item.pageId === page.id && dimensionReviews[item.id] === 'accepted')
    for (const dimension of pageDimensions) {
      if (!dimension.measurement) continue
      if (mode === 'estimated' && dimension.unit === 'unknown') continue
      const expected = millimetres(dimension)
      const actual = measurementLength(dimension) * scale
      residuals.push({ dimensionId: dimension.id, expected, actual, absoluteError: Math.abs(expected - actual) })
      if (mode === 'model_calibrated' && Math.abs(expected - actual) > Math.max(1, expected) * 1e-6) {
        throw new Error(`尺寸 ${dimension.id} 与所选基准比例冲突，请核对原图测量两点或忽略该项。`)
      }
      const { start, end, angle } = dimension.measurement
      const direction = angle ?? Math.atan2(end[1] - start[1], end[0] - start[0]) * 180 / Math.PI
      const [left, top, right, bottom] = dimension.sourceRegion.bounds
      const source = { ...dimension.sourceRegion,
        ...(dimension.featureAssociation ? { featureAssociation: dimension.featureAssociation } : {}) }
      const common = { id: dimension.id, layer: 'DIMENSIONS', start: target(start), end: target(end),
        base: target([(left + right) / 2, (top + bottom) / 2]), angle: targetAngle(direction),
        ...(mode === 'model_calibrated' ? { expected } : {}), source }
      if (dimension.kind === 'diameter') {
        const targetId = dimension.featureAssociation?.annotationTarget
        const targetEntity = targetId && pageEntities.find(item => item.id === targetId)
        if (!targetId || !targetEntity || (targetEntity.geometry.type !== 'circle' && targetEntity.geometry.type !== 'arc')) {
          throw new Error(`直径尺寸 ${dimension.id} 缺少目标圆或孔组图元。`)
        }
        const midpoint: Point = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2]
        if (mode === 'model_calibrated') {
          const { center, radius } = targetEntity.geometry
          const centerError = Math.hypot(midpoint[0] - center[0], midpoint[1] - center[1])
          const radiusError = Math.abs(Math.hypot(end[0] - start[0], end[1] - start[1]) / 2 - radius)
          if (Math.max(centerError, radiusError) > Math.max(1, radius) * 1e-6) {
            throw new Error(`直径尺寸 ${dimension.id} 的测量点与目标圆不一致，请核对圆心和直径。`)
          }
        }
        entities.push({ ...common, type: 'diameter_dimension', targetId,
          center: target(midpoint) })
      } else if (dimension.kind === 'linear') {
        entities.push({ ...common, type: 'linear_dimension' })
      }
      includePage(common.start)
      includePage(common.end)
    }
    offset += page.width * scale + 20
  }
  if (!entities.length) throw new Error('识别稿没有可生成的图元，请先检查识别结果。')
  const pending = recognition.entities.filter(item => entityReviews[item.id] !== 'accepted' && entityReviews[item.id] !== 'ignored').length
  const summary = mode === 'model_calibrated'
    ? `模型已按确认基准尺寸缩放，${residuals.length} 项源图尺寸约束一致。`
    : hasNts
      ? '含非比例图（NTS），仅保留其原图文字和几何，不能按图上距离推算实际尺寸。模型实际尺寸未校准。'
      : '已按图像像素比例生成，每像素对应 1 mm。模型实际尺寸未校准。'
  const associationSummary = pendingAssociationCount > 0
    ? `含 ${pendingAssociationCount} 项待确认特征关联，当前结果仅作为审阅草稿。`
    : ''
  const partSummary = pendingPartCount > 0
    ? `含 ${pendingPartCount} 个待确认部件，当前结果仅作为审阅草稿。`
    : ''
  const [sourceFile] = recognition.sourceFiles
  if (!sourceFile) throw new Error('识别稿缺少源文件。')
  const title = sourceFile.name.replace(/\.[^.]+$/u, '')
  return {
    manifest: {
      version: 1,
      units: 'mm',
      ...(drawingId ? { drawing_id: drawingId } : {}),
      title,
      sheet: { bounds: anchoredBounds ? [anchoredBounds[0] - 20, anchoredBounds[1] - 20,
        anchoredBounds[2] + 20, anchoredBounds[3] + 20] : [0, 0, offset - 20, sheetHeight] },
      entities,
    },
    transforms,
    residuals,
    summary: `${summary}${associationSummary}${partSummary}${pending ? ` ${pending} 个识别图元待复核。` : ''}`,
  }
}
