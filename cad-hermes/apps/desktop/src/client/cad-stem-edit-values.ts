import { stemFitDesignation, stemModel, stemRecipe, stemSegment, type StemDatums, type StemRecipe } from '../cad-stem-model.ts'
import { stemSize, type StemRoughness, type StemThread } from '../cad-stem-features.ts'

export type StemSegment = StemRecipe['segments'][number]
export type FeatureChoice = 'none' | StemThread['kind'] | 'slot' | 'square' | 'centerHole' | 'chamfer'
type FeatureInputs = Partial<Record<string, string>>
export type SegmentValues = {
  length: string
  diameter: string
  designation: string
  choice: FeatureChoice
  inputs: Partial<Record<FeatureChoice, FeatureInputs>>
  roughnessParameter: 'none' | StemRoughness['parameter']
  roughnessValue: string
  removal: StemRoughness['removal']
}

export const removalLabels = {
  unspecified: '未指定', required: '要求去除材料', prohibited: '禁止去除材料',
} as const

/** @returns 轴段编辑与版本对比共用的外圆粗糙度说明。 */
export function roughnessText({ parameter, value, unit, removal }: StemRoughness) {
  const method = removal === 'unspecified' ? '材料去除方式未指定' : removalLabels[removal]
  return `${parameter} ${value} ${unit} · ${method}`
}

const threadFields = ['diameter', 'pitch', 'hand', 'grade', 'length'] as const
export const featureFields = {
  none: [],
  internal: [...threadFields, 'drillDiameter', 'drillDepth', 'tipDepth'],
  external: [...threadFields, 'rootDiameter'],
  slot: ['width', 'totalLength', 'depth', 'offset'],
  square: ['side', 'length', 'angleDegrees'],
  centerHole: ['diameter', 'outerDiameter', 'seatDiameter', 'depth', 'tipDepth'],
  chamfer: ['size'],
} as const

const names = {
  diameter: '螺纹公称直径', pitch: '螺距', hand: '螺纹旋向', grade: '螺纹精度', length: '有效长度',
  drillDiameter: '底孔直径', drillDepth: '底孔圆柱深度', tipDepth: '钻尖深度', rootDiameter: '外螺纹小径',
  width: '槽宽', totalLength: '槽总长', centerDistance: '圆心距', depth: '槽深', offset: '槽左边距',
  side: '方头对边', angleDegrees: '方头转角', size: '倒角尺寸',
  outerDiameter: '保护锥大径', seatDiameter: '工作锥大径', original: '原注法',
}

/** Keep the same field names in the form and in validation messages. */
export function fieldName(choice: FeatureChoice, key: keyof typeof names) {
  if (choice === 'centerHole' && key === 'diameter') return '中心孔小径'
  if (choice === 'centerHole' && key === 'depth') return '端面至圆柱末端深度'
  if (key === 'length' && choice === 'internal') return '有效深度'
  if (key === 'length' && choice === 'square') return '方头长度'
  return names[key]
}

/**
 * @param segment 当前图版的轴段。
 * @returns 与编辑器单选项对应的原加工特征及参数。
 */
export function segmentFeature(segment: StemSegment) {
  if (segment.thread) return { choice: segment.thread.kind, feature: segment.thread }
  for (const choice of ['slot', 'square', 'centerHole', 'chamfer'] as const) {
    const feature = segment[choice]
    if (feature) return { choice, feature }
  }
  return { choice: 'none' as const, feature: undefined }
}

/** Keep numeric text unparsed while editing, including explicit zeroes for a flat bottom or a zero angle. */
export function segmentValues(segment: StemSegment): SegmentValues {
  const { roughness } = segment
  const { choice, feature } = segmentFeature(segment)
  const values: FeatureInputs = {}
  for (const [key, value] of Object.entries(feature ?? {})) {
    if (value !== undefined) values[key] = String(value)
  }
  return {
    length: String(segment.length), diameter: String(segment.diameter), choice, inputs: { [choice]: values },
    designation: segment.designation ?? '',
    roughnessParameter: roughness?.parameter ?? 'none', roughnessValue: String(roughness?.value ?? ''),
    removal: roughness?.removal ?? 'unspecified',
  }
}

function readRoughness(previous: StemRoughness | undefined, values: SegmentValues): StemRoughness | undefined {
  const { roughnessParameter: parameter, removal } = values
  if (parameter === 'none') return
  const value = Number(values.roughnessValue)
  if (previous?.parameter === parameter && previous.value === value && previous.removal === removal) return previous
  return { parameter, value, unit: 'μm', removal }
}

export type SlotLengthMode = 'totalLength' | 'centerDistance'

