import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { blindHoleSchema } from './cad-draft-blind-hole.ts'
import { counterboreSchema } from './cad-draft-counterbore.ts'
import { countersinkSchema } from './cad-draft-countersink.ts'
import { flatnessSchema } from './cad-draft-flatness.ts'
import { positionSchema } from './cad-draft-position.ts'
import { replaceGroupFeature } from './cad-draft-group-recess.ts'
import { groupRecipe } from './cad-draft-groups.ts'
import { raisedFaceSchema } from './cad-draft-raised-face.ts'
import type { FlangeSection } from './cad-draft-section.ts'
import { needsSectionAnswer, sectionQuestion, thicknessQuestion } from './cad-draft-section-question.ts'
import { taperPinSchema } from './cad-draft-taper-pin.ts'

/** Only a fully confirmed standard full section may use the Main flange template. */
export function sectionRecipe(request: FlangeSection) {
  if (request.generic || needsSectionAnswer(request)) return
  const controls = {
    ...request.flatness && { flatness: flatnessSchema.parse(request.flatness) },
    ...request.position && { position: positionSchema.parse(request.position) },
  }
  if (request.groups) {
    const groups = groupRecipe(request.groups)
    if (groups) return { ...groups, ...controls }
    return
  }
  const { flange, thickness, counterbore, countersink, blindHole, taperPin, raisedFace, revision } = request
  if (revision) {
    const { parentId, holeCount, inheritedThickness } = revision
    const edit = { parentId, holeCount, ...thickness !== inheritedThickness && { thickness },
      ...revision.additionalGroups && { additionalGroups: revision.additionalGroups },
      ...!revision.targetId && revision.clear && { [revision.clear]: null } }
    if (request.flatness || request.position) return { ...edit, ...controls }
    if (revision.targetId && revision.additionalGroups) {
      return { ...edit, additionalGroups: replaceGroupFeature(revision.additionalGroups, revision.targetId, request) }
    }
    if (taperPin) return { ...edit, taperPin: taperPinSchema.parse(taperPin) }
    if (blindHole) return { ...edit, blindHole: blindHoleSchema.parse(blindHole) }
    if (counterbore) return { ...edit, counterbore: counterboreSchema.parse(counterbore) }
    if (countersink) {
      const { diameter, angleDegrees, face } = countersinkSchema.parse(countersink)
      return { ...edit, countersink: { diameter, angleDegrees, face } }
    }
    return revision.thicknessOnly ? edit : { ...edit, raisedFace: raisedFaceSchema.parse(raisedFace) }
  }
  if (!flange) return
  return {
    ...flange, thickness, ...controls,
    ...taperPin && { taperPin: taperPinSchema.parse(taperPin) },
    ...blindHole && { blindHole: blindHoleSchema.parse(blindHole) },
    ...counterbore && { counterbore: counterboreSchema.parse(counterbore) },
    ...countersink && { countersink: countersinkSchema.parse(countersink) },
    ...raisedFace && { raisedFace: raisedFaceSchema.parse(raisedFace) },
  }
}

/** @param request - Requested views and confirmed dimensions.
 * @returns Logged instructions for the current decision, without any assumed dimensions.
 */
export function sectionInstructions(request: FlangeSection): string {
  if ((request.groups || request.flange || request.pendingEnd || request.revision) && needsSectionAnswer(request)) {
    const question = sectionQuestion(request)
    const prompt = question === thicknessQuestion ? '端视参数已齐，只询问法兰厚度一次。' : '仅确认以下缺项或冲突。'
    return prompt + '使用 ask_user_question ' + JSON.stringify({ questions: [question] })
      + '。问答工具不可用时直接提出同一问题。跳过或超时请等待用户补充，禁止重复询问、补厚度或自行改为单端视。'
  }
  if (request.thickness === undefined && !request.groups) return '请集中确认法兰厚度及其余缺失的端视和剖视参数，禁止猜测或只出端视。'
  if (!request.generic) {
    let action = request.thickness ? '按已确认参数生成端视图和 A-A 全剖视图。' : '生成端视图。'
    if (request.revision) action = '按已确认参数修改原版法兰。'
    if (request.position) action += '位置度按指定孔组和基准顺序照录，待工程复核。'
    return action + '调用 halv_cad_draft，kind=manifest，input 使用以下 JSON 字符串：'
      + JSON.stringify({ flange: sectionRecipe(request) })
  }
  const dimensions = request.flange ? JSON.stringify(request.flange) : '按原要求，缺项先询问'
  return '法兰厚度 ' + String(request.thickness) + ' mm。必须用通用 manifest 的 entities 保留端视图和原剖视要求，禁止套用 flange。'
    + '端视参数：' + dimensions + '。用 SECTION 图层绘制剖视轮廓及厚度 linear_dimension，expected 填已确认的厚度。'
}

/** @returns Whether the model preserved all confirmed fields and the exact order of arrays. */
export function matchesFlange(input: unknown, flange: object | undefined) {
  if (!flange) return false
  if (isDeepStrictEqual(input, { flange })) return true
  // A positive bore already identifies an ordinary flange, with or without its optional tag.
  return 'boreDiameter' in flange && typeof flange.boreDiameter === 'number' && flange.boreDiameter > 0
    && isDeepStrictEqual(input, { flange: { ...flange, kind: 'bored' } })
}

const sectionManifest = z.object({
  version: z.literal(1), units: z.literal('mm'), flange: z.never().optional(), stem: z.never().optional(),
  entities: z.array(z.object({ type: z.string(), layer: z.string().optional(), expected: z.number().optional() })).min(1).max(2000),
})

/**
 * @param request - Confirmed flange requirements.
 * @param input - Untrusted generic manifest. Main validates geometry and dimension projections.
 * @returns Whether the manifest includes an end view, a section profile and its thickness dimension.
 */
export function retainsSection(request: FlangeSection, input: unknown): boolean {
  const parsed = sectionManifest.safeParse(input)
  if (!parsed.success || request.thickness === undefined) return false
  const section = parsed.data.entities.filter(item => /^(?:SECTION|剖视|剖面)/iu.test(item.layer ?? ''))
  return parsed.data.entities.some(item => item.type === 'circle')
    && section.some(item => item.type === 'line' || item.type === 'polyline')
    && section.some(item => item.type === 'linear_dimension' && item.expected === request.thickness)
}
