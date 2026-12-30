/** Shared stepped stem geometry, nominal dimensions and S01 sample evidence. */
import { z } from 'zod'
import { stemFeatureFields, stemFeatureIssue, stemSize } from './cad-stem-features.ts'
import { lookupTolerance, type ToleranceBand } from './cad-tolerance.ts'

// V0.5 §4.3, S01. The photographed column is the only available test data pending P005.
const sampleTable: readonly ToleranceBand[] = [{
  fromExclusive: 30_000, through: 50_000, designation: 'k6',
  lowerDeviation: 2, upperDeviation: 18, status: 'sample',
  source: 'S01 用户手册照片 · 轴 k6 · (30, 50] mm 列，来源待核',
  reference: {
    standard: null, edition: null, tableNumber: null, sourcePage: null, reviewer: null,
    sizeUnit: 'mm', deviationUnit: 'μm',
  },
}]

function micrometres(mm: number) {
  return Math.round(mm * 1000)
}

const datumFace = z.string().regex(/^(?:left|right|shoulder-[1-9]\d{0,2})$/u, '请选择端面或轴肩。')
export const stemDatums = z.strictObject({
  design: datumFace.optional(),
  measurement: datumFace.optional(),
  assembly: datumFace.optional(),
}).refine(value => Object.values(value).some(Boolean), '至少指定一项轴向基准。')
export type StemDatums = z.infer<typeof stemDatums>

export function stemDatumLabel(value: string): string {
  if (value === 'left') return '左端面'
  if (value === 'right') return '右端面'
  return '轴肩 ' + datumFace.parse(value).slice('shoulder-'.length)
}

/** Axial station in mm from the left end, summed at drawing precision. */
export function stemDatumX(recipe: StemRecipe, value: string): number {
  if (value === 'left') return 0
  const count = recipe.segments.length
  const end = value === 'right' ? count : Number(datumFace.parse(value).slice('shoulder-'.length))
  if (value !== 'right' && end >= count) throw new Error('基准轴肩超出轴段范围。')
  return recipe.segments.slice(0, end).reduce((sum, item) => sum + micrometres(item.length), 0) / 1000
}

/** 新录入的轴公差代号只校验写法，能否给出极限尺寸由查表结果决定。 */
export const stemFitDesignation = z.string().trim().regex(/^[a-z]{1,2}\d{1,2}$/u, '轴公差代号请用小写字母和数字，如 k6。')

export const stemSegment = z.strictObject({
  id: z.string().trim().regex(/^[\p{L}\p{N}_-]{1,40}$/u).optional(),
  length: stemSize,
  diameter: stemSize,
  designation: z.string().trim().regex(/^[A-Za-z][A-Za-z0-9]{0,15}$/u).optional(),
  ...stemFeatureFields,
})

function segmentId(item: z.infer<typeof stemSegment>, index: number) {
  return 'segment-' + (item.id ?? String(index + 1))
}

/** Left-to-right segments. Without an explicit id the segment is identified by its ordinal. */
export const stemRecipe = z.strictObject({
  units: z.literal('mm'),
  // Each segment uses four vertices before machining.
  segments: z.array(stemSegment).min(2).max(500),
  datums: stemDatums.optional(),
}).superRefine(({ segments, datums }, context) => {
  for (const [role, face] of Object.entries(datums ?? {})) {
    if (face?.startsWith('shoulder-') && Number(face.slice('shoulder-'.length)) >= segments.length) {
      context.addIssue({ code: 'custom', path: ['datums', role], message: '基准轴肩超出轴段范围。' })
    }
  }
  const ids = new Set<string>()
  let total = 0
  for (const [index, item] of segments.entries()) {
    const id = segmentId(item, index)
    if (ids.has(id)) {
      context.addIssue({ code: 'custom', path: ['segments', index, 'id'], message: '轴段 ID 重复。' })
    }
    ids.add(id)
    const issue = stemFeatureIssue(item, index === 0 || index === segments.length - 1)
    if (issue) context.addIssue({ code: 'custom', path: ['segments', index], message: `轴段 ${index + 1}：${issue}` })
    if (segments[index - 1]?.diameter === item.diameter) {
      context.addIssue({ code: 'custom', path: ['segments', index, 'diameter'], message: '相邻轴段等径，无法形成轴肩。' })
    }
    total += micrometres(item.length)
  }
  if (total > 1e9) context.addIssue({ code: 'custom', path: ['segments'], message: '阀杆总长超出绘图坐标范围。' })
  const vertices = segments.length * 4 + segments.filter(item => item.square).length * 4 +
    segments.filter(item => item.chamfer).length * 2
  if (vertices > 2000) {
    context.addIssue({ code: 'custom', path: ['segments'], message: '加工后轴段轮廓超过 2000 个顶点。' })
  }
})

