/** Keep confirmed flange views and dimensions together through clarification. */
import { flangeControls, flatnessReply, type FlatnessDetails } from './cad-draft-flatness.ts'
import { positionReply } from './cad-draft-position-edit.ts'
import type { PositionDetails } from './cad-draft-position.ts'
import type { Parent } from './cad-draft-parameters.ts'
import { millimeters, thicknessReply } from './cad-draft-thickness.ts'
import { patternTaper, taperFields } from './cad-draft-group-note.ts'
import type { FlangeGeometry } from './cad-draft-group-clearance.ts'
import { answerGroups, groupedFlange, groupSelector, hasGroup, type GroupPlan, type AdditionalGroups } from './cad-draft-groups.ts'
import { blindHoleSchema, blindMarker, blindQuestions, readBlindHole, type BlindDetails } from './cad-draft-blind-hole.ts'
import { readTaperPin, taperMarker, taperQuestions, type TaperDetails } from './cad-draft-taper-pin.ts'
import { mentionsCountersink, readRecess, type RecessDetails } from './cad-draft-countersink.ts'
import { completeEndView, flangeEndView, flangeName, flangeText, partialEndView, revisedFlange, withoutRatings } from './cad-draft-flange.ts'
import { raisedFaceName, readRaisedFace, type RaisedFace } from './cad-draft-raised-face.ts'
import { faceQuestions, needsSectionAnswer, recessQuestions } from './cad-draft-section-question.ts'

export { needsSectionAnswer, questionReplySource, sectionQuestionId, sectionReply } from './cad-draft-section-question.ts'
export { retainsSection, sectionInstructions, sectionRecipe } from './cad-draft-section-recipe.ts'

type EndView = NonNullable<ReturnType<typeof flangeEndView>>

/** Only an independently specified end view may be offered as a draft. */
export interface FlangeSection extends RecessDetails, BlindDetails, TaperDetails, FlatnessDetails, PositionDetails {
  route: 'flange-section'
  groups?: GroupPlan
  flange: EndView | undefined
  thickness: number | undefined
  thicknessIssue?: string
  raisedFace?: Partial<RaisedFace>
  revision?: {
    thicknessOnly?: boolean
    editingFlatness?: boolean
    positionParent?: Parent
    parentId: string
    additionalGroups?: AdditionalGroups
    geometry?: FlangeGeometry
    targetId?: string
    holeCount: number
    inheritedThickness: number | undefined
    holeDiameter?: number | undefined
    clear?: 'counterbore' | 'countersink' | 'blindHole' | 'taperPin'
  }
  pendingEnd?: { clauses: string[]; only: boolean; rated?: boolean }
  generic: boolean
}

/** A standalone selection needs the matching end view from this conversation before it can draw. */
export interface FlangeDraft {
  route: 'flange-draft'
  flange: EndView | undefined
  deferredCounterbore?: boolean
}

const sectionClause = new RegExp(
  '^(?:并且?|再|同时|另外|还)?(?:要求|需要|带|含|增加|加上?|补画|绘制|给出|画|出|要)?(?:一[个张])?'
  + '(?:[A-Z][-—–][A-Z])?(?:全剖|半剖|纵剖|横剖|局部剖|剖)(?:视|面)?图?(?:[A-Z][-—–][A-Z])?$',
  'iu',
)
const thicknessLabel = /^(?:法兰)?(?:基体净?|本体净?|净|总)?厚(?:度)?(?:为|是|取|[:：=])?/u
const netThickness = /^(?:法兰)?(?:基体净?|本体净?|净)厚/u
const excludesRise = /[（(]?不含(?:凸台高?度?|凸高|突面高?度?|RF高?度?)[）)]?/iu
const endOnly = /^(?:请|那就)?(?:暂时|先)?(?:(?:只|仅)(?:要|需要|出|画|绘制|生成|保留|做)?|先出|先画)(?:法兰)?端视图?(?:草稿|草图)?(?:即可|就行|就好)?$/u
const omitSection = /^(?:暂时?|先)?不(?:需要|要|画|出|做)(?:全剖|剖视)图?$/u