/** 只保存当前输入的长度，切换方式和出图共用整微米换算。 */
export function slotDimensions(slot: FeatureInputs = {}) {
  const mode: SlotLengthMode = slot.centerDistance === undefined ? 'totalLength' : 'centerDistance'
  for (const key of ['width', mode] as const) {
    const text = slot[key]?.trim()
    if (!text) return { mode, error: '请填写' + names[key] + '。' }
    const parsed = stemSize.safeParse(Number(text))
    if (!parsed.success) return { mode, error: names[key] + '须为正数，最大 1000000 mm，精度须为整微米。' }
  }
  const width = Math.round(Number(slot.width) * 1000)
  const input = Math.round(Number(slot[mode]) * 1000)
  const total = mode === 'totalLength' ? input : input + width
  if (total <= width) return { mode, error: '长圆槽总长须大于槽宽。' }
  return { mode, totalLength: total / 1000, centerDistance: (total - width) / 1000, radius: width / 2000 }
}

function readFeature({ choice, inputs }: SegmentValues) {
  const values = inputs[choice]
  const feature: Record<string, string | number> = {}
  for (const key of featureFields[choice]) {
    if (key === 'totalLength') {
      const dimensions = slotDimensions(values)
      if (dimensions.totalLength === undefined) return { error: dimensions.error }
      feature.totalLength = dimensions.totalLength
      continue
    }
    const value = values?.[key]?.trim()
    if (!value) return { error: key === 'hand' ? '请选择螺纹旋向。' : '请填写' + fieldName(choice, key) + '。' }
    feature[key] = key === 'grade' || key === 'hand' ? value : Number(value)
  }
  if (values?.original?.trim()) feature.original = values.original.trim()
  return {
    thread: choice === 'internal' || choice === 'external' ? { kind: choice, ...feature } : undefined,
    slot: choice === 'slot' ? { face: 'front', ...feature } : undefined,
    square: choice === 'square' ? feature : undefined,
    centerHole: choice === 'centerHole' ? { form: 'B', ...feature } : undefined,
    chamfer: choice === 'chamfer' ? { angleDegrees: 45, ...feature } : undefined,
  }
}

function changed(before: Record<string, unknown> | undefined, after: Record<string, unknown> | undefined) {
  if (!before || !after) return before !== after
  return Object.keys({ ...before, ...after }).some(key => before[key] !== after[key])
}

function validationMessage(code: string, path: readonly PropertyKey[], message: string, choice: FeatureChoice) {
  const key = path.at(-1)
  if (path.includes('roughness') && key === 'value') return '外圆粗糙度值须为正数，最大 1000000 μm，最多六位小数。'
  if (code === 'custom' || key === 'grade') return message
  if (key === 'original') return '原注法最多 500 个字符。'
  if (key === 'angleDegrees') return '方头转角须大于等于 0° 且小于 90°。'
  if (key === 'tipDepth' && choice === 'internal') return '钻尖深度须为 0 至 1000000 mm，平底填 0。'
  const name = featureFields[choice].find(field => path.length > 1 && key === field)
  return (name ? fieldName(choice, name) : '尺寸') + '须为正数，最大 1000000 mm，最多三位小数。'
}

type Edits = Record<number, SegmentValues | undefined>

function readSegment(recipe: StemRecipe, index: number, values: SegmentValues) {
  const current = recipe.segments[index]
  if (!current) return { error: '轴段不可用，请重新选择图纸。' }
  const designation = values.designation.trim() || undefined
  if (designation && designation !== current.designation && !stemFitDesignation.safeParse(designation).success) {
    return { error: '轴公差代号须为 1～2 个小写英文字母加 1～2 位数字，如 k6。', field: 'designation' }
  }
  const feature = readFeature(values)
  if ('error' in feature) return { error: feature.error ?? '请核对加工尺寸。' }
  if (values.roughnessParameter !== 'none' && !values.roughnessValue.trim()) return { error: '请填写外圆粗糙度值（μm）。' }
  const roughness = readRoughness(current.roughness, values)
  const length = Number(values.length)
  const diameter = Number(values.diameter)
  const parsed = stemSegment.safeParse({ ...current, length, diameter, designation, ...feature, roughness })
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const field = issue?.path[0]
    if (field === 'length' || field === 'diameter') {
      const label = field === 'length' ? '段长' : '轴径'
      return { field, error: label + '须为正数，最大 1000000 mm，精度须为整微米。' }
    }
    return { error: issue ? validationMessage(issue.code, issue.path, issue.message, values.choice) : '请核对轴段尺寸。' }
  }
  const segment = parsed.data
  const features = {
    ...(current.designation !== designation && { designation: designation ?? null }),
    ...(changed(current.thread, segment.thread) && { thread: segment.thread ?? null }),
    ...(changed(current.slot, segment.slot) && { slot: segment.slot ?? null }),
    ...(changed(current.square, segment.square) && { square: segment.square ?? null }),
    ...(changed(current.centerHole, segment.centerHole) && { centerHole: segment.centerHole ?? null }),
    ...(changed(current.chamfer, segment.chamfer) && { chamfer: segment.chamfer ?? null }),
    ...(changed(current.roughness, segment.roughness) && { roughness: segment.roughness ?? null }),
  }
  const modified = length !== current.length || diameter !== current.diameter || Object.keys(features).length > 0
  return { segment, patch: modified ? { index, length, diameter, ...features } : undefined }
}