/** Input validated at the drawing request parser. */
export type StemRecipe = z.infer<typeof stemRecipe>

type Point = [number, number]
type Dimension = {
  id: string
  featureId: string
  name: string
  parameter: 'length' | 'diameter' | 'totalLength'
  nominal: number
  path: string
  start: Point
  end: Point
  base: Point
  angle: 0 | 90
  tolerance: ReturnType<typeof lookupTolerance> | null
}

// Keep the projected shaft diameter on stock, away from the machined area.
function shaftStation(item: StemRecipe['segments'][number], left: boolean) {
  const { slot, thread, square, length, centerHole } = item
  if (slot) {
    const right = length - slot.offset - slot.totalLength
    return slot.offset >= right ? slot.offset / 2 : length - right / 2
  }
  let cut = thread?.length ?? square?.length ?? item.chamfer?.size ?? 0
  if (thread?.kind === 'internal') cut = thread.drillDepth + thread.tipDepth
  if (centerHole) cut = centerHole.depth + centerHole.tipDepth
  return (length + (left ? cut : -cut)) / 2
}

/**
 * Derive both sides of the closed profile and the inspection targets from one axial chain.
 * @param recipe Validated millimetre dimensions in drawing order.
 * @returns Profile points, edge indices, shoulders and projected dimension endpoints.
 */
export function stemModel(recipe: StemRecipe) {
  let cursor = 0
  const top: Point[] = []
  const segments = recipe.segments.map((item, index) => {
    const start = cursor / 1000
    cursor += micrometres(item.length)
    const end = cursor / 1000
    const radius = item.diameter / 2
    top.push([start, radius], [end, radius])
    return {
      ...item, id: segmentId(item, index), name: '轴段 ' + String(index + 1),
      start, end, radius, path: 'stem.segments[' + String(index) + ']',
    }
  })
  const first = segments[0]
  const last = segments.at(-1)
  if (!first || !last || first === last) throw new Error('阶梯阀杆至少需要两个轴段。')
  const profile = [...top, ...top.toReversed().map(([x, y]): Point => [x, -y])]
  const totalLength = cursor / 1000
  const maxRadius = Math.max(...segments.map(item => item.radius))
  const gap = Math.max(10, maxRadius / 3)
  const dimensions: Dimension[] = []
  const shoulders = segments.flatMap((right, index) => {
    const left = segments[index - 1]
    if (!left) return []
    const height = Math.abs(micrometres(left.diameter) - micrometres(right.diameter)) / 2000
    return [{
      id: left.id + '.' + right.id, type: 'shoulder', name: '轴肩 ' + String(index),
      leftId: left.id, rightId: right.id, x: right.start, height,
      edgeIndices: [2 * index - 1, profile.length - 1 - 2 * index],
    }]
  })
  const features = segments.map((item, index) => {
    const { id, name, start, end, radius, path, length, diameter, designation } = item
    const center = (2 * micrometres(start) + Math.round(shaftStation(item, index === 0) * 2000)) / 2000
    const tolerance = designation ? lookupTolerance(micrometres(diameter), 'shaft', designation, sampleTable) : null
    dimensions.push({
      id: id + '-length', featureId: id, name: name + '长度', nominal: length, parameter: 'length',
      path: path + '.length', start: [start, -radius], end: [end, -radius],
      base: [start, -maxRadius - gap], angle: 0, tolerance: null,
    }, {
      id: id + '-diameter', featureId: id, name: name + '轴径', nominal: diameter, parameter: 'diameter',
      path: path + '.diameter', start: [center, -radius], end: [center, radius],
      base: [center, 0], angle: 90, tolerance,
    })
    return {
      ...item, type: 'segment', designation: designation ?? null,
      edgeIndices: [2 * index, profile.length - 2 - 2 * index],
    }
  })
  dimensions.push({
    id: 'total-length', featureId: 'stem', name: '总长（参考）', nominal: totalLength, parameter: 'totalLength',
    path: 'stem.segments[*].length', start: [0, -first.radius], end: [totalLength, -last.radius],
    base: [0, -maxRadius - 2 * gap], angle: 0, tolerance: null,
  })
  const datumLineHeight = gap * 0.55
  const datumClearance = Object.values(recipe.datums ?? {}).filter(Boolean).length * datumLineHeight
  return { profile, totalLength, maxRadius, gap, segments: features, shoulders, dimensions, datumLineHeight, datumClearance }
}