function bodyThickness(clause: string, raised: boolean) {
  if (raised && !netThickness.test(clause) && !excludesRise.test(clause)) return
  return millimeters(clause.replace(excludesRise, '').replace(thicknessLabel, ''))
}

function splitClauses(text: string) {
  return text.replace(/[，,](?=不含(?:凸台|凸高|突面|RF))/iu, '').split(/[，,、；;。]/u).filter(Boolean)
}

/**
 * @param text - New-drawing subject.
 * @param original - Original user message before routing removed whitespace.
 * @returns A section request, retaining a recipe only for the supported end-view clauses.
 */
export function flangeSection(text: string, original = text): FlangeSection | FlangeDraft | undefined {
  const { subject: bodyText, source, control } = flangeControls(text, original)
  const subject = flangeText(bodyText).replace(/[。！!]+$/u, '')
  const taperGroup = taperMarker.test(subject)
  const rated = taperGroup ? subject.split(/[，,、；;。]/u)
    .map(clause => clause.includes('规格') ? clause : withoutRatings(clause)).filter(Boolean).join('，') : withoutRatings(subject)
  const normalized = rated.replace(/^(RF|突面|凸面)((?:盲板?|带孔)?法兰)(.*)$/iu, '$2$3，$1')
  const name = flangeName.exec(normalized)?.[0]
  if (!name) return
  if (hasGroup(normalized)) return { ...groupedFlange(source, name), ...control }
  const raised = raisedFaceName.test(normalized.replace(excludesRise, '').replace(/规格[^，]*/gu, ''))
  const blindGroup = !taperGroup && blindMarker.test(subject)
  const guarded = !!control.position || !!control.flatness || taperGroup || blindGroup || raised || mentionsCountersink(subject)
    || /盲|带孔|带内孔|有孔|(?:内孔|内径|中心孔)(?:直径)?[ØΦ]?0|无中心孔|无内孔|DN\d|Class\d/iu.test(subject)
  if (!guarded && !/端视|均布|PCD|分度圆|\d[×x*个-][ØΦ⌀∅]/iu.test(subject)) return
  const body = normalized.slice(name.length).replace(/^的?[，,：:]?(?:要求|需要)?端视图?(?:以及|及|和|与|[+＋/]|并且?)?/u, '')
  const clauses = splitClauses(body)
  const end: string[] = []
  const thicknesses: (number | undefined)[] = []
  let omitted = false
  let sections = 0
  let generic = false
  for (const clause of clauses) {
    if (sectionClause.test(clause)) {
      sections++
      const label = clause.replace(/A[-—–]A/iu, '')
      if (/半剖|纵剖|横剖|局部剖|[A-Z]/iu.test(label) || sections > 1) generic = true
    } else if (omitSection.test(clause)) {
      omitted = true
    } else if (thicknessLabel.test(clause)) {
      thicknesses.push(bodyThickness(clause, raised))
    } else if (!/^(?:缺少?|未(?:提供|给出|给))(?:法兰)?厚度$/u.test(clause)) {
      end.push(clause)
    }
  }
  const { remaining: rest, raisedFace } = readRaisedFace(end, raised ? {} : undefined, blindGroup || taperGroup)
  const { remaining, ...details }: BlindDetails & TaperDetails & RecessDetails & { remaining: string[] } =
    taperGroup ? readTaperPin(rest, source) : blindGroup ? readBlindHole(rest, source) : readRecess(rest, source)
  const base = [name + '端视图', ...remaining]
  const flange = flangeEndView(base.join('，'), taperGroup ? '锥销孔' : blindGroup)
  const plain = !control.position && !control.flatness && !taperGroup && !blindGroup && !raisedFace
    && !details.counterbore && !details.countersink && !details.recessIssue
  const only = !subject.includes('剖') && !thicknesses.length && plain
  if (omitted && !sections && flange && plain) return { route: 'flange-draft', flange }
  if (only && flange && flangeEndView(subject)) return
  const pending = !flange && (guarded || (plain && !generic && !omitted && partialEndView(base)))
  if (!pending && !subject.includes('剖') && !flange) return
  if (only && flange) return { route: 'flange-draft', flange }
  return {
    route: 'flange-section', flange, generic: generic || (!pending && !flange) || omitted,
    thickness: thicknesses.length === 1 ? thicknesses[0] : undefined,
    ...details, ...control,
    ...raisedFace && { raisedFace },
    ...pending && { pendingEnd: { clauses: base, only, rated: /(?:DN|PN|Class)\d/iu.test(subject) } },
  }
}

