/** Validate the host's JSON boundary without importing Electron Main into the host. */
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'

function microns(mm: number) {
  return Math.round(mm * 1000)
}

const precise = (mm: number) => microns(mm) / 1000 === mm
const size = z.number().positive().max(1e6).refine(precise)
const original = z.string().trim().min(1).max(500).optional()
const roughness = z.strictObject({
  parameter: z.enum(['Ra', 'Rz']),
  value: z.number().positive().max(1e6).refine(value => Number(value.toFixed(6)) === value),
  unit: z.literal('μm'),
  removal: z.enum(['unspecified', 'required', 'prohibited']).default('unspecified'),
  original,
})
const threadSize = {
  diameter: size, pitch: size, hand: z.enum(['right', 'left']), length: size, original,
}
const thread = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('internal'), ...threadSize, grade: z.string().regex(/^(?:[1-9][A-Z]){1,2}$/u),
    drillDiameter: size, drillDepth: size, tipDepth: z.number().nonnegative().max(1e6).refine(precise),
  }),
  z.strictObject({
    kind: z.literal('external'), ...threadSize, grade: z.string().regex(/^(?:[1-9][a-z]){1,2}$/u), rootDiameter: size,
  }),
])
export const stemSegment = z.strictObject({
  id: z.string().trim().regex(/^[\p{L}\p{N}_-]{1,40}$/u).optional(),
  length: size, diameter: size,
  designation: z.string().trim().regex(/^[A-Za-z][A-Za-z0-9]{0,15}$/u).nullish(),
  roughness: roughness.nullish(),
  chamfer: z.strictObject({ size, angleDegrees: z.literal(45), original }).nullish(),
  centerHole: z.strictObject({
    form: z.literal('B'), diameter: size, outerDiameter: size, seatDiameter: size, depth: size, tipDepth: size, original,
  }).nullish(),
  thread: thread.nullish(),
  slot: z.strictObject({ width: size, totalLength: size, depth: size, offset: size, face: z.literal('front'), original }).nullish(),
  square: z.strictObject({ side: size.optional(), length: size, angleDegrees: z.number().min(0).lt(90), original }).nullish(),
})
const scopeCode = z.string().trim().min(1).max(64).refine(value => !/\p{Cc}/u.test(value))
const datum = z.string().regex(/^(?:left|right|shoulder-[1-9]\d{0,2})$/u).optional()
const datums = z.strictObject({ design: datum, measurement: datum, assembly: datum })
  .refine(data => Object.values(data).some(Boolean))
export const stemInput = z.strictObject({
  stem: z.strictObject({
    units: z.literal('mm'), segments: z.array(stemSegment).min(2).max(500), parentId: z.uuid().optional(),
    datums: datums.nullish(),
    ruleScope: z.strictObject({ series: scopeCode, operation: scopeCode, end: z.enum(['left', 'right']) }).optional(),
  }).refine(data => !(data.datums === null && !data.parentId)
    && Object.values(data.datums ?? {}).every(value => !value?.startsWith('shoulder-')
      || Number(value.slice('shoulder-'.length)) < data.segments.length), { path: ['datums'] })
    .refine(({ parentId, ruleScope, segments }) => {
      const target = ruleScope?.end === 'left' ? 0 : segments.length - 1
      if (ruleScope && (parentId || !segments[target]?.square)) return false
      if (!parentId && segments.some(item => item.roughness === null || item.centerHole === null
        || item.chamfer === null || item.designation === null)) return false
      return segments.every(({ square }, index) => !square || square.side !== undefined || (ruleScope && index === target))
    }),
})
export type Stem = z.infer<typeof stemInput>['stem']
export type Segment = Stem['segments'][number]
export type StemParent = { id: string; stem: Stem }
export const machiningKeys = ['square', 'slot', 'thread', 'centerHole', 'chamfer'] as const
export const featureKeys = [...machiningKeys, 'roughness'] as const

