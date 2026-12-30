/** Construct and verify a single clarification against the current drawing request. */
import { z } from 'zod'
import { groupQuestions } from './cad-draft-groups.ts'
import { revisionClearance } from './cad-draft-group-clearance.ts'
import { blindFaceLabel, blindQuestions } from './cad-draft-blind-hole.ts'
import { taperDatumLabel, taperFaceLabel, taperOpenings, taperPinSchema, taperQuestions } from './cad-draft-taper-pin.ts'
import { counterboreQuestions } from './cad-draft-counterbore.ts'
import { sinkQuestions } from './cad-draft-countersink.ts'
import { endViewQuestion } from './cad-draft-flange.ts'
import { flatnessQuestion, flatnessQuestions } from './cad-draft-flatness.ts'
import { positionQuestion } from './cad-draft-position.ts'
import { raisedFaceQuestions } from './cad-draft-raised-face.ts'
import type { FlangeSection } from './cad-draft-section.ts'
import type { StemQuestion } from './cad-draft-stem.ts'

export function faceQuestions(request: FlangeSection) {
  if (!request.raisedFace) return []
  if (request.taperPin && request.flange && request.thickness) {
    const pin = taperPinSchema.safeParse(request.taperPin)
    if (pin.success) {
      const sizes = taperOpenings(pin.data, request.flange.holeDiameter, request.thickness)
      const holeDiameter = request.raisedFace.face === pin.data.face ? sizes.large : sizes.small
      return raisedFaceQuestions(request.raisedFace, { ...request.flange, holeDiameter })
    }
  }
  const opposite = !!request.blindHole?.face && request.blindHole.face !== request.raisedFace.face
  return raisedFaceQuestions(request.raisedFace, request.flange, request.counterbore ?? request.countersink, opposite)
}

const draftLabel = '只出端视草稿'
export const thicknessQuestion = {
  id: 'flange_thickness',
  question: '法兰厚度是多少 mm？用于确定剖视图两端面距离。可输入厚度，或选择只出端视草稿。',
  options: [{ label: draftLabel }],
}
const counterboreLabels = {
  face: '沉孔加工面（正面或背面）',
  diameter: '沉孔直径（须大于通孔直径）',
  depth: '沉孔深度（须大于零且小于法兰厚度）',
}
const sinkLabels = {
  thickness: '法兰厚度最多支持 8 位小数，请重新输入厚度',
  face: '锥形沉孔加工面（正面或背面）',
  diameter: '锥形沉孔大径（须大于通孔直径）',
  angleDegrees: '锥形沉孔全角（大于 0° 且小于 180°，最多 8 位小数）',
  penetration: '锥形沉孔会穿透，请核对大径、全角或法兰厚度',
}
const faceLabels = {
  face: '凸台工作面（正面或背面）',
  diameter: '凸台直径（大于内孔、小于法兰外径，且与工作面孔组留有间隙）',
  height: '凸台高度',
}

export function recessQuestions(request: FlangeSection) {
  if (request.countersink) {
    const hole = request.flange?.holeDiameter ?? request.revision?.holeDiameter
    return sinkQuestions(request.countersink, hole, request.thickness)
  }
  const hole = request.flange?.holeDiameter ?? request.revision?.holeDiameter
  if (request.generic || !request.counterbore || !hole) return []
  return counterboreQuestions(request.counterbore, hole, request.thickness)
}

/** Whether this turn must wait for dimensions instead of exposing the drawing tool. */
export function needsSectionAnswer(request: FlangeSection): boolean {
  if (positionQuestion(request)) return true
  if (flatnessQuestions(request).length) return true
  if (request.groups) return groupQuestions(request.groups).length > 0
  return !!request.pendingEnd || !!request.recessIssue || request.thickness === undefined
    || (!!request.taperPin && (request.generic ||
      taperQuestions(request, request.flange?.holeDiameter ?? request.revision?.holeDiameter, request.thickness).length > 0))
    || (!!request.blindHole && request.generic) || blindQuestions(request, request.thickness).length > 0
    || recessQuestions(request).length > 0 || faceQuestions(request).length > 0 || !!revisionClearance(request)
}

export function sectionError(request: FlangeSection) {
  if (positionQuestion(request)) return 'CAD_FLANGE_POSITION_REQUIRED'
  if (flatnessQuestions(request).length) return 'CAD_FLANGE_FLATNESS_REQUIRED'
  if (request.groups) return 'CAD_FLANGE_GROUPS_REQUIRED'
  if (request.pendingEnd) return 'CAD_FLANGE_END_REQUIRED'
  if (request.taperPin) return 'CAD_FLANGE_TAPER_PIN_REQUIRED'
  if (request.blindHole) return 'CAD_FLANGE_BLIND_HOLE_REQUIRED'
  if (request.raisedFace) return 'CAD_FLANGE_RAISED_FACE_REQUIRED'
  if (request.recessIssue || (request.countersink && request.thickness !== undefined)) return 'CAD_FLANGE_COUNTERSINK_REQUIRED'
  return request.thickness === undefined ? 'CAD_FLANGE_THICKNESS_REQUIRED' : 'CAD_FLANGE_COUNTERBORE_REQUIRED'
}

