/** Validate routed manifest calls against the user's request and committed CAD deliveries. */
import { valveRouteViolation, valveSchematics, type ValveSchematicKind } from './cad-valve-schematics.ts'
import { matchesFlange } from './cad-draft-section-recipe.ts'
import type { Session } from '@deepseek-ai/dsh-session'
import { z } from 'zod'
import { drawingHistory, type ReviewSource } from './cad-draft-history.ts'
import type { PairReview } from './cad-draft-pair.ts'
import { blindHoleSchema, blindQuestions, type BlindHole } from './cad-draft-blind-hole.ts'
import { flatnessSchema, type Flatness } from './cad-draft-flatness.ts'
import { positionConflict, positionSchema, type Position } from './cad-draft-position.ts'
import { additionalGroupsSchema, type AdditionalGroups } from './cad-draft-groups.ts'
import { groupRevision } from './cad-draft-group-edit.ts'
import { taperClearance } from './cad-draft-group-clearance.ts'
import { patternRecessQuestions } from './cad-draft-group-recess.ts'
import { taperPinSchema, taperQuestions, type TaperPin } from './cad-draft-taper-pin.ts'
import { counterboreSchema, type Counterbore } from './cad-draft-counterbore.ts'
import { countersinkSchema, sinkQuestions, type Countersink } from './cad-draft-countersink.ts'
import { raisedFaceSchema, type RaisedFace } from './cad-draft-raised-face.ts'
import type { flangeEndView, FlangeChanges } from './cad-draft-flange.ts'
import { checkStem, effectiveStem, stemInput, type Stem } from './cad-draft-stem-input.ts'
import type { StemQuestion } from './cad-draft-stem.ts'
import { deliveredStem } from './cad-draft-stem-rule.ts'
import {
  needsSectionAnswer, retainsSection, sectionInstructions, sectionRecipe, type FlangeDraft, type FlangeSection,
} from './cad-draft-section.ts'

const manifest = z.object({ kind: z.literal('manifest'), input: z.string(), destination: z.literal('cad').optional() })

/**
 * @param input - JSON from a tool call or question reply.
 * @returns The decoded value, or undefined for malformed JSON.
 */
export function parseJson(input: string): unknown {
  try {
    return JSON.parse(input)
  } catch (error) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
}

function manifestInput(args: unknown) {
  const call = manifest.safeParse(args)
  if (call.success) return parseJson(call.data.input)
}

const savedFlange = z.object({
  flange: z.object({
    parentId: z.uuid().optional(), holeCount: z.int().positive(), counterbore: counterboreSchema.nullish(),
    outerDiameter: z.number().positive().optional(), boreDiameter: z.number().nonnegative().optional(),
    pitchDiameter: z.number().positive().optional(), startAngleDegrees: z.number().min(-360).max(360).optional(),
    holeDiameter: z.number().positive().optional(), countersink: countersinkSchema.nullish(),
    thickness: z.number().positive().optional(), raisedFace: raisedFaceSchema.nullish(),
    blindHole: blindHoleSchema.nullish(), flatness: flatnessSchema.nullish(), position: positionSchema.nullish(),
    additionalGroups: additionalGroupsSchema.optional(),
    taperPin: taperPinSchema.nullish(),
  }),
})
export type Parent = {
  id: string
  outerDiameter?: number | undefined
  boreDiameter?: number | undefined
  pitchDiameter?: number | undefined
  startAngleDegrees?: number | undefined
  additionalGroups?: AdditionalGroups
  stem?: Stem
  holeCount?: number
  holeDiameter?: number
  counterbore?: Counterbore
  blindHole?: BlindHole
  taperPin?: TaperPin
  countersink?: Countersink
  thickness?: number
  flatness?: Flatness
  position?: Position
  raisedFace?: RaisedFace
}