/**
 * @param text - A standalone user reply.
 * @returns Whether the entire reply explicitly selects the end view alone.
 */
export function choosesEndView(text: string): boolean {
  const clauses = text.replace(/\s+/gu, '').replace(/[。！!]+$/u, '').split(/[，,。]/u)
  return clauses.some(clause => endOnly.test(clause)) && clauses.every(clause => endOnly.test(clause) || omitSection.test(clause))
}

/**
 * @param request - The current conversation's flange request.
 * @param answer - Text supplied by the user, including the question tool's free-text field.
 * @returns The selected view or the original requirement with an explicit thickness.
 */
export function sectionAnswer(request: FlangeSection, answer: string): FlangeSection | FlangeDraft | undefined {
  if (!request.position && !answer.includes('位置度')) return answerFields(request, answer)
  if (choosesEndView(answer) || (request.revision && !request.position)) return
  const { position: _position, positionIssue: _positionIssue, ...base } = request
  const missing = !base.thickness || needsSectionAnswer(base)
  const response = positionReply(request, answer, missing)
  if (!response) return
  const { remaining, ...control } = response
  if (!remaining) return { ...base, ...control }
  if (base.groups && !base.groups.section) base.groups = { ...base.groups, section: true }
  if (base.pendingEnd?.only) base.pendingEnd = { ...base.pendingEnd, only: false }
  if (request.generic && /^(?:确认)?(?:端视图和)?A[-—]A全剖(?:视图)?$/iu.test(flangeText(remaining))) {
    return { ...base, generic: false, ...control }
  }
  if (!missing && (request.revision || !remaining.includes('平面度'))) return
  if (remaining !== answer && millimeters(flangeText(remaining))) return
  const next = request.revision ? thicknessReply(base, remaining) : answerFields(base, remaining)
  if (next?.route === 'flange-section') return { ...next, ...control }
}

function answerFields(request: FlangeSection, answer: string): FlangeSection | FlangeDraft | undefined {
  if (!request.flatness && !answer.includes('平面度')) return answerDimensions(request, answer)
  if (choosesEndView(answer) || (request.revision && !request.flatness)) return
  const { flatness, flatnessIssue, ...base } = request
  const edit = answer.includes('平面度') && revisedFlange(answer)
  if (edit && edit.flatness === null) {
    if (!flatness || request.revision || (edit.priorFlatnessFace && edit.priorFlatnessFace !== flatness.face)) return
    return base
  }
  // Even a through-hole end view needs a section once the body has a flatness control.
  if (base.groups && !base.groups.section) base.groups = { ...base.groups, section: true }
  if (base.pendingEnd?.only) base.pendingEnd = { ...base.pendingEnd, only: false }
  const missing = needsSectionAnswer(base)
  const response = flatnessReply(request, answer, missing)
  if (response) {
    const { remaining, ...control } = response
    if (!remaining) return { ...base, ...control }
    if (!missing || millimeters(flangeText(remaining))) return
    const updated = request.revision ? thicknessReply(base, remaining) : answerDimensions(base, remaining)
    if (updated?.route === 'flange-section') return { ...updated, ...control }
    return
  }
  const text = flangeText(answer).replace(/[。！!]+$/u, '')
  if (answer.includes('平面度') || !flatness) return
  if (request.generic && /^(?:确认)?(?:端视图和)?A[-—]A全剖(?:视图)?$/iu.test(text)) return { ...request, generic: false }
  if (!missing || (millimeters(text) && (!flatness.tolerance || flatnessIssue))) return
  if (request.revision) return thicknessReply(request, answer)
  if (!flatness.face && /^(正面|背面|反面)$/u.test(text)) return
  const updated = answerDimensions(base, answer)
  if (updated?.route === 'flange-section') return { ...updated, flatness, flatnessIssue }
}

