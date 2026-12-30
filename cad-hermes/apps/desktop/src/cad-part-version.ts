import { z } from 'zod'
import { revisedGroups } from './cad-flange-groups.ts'
import { flangeManifest, flangeRecipe, type FlangeVersion } from './cad-flange-manifest.ts'
import { stemDatums, stemFitDesignation, stemRecipe, stemSegment } from './cad-stem-model.ts'
import { stemFeatureChanges } from './cad-stem-features.ts'
import { stemManifest } from './cad-stem-manifest.ts'
import { resolveSquareRule } from './cad-rule.ts'
import { ruleScope, squareRule, type RuleScope, type SquareRule } from './cad-rule-contract.ts'

function sameScope(left: RuleScope, right: RuleScope) {
  return left.series === right.series && left.operation === right.operation && left.end === right.end
}

function endIndex(scope: RuleScope, count: number) {
  return scope.end === 'left' ? 0 : count - 1
}

/** A scope without a release preserves an explicit lookup with no applicable rule. */
export const stemVersion = z.strictObject({
  drawingId: z.uuid(),
  parentId: z.uuid().optional(),
  recipe: stemRecipe,
  ruleScope: ruleScope.optional(),
  squareRule: squareRule.optional(),
}).refine(({ recipe, ruleScope: scope, squareRule: rule }) => {
  if (!scope) return !rule
  const square = recipe.segments[endIndex(scope, recipe.segments.length)]?.square
  return !!square && (!rule || (sameScope(scope, rule) && rule.side === square.side))
}, '阀杆方头与企标快照的适用范围或对边尺寸不匹配。')
export type StemVersion = z.infer<typeof stemVersion>

type Parts = { flange?: FlangeVersion; stem?: StemVersion }
type ReadPart = (sessionId: string, jobId: string) => Promise<Parts | undefined>

/** A revision removes an existing recess or raised face only on explicit null. */
export const flangeHoleFields = {
  holeCount: flangeRecipe.shape.holeCount,
  additionalGroups: flangeRecipe.shape.additionalGroups,
  startAngleDegrees: flangeRecipe.shape.startAngleDegrees.optional(),
  direction: flangeRecipe.shape.direction.optional(),
  holeDiameter: flangeRecipe.shape.holeDiameter.optional(),
  pitchDiameter: flangeRecipe.shape.pitchDiameter.optional(),
  thickness: flangeRecipe.shape.thickness,
  flatness: flangeRecipe.shape.flatness.nullable(),
  position: flangeRecipe.shape.position.nullable(),
  blindHole: flangeRecipe.shape.blindHole.nullable(),
  taperPin: flangeRecipe.shape.taperPin.nullable(),
  counterbore: flangeRecipe.shape.counterbore.nullable(),
  countersink: flangeRecipe.shape.countersink.unwrap().omit({ original: true }).nullish(),
  raisedFace: flangeRecipe.shape.raisedFace.nullable(),
}
const flangeInput = z.strictObject({
  flange: z.union([flangeRecipe, z.strictObject({ parentId: z.uuid(), ...flangeHoleFields })]),
})
const stemRevision = z.strictObject({
  parentId: z.uuid(), units: z.literal('mm'),
  datums: stemDatums.nullish(),
  segments: z.array(stemSegment.extend({
    ...stemFeatureChanges,
    designation: stemSegment.shape.designation.nullable(),
  })).min(2).max(500),
})
const scopedSegment = stemSegment.extend({
  square: stemSegment.shape.square.unwrap().partial({ side: true }).optional(),
})
const scopedStem = z.strictObject({
  units: z.literal('mm'), segments: z.array(scopedSegment).min(2).max(500), ruleScope,
  datums: stemDatums.optional(),
})
const stemInput = z.strictObject({ stem: z.union([stemRecipe, scopedStem, stemRevision]) })

function checkSide(rule: SquareRule, side: number, original: string | undefined, revision: boolean) {
  if (side === rule.side) return
  const end = rule.end === 'left' ? '左端' : '右端'
  const delta = Math.abs(Math.round(side * 1000) - Math.round(rule.side * 1000)) / 1000
  const basis = revision ? '改图输入' : '合同或原图输入'
  const source = revision ? '原图冻结企标' : '企标'
  const solution = revision
    ? '请保留原图对边尺寸。需要变更时请核实例外后另建图纸。'
    : '请核对合同和原图，确认采用企标后更正对边尺寸，或确认例外后取消选用企标。'
  throw new Error(`${end}方头对边冲突：${basis}${original ? '（' + original + '）' : ''} □${side} mm，` +
    `${source}（${rule.series} · ${rule.operation} · 版本 ${rule.version} · ${rule.location}）□${rule.side} mm，` +
    `相差 ${delta} mm。${solution}`)
}