function deliveredPart(text: string, args: string, part: '法兰' | '阀杆', versionsById: Map<string, Parent>): Parent | undefined {
  const versions = [...text.matchAll(/^(法兰|阀杆)版本 ID: (\S+)$/gmu)]
  if (versions.length !== 1 || versions[0]?.[1] !== part) return
  const id = z.uuid().safeParse(versions[0][2]).data
  if (!id) return
  const input = manifestInput(parseJson(args))
  if (part === '阀杆') {
    const previous = stemInput.safeParse(input)
    if (!previous.success) return
    const { stem } = previous.data
    const parent = stem.parentId ? versionsById.get(stem.parentId)?.stem : undefined
    if (stem.parentId && (!parent || parent.segments.length !== stem.segments.length
      || stem.segments.some((item, index) => item.id !== parent.segments[index]?.id))) return
    const resolved = deliveredStem(effectiveStem(stem, parent), text)
    if (!resolved) return
    const version = { id, stem: resolved }
    versionsById.set(id, version)
    return version
  }
  const saved = savedFlange.safeParse(input)
  if (!saved.success) return
  const data = saved.data.flange
  const parent = data.parentId ? versionsById.get(data.parentId) : undefined
  const version = flangeParent(id, data, parent)
  if (version) versionsById.set(id, version)
  return version
}

export function flangeParent(id: string, data: z.infer<typeof savedFlange>['flange'], parent?: Parent): Parent | undefined {
  // Inherit only from this version's parent. Explicit null clears the corresponding feature.
  const counterbore = data.counterbore === undefined ? parent?.counterbore : data.counterbore
  const countersink = data.countersink === undefined ? parent?.countersink : data.countersink
  const blindHole = data.blindHole === undefined ? parent?.blindHole : data.blindHole
  const taperPin = data.taperPin === undefined ? parent?.taperPin : data.taperPin
  if ([counterbore, countersink, blindHole, taperPin].filter(Boolean).length > 1) return
  const holeDiameter = data.holeDiameter ?? parent?.holeDiameter
  const raisedFace = data.raisedFace === undefined ? parent?.raisedFace : data.raisedFace
  const thickness = data.thickness ?? parent?.thickness
  const flatness = data.flatness === undefined ? parent?.flatness : data.flatness
  const position = data.position === undefined ? parent?.position : data.position
  if ((flatness || position) && !thickness) return
  if (position?.original && parent?.position?.original && position.original !== parent.position.original) return
  const additionalGroups = data.additionalGroups ?? parent?.additionalGroups
  if (additionalGroups && (additionalGroups.reduce((sum, item) => sum + item.holeCount, data.holeCount) > 1994
    || additionalGroups.some(item => item.taperPin && taperQuestions({ taperPin: item.taperPin }, item.holeDiameter, thickness).length)
    || additionalGroups.some(item => (item.counterbore || item.countersink) &&
      (!thickness || patternRecessQuestions(item, thickness).length))
    || additionalGroups.some(item => item.blindHole && blindQuestions({ blindHole: item.blindHole }, thickness).length))) return
  if (blindHole && blindQuestions({ blindHole }, thickness).length) return
  if (taperPin && (!holeDiameter || taperQuestions({ taperPin }, holeDiameter, thickness).length)) return
  const version = {
    outerDiameter: data.outerDiameter ?? parent?.outerDiameter, boreDiameter: data.boreDiameter ?? parent?.boreDiameter,
    pitchDiameter: data.pitchDiameter ?? parent?.pitchDiameter, startAngleDegrees: data.startAngleDegrees ?? parent?.startAngleDegrees,
    id, holeCount: data.holeCount, ...holeDiameter && { holeDiameter }, ...counterbore && { counterbore },
    ...additionalGroups && { additionalGroups },
    ...taperPin && { taperPin }, ...flatness && { flatness: { ...parent?.flatness, ...flatness } },
    ...position && { position: { ...parent?.position, ...position } },
    ...countersink && { countersink }, ...blindHole && { blindHole }, ...raisedFace && { raisedFace }, ...thickness && { thickness },
  }
  if (position && positionConflict(position, version)) return
  if (additionalGroups && taperClearance(version, [version, ...additionalGroups])) return
  return version
}