function answerDimensions(request: FlangeSection, answer: string): FlangeSection | FlangeDraft | undefined {
  if (request.revision?.thicknessOnly) return thicknessReply(request, answer)
  const text = flangeText(answer).replace(/[。！!]+$/u, '').replace(/[，,](?:继续(?:出图)?|确认生成|保留剖视图?)$/u, '')
  if (!text) return
  if (request.groups) return answerGroups(request.groups, answer)
  if (request.revision?.additionalGroups && hasGroup(text)) {
    const selector = groupSelector(answer)
    const { additionalGroups, targetId } = request.revision
    if (!selector || (selector.id && selector.id !== targetId)
      || (selector.ordinal && selector.ordinal !== (targetId ? additionalGroups.findIndex(item => item.id === targetId) + 2 : 1))) return
    return sectionAnswer(request, selector.rest)
  }
  if (request.blindHole || request.taperPin) return answerHoleGroup(request, text, answer)
  if (blindMarker.test(text) || taperMarker.test(text)) return
  if (request.pendingEnd) {
    const { pendingEnd, ...rest } = request
    const { remaining: other, raisedFace } = readRaisedFace(splitClauses(text), request.raisedFace)
    const { remaining, ...recess } = readRecess(other, answer, request)
    if (recess.recessIssue && !request.recessIssue) return
    const sizes = remaining.filter(clause => thicknessLabel.test(clause))
    const thickness = sizes.length === 1 && sizes[0] ? bodyThickness(sizes[0], !!raisedFace) : request.thickness
    if (sizes.length > 1 || (sizes.length && !thickness)) return
    const details = remaining.filter(clause => !thicknessLabel.test(clause)).join('，')
    const clauses = completeEndView(pendingEnd.clauses, details)
    const flange = flangeEndView(clauses.join('，'))
    if (!flange && partialEndView(clauses, true)) {
      return { ...request, pendingEnd: { ...pendingEnd, clauses }, thickness, ...raisedFace && { raisedFace }, ...recess }
    }
    if (!flange) return
    if (pendingEnd.only && !raisedFace && !recess.counterbore && !recess.countersink && !thickness) return { route: 'flange-draft', flange }
    return { ...rest, flange, thickness, ...raisedFace && { raisedFace }, ...recess }
  }
  if (request.flange && !request.raisedFace && !request.recessIssue && choosesEndView(text)) {
    return { route: 'flange-draft', flange: request.flange, deferredCounterbore: !!(request.counterbore || request.countersink) }
  }
  if (request.raisedFace || raisedFaceName.test(text)) {
    const faceMissing = faceQuestions(request).length > 0
    const recessMissing = recessQuestions(request).length > 0
    if (!recessMissing || raisedFaceName.test(text) || text.includes('工作面')) return answerRaisedFace(request, text, answer)
    if (faceMissing && !/沉孔|加工面/u.test(text) && !mentionsCountersink(text)) return
  }
  const value = millimeters(text)
  if (value && (request.counterbore || request.countersink)) {
    const missing = recessQuestions(request)
    if (!request.thickness && missing.every(key => key === 'face')) return { ...request, thickness: value }
    const [key] = missing
    if (!request.thickness || missing.length !== 1 || !key || key === 'face' || key === 'penetration') return
    if (key === 'thickness') return { ...request, thickness: value }
    if (request.countersink) {
      if (key === 'angleDegrees' && !/^\d+(?:\.\d+)?$/u.test(text)) return
      return { ...request, countersink: { ...request.countersink, [key]: value } }
    }
    return { ...request, counterbore: { ...request.counterbore, [key]: value } }
  }
  const { remaining, ...recess } = readRecess(splitClauses(text), answer, request)
  if (recess.recessIssue || (request.revision && recess.counterbore && !request.counterbore)) return
  if (!remaining.length && (recess.counterbore || recess.countersink)) return { ...request, ...recess }
  if (remaining.length !== 1 || !remaining[0]) return
  const thickness = bodyThickness(remaining[0], !!request.raisedFace)
  if (thickness !== undefined) return { ...request, thickness, ...recess }
}