export function sectionQuestion(request: FlangeSection | StemQuestion) {
  if (request.route === 'stem-question') return request.question
  const control = positionQuestion(request) ?? flatnessQuestion(request)
  if (control) return control
  if (request.revision?.thicknessOnly) {
    const question = request.thicknessIssue ?? '原版法兰的厚度是多少 mm？用于补画 A-A 全剖。'
    return { id: 'flange_thickness', question, options: [] }
  }
  if (request.groups) {
    return { id: 'flange_groups', question: '请确认' + groupQuestions(request.groups).join('、') + '，长度单位 mm，角度单位 °。', options: [] }
  }
  const interference = revisionClearance(request)
  if (interference) return { id: 'flange_groups', question: interference + '，请核对孔组尺寸。', options: [] }
  if (request.taperPin) {
    const missing = taperQuestions(request, request.flange?.holeDiameter ?? request.revision?.holeDiameter, request.thickness)
    if (request.pendingEnd) missing.unshift(endViewQuestion(request.pendingEnd.clauses).replace(/^请确认/u, '').replace('通孔直径', '锥销孔标称直径'))
    missing.push(...faceQuestions(request).map(key => faceLabels[key]))
    if (request.generic) missing.push('请确认单组锥销孔端视图及 A-A 全剖视图')
    const only = missing.length === 1 ? missing[0] : undefined
    if (request.revision?.targetId) missing.unshift(request.revision.targetId + ' 孔组')
    const labels = only === taperFaceLabel ? ['正面', '背面'] : only === taperDatumLabel ? ['小端', '大端'] : []
    return { id: 'flange_taper_pin', question: '请确认' + missing.join('、') + '，尺寸单位 mm。', options: labels.map(label => ({ label })) }
  }
  if (request.blindHole) {
    const missing = blindQuestions(request, request.thickness)
    if (request.pendingEnd) missing.unshift(endViewQuestion(request.pendingEnd.clauses, true).replace(/^请确认/u, ''))
    missing.push(...faceQuestions(request).map(key => faceLabels[key]))
    if (request.generic) missing.push('请确认单组盲孔端视图及 A-A 全剖视图')
    if (request.revision?.targetId) missing.unshift(request.revision.targetId + ' 孔组')
    const options = missing.length === 1 && missing[0] === blindFaceLabel ? [{ label: '正面' }, { label: '背面' }] : []
    return { id: 'flange_blind_hole', question: '请确认' + missing.join('、') + '，尺寸单位 mm。', options }
  }
  const labels = request.countersink ? { ...counterboreLabels, ...sinkLabels } : { ...sinkLabels, ...counterboreLabels }
  const missing = recessQuestions(request).map(key => labels[key])
  if (request.revision?.targetId) missing.unshift(request.revision.targetId + ' 孔组')
  if (request.recessIssue) missing.push(request.recessIssue)
  const units = request.countersink ? '，长度单位 mm，角度单位 °。' : '，尺寸单位 mm。'
  if (request.raisedFace) {
    missing.push(...faceQuestions(request).map(key => faceLabels[key]))
    if (!request.thickness) missing.unshift('基体净厚（不含凸高）')
  }
  if (request.pendingEnd) {
    if (!request.pendingEnd.only && !request.raisedFace && !request.thickness) missing.unshift('法兰厚度')
    const end = endViewQuestion(request.pendingEnd.clauses)
    const details = missing.length ? '，并确认' + missing.join('、') : ''
    const rating = request.pendingEnd.rated ? 'DN、PN、Class 不能代替实际尺寸。' : ''
    return { id: 'flange_end', question: end + details + '。' + rating, options: [] }
  }
  if (request.raisedFace && (faceQuestions(request).length || !request.thickness)) {
    const options = missing.length === 1 && missing[0] === faceLabels.face ? [{ label: '正面' }, { label: '背面' }] : []
    return { id: 'flange_raised_face', question: '请确认' + missing.join('、') + units, options }
  }
  if (!missing.length && !request.revision) return thicknessQuestion
  if (request.thickness === undefined) missing.unshift('法兰厚度')
  const options = missing.length === 1 && missing[0] === labels.face ? [{ label: '正面' }, { label: '背面' }] : []
  const id = request.countersink || request.recessIssue ? 'flange_countersink' : 'flange_counterbore'
  return { id, question: '请确认' + missing.join('、') + units, options }
}