/**
 * @param session - Current conversation. Fork parents have a separate desktop result store.
 * @param part - Part requested for revision.
 * @param lookup - Only an explicit null permits reuse of the conversation delivery.
 * @returns The desktop parent or the last matching conversation delivery since the latest upload.
 */
export async function savedDrawing(session: Session, part: '法兰' | '阀杆',
  lookup?: (source: ReviewSource) => Promise<Parent | null | undefined>): Promise<Parent | undefined> {
  const events = await session.readEvents(session.inheritedEventCount)
  const { delivery, source } = drawingHistory(events, part, deliveredPart)
  if (!source || !lookup || part !== '法兰') return delivery
  const parent = await lookup(source)
  return parent === null ? delivery : parent
}

/** A route is specific to one user message, including its resolved revision parent. */
export type DrawingRequest =
  | { route: ValveSchematicKind }
  | { route: 'manifest'; flange?: ReturnType<typeof flangeEndView> }
  | FlangeSection
  | FlangeDraft
  | PairReview
  | {
    route: 'flange-revision'
    changes: FlangeChanges
    parent?: Parent
    reviewMatched?: boolean
    upload?: { format: 'dwg' | 'dxf'; digest?: string; issue?: string }
  }
  | { route: 'stem' | 'stem-revision'; text: string; parent?: Parent; expected?: Stem }
  | StemQuestion
  | { route: 'complex-stem' }

function flangeParameters(request: DrawingRequest) {
  if (request.route === 'manifest' || request.route === 'flange-draft') return request.flange
  if (request.route === 'flange-revision' && request.parent) {
    const { parent, changes } = request
    const group = groupRevision(parent, changes)
    if (group) return typeof group === 'string' ? undefined : 'route' in group ? sectionRecipe(group) : group
    const { counterboreDepth, countersink, removeRecess, raisedFace, thickness, holeDiameter } = changes
    const edit = { parentId: parent.id, holeCount: changes.holeCount ?? parent.holeCount,
      ...parent.additionalGroups && { additionalGroups: parent.additionalGroups },
      ...changes.pitchDiameter && { pitchDiameter: changes.pitchDiameter },
      ...changes.startAngleDegrees !== undefined && { startAngleDegrees: changes.startAngleDegrees },
      ...changes.direction !== undefined && { direction: changes.direction },
      ...thickness && { thickness }, ...holeDiameter && { holeDiameter },
      ...changes.flatness === null && { flatness: null }, ...changes.position === null && { position: null } }
    if (changes.blindHole === null) return { ...edit, blindHole: null }
    if (changes.taperPin === null) return { ...edit, taperPin: null }
    if (removeRecess) return parent.countersink ? { ...edit, countersink: null } : { ...edit, counterbore: null }
    if (countersink === null) return { ...edit, countersink: null }
    if (countersink) {
      const { diameter, angleDegrees, face } = { ...parent.countersink, ...countersink }
      return { ...edit, countersink: { diameter, angleDegrees, face } }
    }
    if (raisedFace === null) return { ...edit, raisedFace: null }
    if (raisedFace) return { ...edit, raisedFace: { ...parent.raisedFace, ...raisedFace } }
    if (counterboreDepth === undefined) return edit
    if (counterboreDepth === null) return { ...edit, counterbore: null }
    if (parent.counterbore) return { ...edit, counterbore: { ...parent.counterbore, depth: counterboreDepth } }
  }
}