/** Reconstruct inherited features. Dimensions always come from the submitted full array. */
export function effectiveStem(input: Stem, parent?: Stem): Stem {
  const segments = input.segments.map((item, index) => {
    const previous = parent?.segments[index]
    const { square = previous?.square, slot = previous?.slot, thread = previous?.thread, chamfer = previous?.chamfer,
      centerHole = previous?.centerHole, roughness = previous?.roughness, designation = previous?.designation, ...base } = item
    return { ...base, ...designation && { designation }, ...square && { square }, ...slot && { slot }, ...thread && { thread },
      ...chamfer && { chamfer: { ...previous?.chamfer, ...chamfer } },
      ...centerHole && { centerHole }, ...roughness && { roughness } }
  })
  const datums = input.datums === undefined ? parent?.datums : input.datums
  return { units: 'mm', segments, ...datums && { datums }, ...input.ruleScope && { ruleScope: input.ruleScope } }
}

export function machiningIssue(item: Segment, terminal: boolean) {
  const { square, thread, slot, diameter, length } = item
  if (machiningKeys.filter(key => item[key]).length > 1) return '同一轴段最多一种加工特征'
  if (item.chamfer) {
    if (!terminal) return '外圆倒角仅可在首段或末段'
    if (item.chamfer.size >= length || item.chamfer.size >= diameter / 2) return '倒角尺寸须小于所在段长和轴段半径'
  }
  if (item.centerHole) {
    if (!terminal) return '中心孔仅可在首段或末段'
    const { diameter: small, outerDiameter: outer, seatDiameter: seat, depth, tipDepth } = item.centerHole
    if (!(diameter > outer && outer > seat && seat > small)) return '轴径须大于保护锥大径，保护锥大径须大于工作锥大径，工作锥大径须大于小径'
    if (microns(depth) + microns(tipDepth) >= microns(length)) return '中心孔圆柱末端深加钻尖深须小于段长'
    const root = Math.sqrt(3)
    if ((outer - seat) / (2 * root) + (seat - small) * root / 2 >= depth) {
      return '中心孔端面至圆柱末端深须大于保护锥与工作锥的轴向长度之和'
    }
  }
  if (!terminal && (square || thread)) return '方头和螺纹仅可在首段或末段'
  if (square && ((square.side !== undefined && square.side * Math.SQRT2 >= diameter) || square.length >= length)) {
    return '方头对角线须小于轴径，铣方长度须小于段长'
  }
  if (slot) {
    if (slot.totalLength <= slot.width || microns(slot.offset) + microns(slot.totalLength) >= microns(length)) {
      return '长圆槽总长须大于槽宽，左右外缘均须在段内'
    }
    if (slot.depth >= diameter / 2 || Math.hypot(slot.width, diameter - 2 * slot.depth) >= diameter) {
      return '槽深须小于半径，槽底两角须在轴段圆内'
    }
  }
  if (!thread) return
  if (thread.pitch >= thread.diameter) return '螺距须小于公称直径'
  if (thread.kind === 'internal') {
    if (thread.drillDiameter >= thread.diameter || thread.diameter >= diameter) return '请核对底孔直径、内螺纹公称直径与轴径'
    if (thread.length >= thread.drillDepth) return '螺纹有效深度须小于底孔圆柱深度'
    if (microns(thread.drillDepth) + microns(thread.tipDepth) >= microns(length)) return '底孔圆柱深度加钻尖深度须小于段长'
  } else if (thread.diameter !== diameter || thread.rootDiameter >= diameter || thread.length >= length) {
    return '外螺纹公称直径须等于轴径，小径须小于轴径，有效长度须小于段长'
  }
}

/** Validate a complete, resolved part, including inherited features after changing a segment. */
export function stemIssue({ segments }: Stem) {
  const ids = new Set<string>()
  let total = 0
  for (const [index, item] of segments.entries()) {
    total += microns(item.length)
    if (total > 1e9) return '阀杆总长超出绘图坐标范围'
    const id = item.id ?? String(index + 1)
    if (ids.has(id)) return '轴段 ID 重复'
    ids.add(id)
    if (item.diameter === segments[index - 1]?.diameter) return '相邻轴段等径，请确认轴肩位置'
    const issue = machiningIssue(item, index === 0 || index === segments.length - 1)
    if (issue) return '第' + String(index + 1) + '段：' + issue
  }
}