/** Attach only measurements parsed by the host to the active thickness confirmation. */
export function thicknessSummary(request: FlangeSection) {
  const flange = request.flange
  if (!flange || sectionQuestion(request) !== thicknessQuestion) return
  const bore = flange.kind === 'blind' ? '无中心孔' : `内孔 Ø${flange.boreDiameter} mm`
  const direction = flange.direction === 'clockwise' ? '顺时针' : '逆时针'
  const lines = [
    `外径 Ø${flange.outerDiameter} mm · ${bore}`,
    `${flange.holeCount} 个 Ø${flange.holeDiameter} mm 通孔 · 分度圆 Ø${flange.pitchDiameter} mm`,
    `首孔 ${flange.startAngleDegrees}° · ${direction}编号`,
  ]
  const recess = request.counterbore ?? request.countersink
  if (recess?.diameter && recess.face) {
    const face = recess.face === 'front' ? '正面' : '背面'
    if (request.counterbore?.depth) lines.push(`${face}圆柱沉孔 Ø${recess.diameter} mm · 深 ${request.counterbore.depth} mm`)
    if (request.countersink?.angleDegrees) lines.push(`${face}锥形沉孔 Ø${recess.diameter} mm · 全角 ${request.countersink.angleDegrees}°`)
  }
  return lines.join('\n')
}

const questionArgs = z.object({
  questions: z.tuple([z.object({
    id: z.string().min(1), question: z.string(), header: z.string().optional(),
    options: z.array(z.object({ label: z.string(), description: z.string().optional() })).default([]),
    multi_select: z.literal(false).optional(),
  })]),
})

/**
 * @param args - Model-supplied question batch.
 * @param request - Confirmed details and the outstanding fields.
 * @returns The single clarification's ID, with no suggested measurements or other parameters.
 */
export function sectionQuestionId(args: unknown, request: FlangeSection | StemQuestion): string | undefined {
  const parsed = questionArgs.safeParse(args)
  if (!parsed.success) return
  const [item] = parsed.data.questions
  const expected = sectionQuestion(request)
  if (item.options.length !== expected.options.length) return
  if (item.options.some((option, i) => option.label !== expected.options[i]?.label)) return
  if (expected === thicknessQuestion) {
    const visible = [item.header, item.question, item.options[0]?.description].join('')
    if (item.question.includes('厚度') && !/\d|位置度|基准|平面度|外径|内径|内孔|孔数|孔径|首孔|编号|分度圆|沉孔|沉头|锥角|全角|⌵/u.test(visible)) return item.id
  } else {
    if (item.header || item.options.some(option => option.description)) return
    if (item.question === expected.question) return item.id
    if (expected.options.length !== 2) return
    if (expected.id === 'flange_raised_face' && /^(?:请确认)?(?:凸台|RF)?工作面(?:是|为)?正面还是背面[?？]?$/iu.test(item.question)) return item.id
    if (expected.id === 'flange_counterbore' && /^(?:请确认)?沉孔加工面(?:是|为)?正面还是背面[?？]?$/u.test(item.question)) return item.id
    if (expected.id === 'flange_blind_hole' && /^(?:请确认)?盲孔加工面(?:是|为)?正面还是背面[?？]?$/u.test(item.question)) return item.id
    if (expected.id === 'flange_countersink' && /^(?:请确认)?(?:锥形沉孔|沉头孔|沉孔)加工面(?:是|为)?正面还是背面[?？]?$/u.test(item.question)) return item.id
  }
}

/** Optional timed question service's message source, independent of its registration in the desktop profile. */
export const questionReplySource = z.object({
  kind: z.literal('user-question-reply'), outcome: z.literal('answered'), callId: z.string(),
})

const answerBatch = z.object({
  answers: z.tuple([z.object({ id: z.string(), selected: z.array(z.string()).max(1), custom: z.string().optional() })]),
})

/**
 * @param value - Successful question result or a late answer from the question service.
 * @param id - ID from the actual question call.
 * @returns Only a single unambiguous user selection or custom response.
 */
export function sectionReply(value: unknown, id: string, request: FlangeSection | StemQuestion): string | undefined {
  const parsed = answerBatch.safeParse(value)
  if (!parsed.success) return
  const [answer] = parsed.data.answers
  if (answer.id !== id || (answer.selected.length && answer.custom?.trim())) return
  if (answer.selected.length) return sectionQuestion(request).options.find(option => option.label === answer.selected[0])?.label
  return answer.custom
}