/** Bind an incomplete feature edit to its saved version through clarification. */
export function pendingSectionEdit(request: DrawingRequest): FlangeSection | undefined {
  if (request.route !== 'flange-revision' || !request.parent?.holeCount) return
  const { parent, changes } = request
  const group = groupRevision(parent, changes)
  if (group) return typeof group !== 'string' && 'route' in group && needsSectionAnswer(group) ? group : undefined
  if (!changes.raisedFace && !changes.countersink && !changes.fullSection) return
  // Feature-bearing parents need the normal revision checks against the corrected thickness.
  if (changes.thicknessIssue && (parent.raisedFace || [parent, ...parent.additionalGroups ?? []]
    .some(item => item.counterbore || item.countersink || item.blindHole || item.taperPin))) return
  if (changes.countersink && parent.counterbore) return
  const pending: FlangeSection = {
    route: 'flange-section', flange: undefined, generic: false,
    thickness: changes.thicknessIssue ? undefined : changes.thickness ?? parent.thickness,
    ...changes.thicknessIssue && { thicknessIssue: changes.thicknessIssue },
    ...changes.raisedFace && { raisedFace: { ...parent.raisedFace, ...changes.raisedFace } },
    ...changes.countersink && { countersink: { ...parent.countersink, ...changes.countersink } },
    revision: {
      parentId: parent.id, holeCount: request.parent.holeCount, holeDiameter: parent.holeDiameter,
      ...changes.fullSection && { thicknessOnly: true },
      ...parent.additionalGroups && { additionalGroups: parent.additionalGroups, geometry: parent },
      inheritedThickness: changes.thickness === undefined && !changes.thicknessIssue ? parent.thickness : undefined,
    },
  }
  if (needsSectionAnswer(pending)) return pending
}

/**
 * @param request - Current routed request.
 * @returns A clarification when the drawing context cannot be identified.
 */
export function missingDrawingContext(request: DrawingRequest) {
  if (request.route === 'pair-review') return request.message
  if (request.route === 'flange-revision' && request.upload?.issue) return request.upload.issue
  if (request.route === 'flange-draft' && !request.flange) return '请确认当前图纸和完整端视参数。'
  if (request.route === 'flange-revision' && !request.parent) return '请用户在原会话选择已保存的法兰版本。'
  if (request.route === 'flange-revision' && request.parent) {
    const { changes, parent } = request
    if (changes.thicknessIssue) return changes.thicknessIssue + '请用完整的基体净厚改版指令，不含凸台高度。'
    if (changes.fullSection && parent.raisedFace) return '请明确法兰基体净厚，不含凸台高度。'
    if (changes.fullSection && !changes.thickness && parent.thickness) return '该版已有 A-A 全剖，请明确要修改的厚度。'
    if (changes.thickness && parent.counterbore && changes.thickness <= parent.counterbore.depth) {
      return '法兰厚度必须大于圆柱沉孔深度。'
    }
    if (changes.recessIssue) return changes.recessIssue
    const group = groupRevision(parent, changes)
    if (typeof group === 'string') return group
    if (group) return 'route' in group && needsSectionAnswer(group) ? sectionInstructions(group) : undefined
    if (changes.removeRecess && !parent.countersink && !parent.counterbore) return '当前版本未确认沉孔，请选择带沉孔的法兰版本。'
    if (changes.countersink === null && !parent.countersink) return '当前版本未确认锥形沉孔，请选择带锥形沉孔的法兰版本。'
    if (changes.countersink && parent.counterbore) return '同组通孔不能混用圆柱沉孔与锥形沉孔，请先确认取消圆柱沉孔。'
    if (parent.countersink && changes.counterboreDepth !== undefined) {
      return '当前版本为锥形沉孔，深度由大径和全角计算。请确认要修改的尺寸或明确取消锥形沉孔。'
    }
    if (parent.countersink && (changes.holeDiameter || changes.thickness)
      && sinkQuestions(parent.countersink, changes.holeDiameter ?? parent.holeDiameter, changes.thickness ?? parent.thickness).length) {
      return '改后锥形沉孔与通孔直径或厚度冲突，请核对大径、全角及厚度。'
    }
    const pending = pendingSectionEdit(request)
    if (pending) return sectionInstructions(pending)
  }
  if (request.route === 'flange-revision' && request.changes.counterboreDepth !== undefined && !request.parent?.counterbore) {
    return '当前版本未确认沉孔，请先选择带沉孔的法兰版本。'
  }
  if (request.route === 'flange-revision' && request.changes.raisedFace !== undefined) {
    const { changes, parent } = request
    if (!changes.raisedFace && !parent?.raisedFace) return '当前版本未确认凸台，请选择带凸台密封面的法兰版本。'
  }
  if (request.route === 'stem-revision' && !request.parent) return '请用户在原会话选择已保存的阀杆版本并确认完整轴段。'
}