/** Compare resolved features so omitted fields inherit, while only an explicit removal may send null. */
export function checkStem(input: unknown, text: string, parent?: { id: string; stem?: Stem }, expected?: Stem) {
  const parsed = stemInput.safeParse(input)
  if (!parsed.success && parsed.error.issues.some(issue => issue.path.includes('datums'))) {
    return '请至少指定一种基准，位置限左端面、右端面或从左起已有的轴肩。仅改图明确清空全部基准时传 null。'
  }
  if (!parsed.success && parsed.error.issues.some(issue => issue.path.includes('roughness'))) {
    return '请按轴段提供外圆粗糙度 Ra 或 Rz、正数值（最多 1000000，至多六位小数）、单位 μm 和材料去除要求。'
  }
  if (!parsed.success && parsed.error.issues.some(issue => issue.path.includes('chamfer'))) {
    return '首末段外圆倒角须提供正数尺寸（mm，精确至整微米）和 45° 角度。'
  }
  if (!parsed.success) return '请按 mm 提供从左至右 2～500 个完整轴段，特征须整组提交，长度精确至整微米。'
  const { parentId, segments } = parsed.data.stem
  if (!isDeepStrictEqual(parsed.data.stem.ruleScope, expected?.ruleScope)) {
    return '方头企标的系列、工序和加工端必须与本次确认的要求一致。'
  }
  if (parentId !== parent?.id) return '阀杆改图须使用本轮指定的 parentId，新绘时省略。'
  const original = parent?.stem?.segments
  if (original && (original.length !== segments.length || segments.some((item, i) => item.id !== original[i]?.id))) {
    return '请保留原轴段数量、顺序和编号，提交完整段序列。'
  }
  const resolved = effectiveStem(parsed.data.stem, parent?.stem)
  const confirmed = expected ? effectiveStem(expected, parent?.stem).datums : parent?.stem?.datums
  if (!isDeepStrictEqual(resolved.datums, confirmed) || (parsed.data.stem.datums === null && expected?.datums !== null)) {
    return '请按已确认的设计、测量、装配基准提交完整 datums，仅改尺寸时省略并继承。'
  }
  if (parent?.stem && isDeepStrictEqual(resolved.segments, original) && isDeepStrictEqual(resolved.datums, parent.stem.datums)) {
    return '轴段参数与原图相同，请核对后再生成。'
  }
  const issue = stemIssue(resolved)
  if (issue) return issue
  const supplied = new Set(text.match(/[A-Za-z][A-Za-z0-9]*/gu))
  for (const [index, item] of segments.entries()) {
    const previous = original?.[index]
    if (item.designation === null && expected?.segments[index]?.designation !== null) return '仅明确取消对应轴段公差时传 null。'
    if (previous && item.designation && item.designation !== previous.designation && !/^[a-z]{1,2}\d{1,2}$/u.test(item.designation)) {
      return '轴公差代号请用小写字母和数字，如 k6。'
    }
    for (const key of featureKeys) {
      if (item[key] === null && expected?.segments[index]?.[key] !== null) return '仅明确取消指定特征时传 null。'
      if (!expected && item[key] && !isDeepStrictEqual(item[key], previous?.[key])) return '请先确认新增或修改的加工特征。'
    }
    if (expected) continue
    if (previous?.designation && !item.designation) return '请保留原轴段的公差代号。'
    if (item.designation && item.designation !== previous?.designation && !supplied.has(item.designation)) {
      return '只能使用用户明确提供的公差代号，请保留大小写。'
    }
  }
  if (expected && !isDeepStrictEqual(resolved, effectiveStem(expected, parent?.stem))) {
    return '请严格保留已确认的轴段、特征、原注法和公差代号，仅修改用户指定的尺寸。'
  }
}