async function scopedVersion(input: z.infer<typeof scopedStem>, drawingId: string, prior?: Parts) {
  const { ruleScope: scope, units, segments } = input
  const end = scope.end === 'left' ? '左端' : '右端'
  const target = endIndex(scope, segments.length)
  const square = segments[target]?.square
  if (!square) throw new Error(`选用的${end}缺少方头，请核对方头位置、长度和转角。`)
  if (segments.some((item, i) => i !== target && item.square && item.square.side === undefined)) {
    throw new Error(`企标仅适用于${end}，请补填其他方头的对边尺寸（mm）。`)
  }
  if (prior && (!prior.stem?.ruleScope || !sameScope(scope, prior.stem.ruleScope))) {
    throw new Error('该请求已关联其他图纸，请核对后重新提交。')
  }
  // Replay both hits and misses from the saved version, even after a release or rollback.
  const rule = prior ? prior.stem?.squareRule : await resolveSquareRule(scope)
  if (rule) {
    if (square.side === undefined) square.side = rule.side
    else checkSide(rule, square.side, square.original, false)
  } else if (square.side === undefined) {
    throw new Error(`${scope.series} · ${scope.operation} · ${end}未命中生效企标，请补填方头对边尺寸（mm）。`)
  }
  const recipe = { units, segments, ...(input.datums && { datums: input.datums }) }
  return stemVersion.parse({ drawingId, recipe, ruleScope: scope, ...(rule && { squareRule: rule }) })
}

function revisedRecipe(parent: StemVersion, changes: z.infer<typeof stemRevision>) {
  const { recipe: original, ruleScope: scope, squareRule: rule } = parent
  if (original.segments.length !== changes.segments.length) throw new Error('改尺寸时请保留原轴段数量、顺序和编号。')
  const segments = changes.segments.map((item, index) => {
    const prior = original.segments[index]
    if (!prior || item.id !== prior.id) throw new Error('改尺寸时请保留原轴段数量、顺序和编号。')
    if (item.centerHole?.original && prior.centerHole?.original && item.centerHole.original !== prior.centerHole.original) {
      throw new Error('改图须保留中心孔原注法，请在对应端的尺寸字段中填写新要求。')
    }
    const centerHole = item.centerHole ? { ...prior.centerHole, ...item.centerHole } : prior.centerHole
    if (item.chamfer?.original && prior.chamfer?.original && item.chamfer.original !== prior.chamfer.original) {
      throw new Error('改图须保留倒角原注法，请修改倒角尺寸。')
    }
    const chamfer = item.chamfer ? { ...prior.chamfer, ...item.chamfer } : prior.chamfer
    // Full segment submissions may repeat a legacy fit. Only a changed code is new input.
    const { designation = prior.designation, ...segment } = item
    if (designation != null && designation !== prior.designation) stemFitDesignation.parse(designation)
    return {
      ...segment,
      ...(designation != null && { designation }),
      centerHole: item.centerHole === null ? undefined : centerHole,
      chamfer: item.chamfer === null ? undefined : chamfer,
      thread: item.thread === null ? undefined : item.thread ?? prior.thread,
      square: item.square === null ? undefined : item.square ?? prior.square,
      slot: item.slot === null ? undefined : item.slot ?? prior.slot,
      roughness: item.roughness === null ? undefined : item.roughness ?? prior.roughness,
    }
  })
  if (scope) {
    const square = segments[endIndex(scope, segments.length)]?.square
    if (!square) throw new Error('原图已选用方头企标范围，请保留该端方头或另建图纸。')
    if (rule) checkSide(rule, square.side, square.original, true)
  }
  const datums = changes.datums === undefined ? original.datums : changes.datums
  return stemRecipe.parse({ units: original.units, segments, ...(datums && { datums }) })
}

/**
 * Only Main resolves the original drawing identity, always within the current session.
 * @param request Parsed drawing request or manifest.
 * @param sessionId Session owning the selected parent.
 * @param requestId Version to create or replay.
 * @param read Lookup of the selected version in this session.
 * @param prior Saved result for this request, used to replay an explicit rule lookup.
 * @returns Resolved part parameters or an empty object for a generic drawing.
 */