function answerHoleGroup(request: FlangeSection, text: string, answer: string): FlangeSection | undefined {
  if (choosesEndView(text)) return
  if (request.generic && /^(?:确认)?(?:端视图和)?(?:A[-—]A)?全剖(?:视图)?$/iu.test(text)) return { ...request, generic: false }
  const missing = request.taperPin
    ? taperQuestions(request, request.flange?.holeDiameter ?? request.revision?.holeDiameter, request.thickness)
    : blindQuestions(request, request.thickness)
  const faceMissing = faceQuestions(request)
  if (request.taperPin && missing.length === 1 && missing[0]?.startsWith('引用规格')
    && !faceMissing.length && !request.pendingEnd && /^[A-Z][A-Z0-9/._-]*\d[A-Z0-9/._-]*$/iu.test(text)) {
    text = '规格' + text
    answer = '规格' + answer.trim()
  }
  if (request.taperPin && request.revision?.additionalGroups) {
    const fields = taperFields(text)
    if (fields?.length) return { ...request, ...patternTaper(fields, answer, request) }
  }
  const value = millimeters(text)
  if (value) {
    if (missing.length !== 1 || faceMissing.length || request.pendingEnd) return
    if (!request.thickness) return { ...request, thickness: value }
    if (request.taperPin || request.blindIssue) return
    if (!blindHoleSchema.shape.depth.safeParse(request.blindHole?.depth).success) text = '圆柱深' + text
    else if (!blindHoleSchema.shape.tipDepth.safeParse(request.blindHole?.tipDepth).success) text = '钻尖深' + text
    else return
  }
  const bareSide = /^(正面|背面|反面)$/u.test(text)
  const groupSide = request.taperPin?.face ?? request.blindHole?.face
  if (bareSide && !groupSide && faceMissing.includes('face')) return
  const faceOnly = (bareSide && !!groupSide && faceMissing.includes('face')) ||
    (faceMissing.length > 0 && !missing.length)
  const { remaining: rest, raisedFace } = readRaisedFace(splitClauses(text), request.raisedFace, !faceOnly)
  const { remaining, ...details } = request.taperPin ? readTaperPin(rest, answer, request) : readBlindHole(rest, answer, request)
  const sizes = remaining.filter(clause => thicknessLabel.test(clause))
  const thickness = sizes[0] ? bodyThickness(sizes[0], !!raisedFace) : request.thickness
  if (sizes.length > 1 || (sizes.length && !thickness)) return
  const extra = remaining.filter(clause => !thicknessLabel.test(clause))
  const { pendingEnd, ...prior } = request
  const updated = { ...prior, thickness, ...details, ...raisedFace && { raisedFace } }
  if (!pendingEnd) return extra.length ? undefined : updated
  const base = extra.some(item => item.includes('分度圆'))
    ? pendingEnd.clauses.filter(item => !item.includes('分度圆')) : pendingEnd.clauses
  const clauses = completeEndView(base, extra.join('，'))
  const flange = flangeEndView(clauses.join('，'), request.taperPin ? '锥销孔' : true)
  return { ...updated, flange, ...!flange && { pendingEnd: { clauses, only: false } } }
}

function answerRaisedFace(request: FlangeSection, text: string, answer: string): FlangeSection | undefined {
  const value = millimeters(text)
  const missing = faceQuestions(request)
  if (value) {
    if (recessQuestions(request).length) return
    if (!request.thickness && missing.every(key => key === 'face')) return { ...request, thickness: value }
    const [key] = missing
    if (!request.thickness || missing.length !== 1 || !key || key === 'face') return
    return { ...request, raisedFace: { ...request.raisedFace, [key]: value } }
  }
  const clauses = splitClauses(text)
  const { remaining: rest, raisedFace } = readRaisedFace(clauses, request.raisedFace)
  const { remaining, ...recess } = readRecess(rest, answer, request)
  if (!raisedFace || remaining.length > 1 || recess.recessIssue || (request.revision && (recess.counterbore || recess.countersink))) return
  const thickness = remaining[0] ? bodyThickness(remaining[0], true) : request.thickness
  if (remaining[0] && !thickness) return
  return { ...request, raisedFace, thickness, ...recess }
}