/**
 * @param request - Current request after resolving prior tool results.
 * @returns Instructions for this step's logged user context.
 */
export function drawingInstructions(request: DrawingRequest): string {
  if (request.route === 'pair-review') return request.message
  const question = missingDrawingContext(request)
  if (question) return question + '本轮只询问，不出图，不猜测版本 ID。'
  if (request.route === 'flange-section') return sectionInstructions(request)
  if (request.route === 'ball-valve' || request.route === 'globe-valve') return valveSchematics[request.route].instructions
  const flange = flangeParameters(request)
  if (flange) {
    let action = '按用户给定的法兰参数新绘。'
    if (request.route === 'flange-revision') action = '仅修改指定参数，省略的字段继承原法兰版本。'
    if (request.route === 'flange-revision' && request.changes.fullSection) action = '沿用原版法兰，仅修改厚度并生成 A-A 全剖。'
    if (request.route === 'flange-draft') {
      action = '用户已确认只出端视草稿。交付时注明“仅端视草稿，未生成剖视图”。'
      if (request.deferredCounterbore) action += '注明沉孔待补充确认，草稿仅画通孔。'
    }
    return action + '调用 halv_cad_draft，kind=manifest，input 使用以下 JSON 字符串：' + JSON.stringify({ flange })
  }
  if (request.route === 'stem-question') {
    return '仅询问以下缺项，禁止猜测或简化结构。使用 ask_user_question ' + JSON.stringify({ questions: [request.question] })
      + '。问答工具不可用时直接提出同一问题，跳过或超时请等待用户补充。'
  }
  if (request.route === 'complex-stem') return '用通用 manifest 保留全部结构和原注法，禁止简化为 stem 轴段。缺少特征尺寸先询问。'
  if (request.route === 'stem' || request.route === 'stem-revision') {
    const base = request.parent ? '沿用原阀杆 parentId=' + request.parent.id + '，提交改后完整轴段。' : '新绘时省略 parentId。'
    if (request.expected) {
      return base + '保留未修改的原注法及公差代号。调用 halv_cad_draft，kind=manifest，input 使用以下 JSON 字符串：'
        + JSON.stringify({ stem: request.expected })
    }
    return '使用 manifest 的 stem 参数。' + base + '从左至右保留各段尺寸及已给公差代号，缺项先询问，禁止推算公差。'
  }
  return '使用 halv_cad_draft 的 manifest 新绘，保留用户尺寸，不套用样例。普通法兰端视图使用 flange 参数，缺少关键尺寸、首孔方向或编号方向时集中询问。'
}

/**
 * @param request - User intent with its session-owned parent if available.
 * @param args - Immutable tool arguments already recorded by the agent loop.
 * @returns A corrective denial message, or undefined to continue normal tool policy.
 */
export function drawingViolation(request: DrawingRequest, args: unknown): string | undefined {
  const kind = args && typeof args === 'object' && 'kind' in args ? args.kind : undefined
  if (request.route === 'ball-valve' || request.route === 'globe-valve') return valveRouteViolation(request.route, kind)
  if (kind !== 'manifest') {
    return '请用 manifest 保留本次绘图要求。'
  }
  if (request.route === 'manifest' && !request.flange) return
  const input = manifestInput(args)
  if (request.route === 'flange-section') {
    if (needsSectionAnswer(request)) return sectionInstructions(request)
    const valid = request.generic ? retainsSection(request, input) : matchesFlange(input, sectionRecipe(request))
    return valid ? undefined : sectionInstructions(request)
  }
  if (request.route === 'complex-stem') {
    if (!input || typeof input !== 'object' || !('entities' in input) || 'stem' in input) return drawingInstructions(request)
    return
  }
  if (request.route === 'stem-question') return drawingInstructions(request)
  if (request.route === 'stem' || request.route === 'stem-revision') {
    return missingDrawingContext(request) ?? checkStem(input, request.text, request.parent, request.expected)
  }
  if (missingDrawingContext(request) || !matchesFlange(input, flangeParameters(request))) return drawingInstructions(request)
}