export async function resolvePart(request: unknown, sessionId: string, requestId: string, read?: ReadPart,
  prior?: Parts): Promise<Parts> {
  if (!request || typeof request !== 'object') return {}
  if ('flange' in request) {
    const data = flangeInput.parse(request).flange
    if (!('parentId' in data)) return { flange: { drawingId: requestId, recipe: data } }
    if (data.parentId.toLowerCase() === requestId.toLowerCase()) throw new Error('改图需要独立的版本编号。')
    const selected = await read?.(sessionId, data.parentId)
    if (!selected?.flange || ('jobId' in selected && selected.jobId !== data.parentId)) {
      throw new Error('原法兰版本不可用，请重新选择图纸。')
    }
    const { drawingId, recipe: original } = selected.flange
    const position = data.position ? { ...original.position, ...data.position } : original.position
    if (data.position?.original && original.position?.original && data.position.original !== original.position.original) {
      throw new Error('改图须保留位置度原注法。')
    }
    const flatness = data.flatness ? { ...original.flatness, ...data.flatness } : original.flatness
    if (data.flatness?.original && original.flatness?.original && data.flatness.original !== original.flatness.original) {
      throw new Error('改图须保留平面度原注法，请修改受控面和公差值。')
    }
    const taperPin = data.taperPin ? { ...original.taperPin, ...data.taperPin } : original.taperPin
    if (data.taperPin?.original && original.taperPin?.original && data.taperPin.original !== original.taperPin.original) {
      throw new Error('改图须保留锥销孔原注法，请修改锥度、基准端和引用规格。')
    }
    const blindHole = data.blindHole ? { ...original.blindHole, ...data.blindHole } : original.blindHole
    if (data.blindHole?.original && original.blindHole?.original && data.blindHole.original !== original.blindHole.original) {
      throw new Error('改图须保留盲孔原注法，请将新要求填写到加工面和深度参数中。')
    }
    const counterbore = data.counterbore ? { ...original.counterbore, ...data.counterbore } : original.counterbore
    if (data.counterbore?.original && original.counterbore?.original && data.counterbore.original !== original.counterbore.original) {
      throw new Error('改图须保留圆柱沉孔原注法，请修改加工面、直径或深度。')
    }
    const countersink = data.countersink ? { ...original.countersink, ...data.countersink } : original.countersink
    const recipe = flangeRecipe.parse({
      ...original,
      holeCount: data.holeCount,
      additionalGroups: revisedGroups(original.additionalGroups, data.additionalGroups),
      startAngleDegrees: data.startAngleDegrees ?? original.startAngleDegrees,
      direction: data.direction ?? original.direction,
      holeDiameter: data.holeDiameter ?? original.holeDiameter,
      pitchDiameter: data.pitchDiameter ?? original.pitchDiameter,
      thickness: data.thickness ?? original.thickness,
      flatness: data.flatness === null ? undefined : flatness,
      position: data.position === null ? undefined : position,
      blindHole: data.blindHole === null ? undefined : blindHole,
      taperPin: data.taperPin === null ? undefined : taperPin,
      counterbore: data.counterbore === null ? undefined : counterbore,
      countersink: data.countersink === null ? undefined : countersink,
      raisedFace: data.raisedFace === null ? undefined : data.raisedFace ?? original.raisedFace,
    })
    if (JSON.stringify(recipe) === JSON.stringify(flangeRecipe.parse(original))) {
      throw new Error('法兰参数与原图相同，请修改孔组、厚度、沉孔、凸台密封面、平面度或位置度。')
    }
    return { flange: { drawingId, parentId: data.parentId, recipe } }
  }
  if ('stem' in request) {
    const data = stemInput.parse(request).stem
    if ('ruleScope' in data) return { stem: await scopedVersion(data, requestId, prior) }
    if (!('parentId' in data)) return { stem: { drawingId: requestId, recipe: data } }
    const { parentId } = data
    if (parentId.toLowerCase() === requestId.toLowerCase()) throw new Error('改图需要独立的版本编号。')
    const selected = await read?.(sessionId, parentId)
    if (!selected?.stem || ('jobId' in selected && selected.jobId !== parentId)) {
      throw new Error('原阀杆版本不可用，请重新选择图纸。')
    }
    const parent = stemVersion.parse(selected.stem)
    const recipe = revisedRecipe(parent, data)
    if (JSON.stringify(parent.recipe) === JSON.stringify(recipe)) {
      throw new Error('轴段参数与原图相同，请核对后再生成。')
    }
    return { stem: { drawingId: parent.drawingId, parentId, recipe,
      ...(parent.ruleScope && { ruleScope: parent.ruleScope }),
      ...(parent.squareRule && { squareRule: parent.squareRule }) } }
  }
  return {}
}

export function partManifest({ flange, stem }: Parts, input: string) {
  if (flange) return JSON.stringify(flangeManifest(flange))
  if (stem) return JSON.stringify(stemManifest(stem.recipe, stem.drawingId, stem.squareRule))
  return input
}