function drafts(recipe: StemRecipe, edits: Edits) {
  return Object.entries(edits).flatMap(([key, values]) => {
    if (!values) return []
    const index = Number(key)
    return [{ index, ...readSegment(recipe, index, values) }]
  }).sort((a, b) => a.index - b.index)
}

/** 基准单独保存，未填完的轴段仍需标记，等值输入和已还原项不计。 */
export function editedIndices(recipe: StemRecipe, edits: Edits): number[] {
  return drafts(recipe, edits).filter(row => row.error || row.patch).map(row => row.index)
}

function preview(recipe: StemRecipe, index: number, edits: Edits, datums: StemDatums | null | undefined = recipe.datums) {
  if (!recipe.segments[index]) return { error: '轴段不可用，请重新选择图纸。', errorIndex: index }
  const segments = recipe.segments.slice()
  const patches: NonNullable<ReturnType<typeof readSegment>['patch']>[] = []
  for (const row of drafts(recipe, edits)) {
    if (!row.segment) return { error: row.error, errorIndex: row.index, field: row.field }
    if (row.patch) {
      segments[row.index] = row.segment
      patches.push(row.patch)
    }
  }
  // 相邻轴径可以同时互换，轴肩、总长与加工范围以合并后的整轴为准。
  const parsed = stemRecipe.safeParse({ ...recipe, segments, datums: datums ?? undefined })
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const target = issue?.path[1]
    let errorIndex = typeof target === 'number' ? target : index
    if (issue?.path[2] === 'diameter' && errorIndex > 0 &&
        segments[errorIndex]?.diameter === recipe.segments[errorIndex]?.diameter) {
      errorIndex -= 1
    } else if (issue?.path.length === 1 && issue.path[0] === 'segments') {
      errorIndex = patches.find(patch => patch.length !== recipe.segments[patch.index]?.length)?.index ?? patches[0]?.index ?? index
    }
    return { error: issue?.code === 'custom' ? issue.message : '请核对轴段尺寸和基准。', errorIndex }
  }
  const model = stemModel(parsed.data)
  const segment = model.segments[index]
  if (!segment) return { error: '轴段不可用，请重新选择图纸。', errorIndex: index }
  const tolerance = model.dimensions.find(item => item.featureId === segment.id && item.parameter === 'diameter')?.tolerance
  const datumChange = changed(recipe.datums, parsed.data.datums)
  if (datumChange && !patches.length) patches.push({ index, length: segment.length, diameter: segment.diameter })
  const changes = patches.length ? { edits: patches, ...(datumChange && { datums: parsed.data.datums ?? null }) } : undefined
  return { segment, recipe: parsed.data, total: model.totalLength, tolerance, changes }
}

/** 批量提交按轴段排序的有效改动，当前段只决定预览位置。 */
export function previewSegments(recipe: StemRecipe, index: number, edits: Edits, datums?: StemDatums | null): ReturnType<typeof preview> {
  const result = preview(recipe, index, edits, datums)
  if (result.segment) return result
  const prefix = '轴段 ' + String(result.errorIndex + 1) + '：'
  return { ...result, error: result.error.startsWith(prefix) ? result.error : prefix + result.error }
}

/** 单段调用沿用原错误文案和扁平提交结构。 */
export function previewSegment(recipe: StemRecipe, index: number, values: SegmentValues, datums?: StemDatums | null) {
  const result = preview(recipe, index, { [index]: values }, datums)
  if (!result.segment) return { error: result.error }
  const { changes, segment, recipe: updated, total, tolerance } = result
  const patch = changes?.edits[0]
  const single = patch && { ...patch, ...(changes.datums !== undefined && { datums: changes.datums }) }
  return { segment, recipe: updated, total, tolerance, changes: single }
}
