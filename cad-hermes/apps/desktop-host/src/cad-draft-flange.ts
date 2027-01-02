/** Recognize plain end views and explicit changes to a saved flange. */
import { revisedRaisedFace, type RaisedFace } from './cad-draft-raised-face.ts'
import { revisedCountersink, type Countersink } from './cad-draft-countersink.ts'
import { revisedBlindHole } from './cad-draft-blind-edit.ts'
import { revisedFlatness } from './cad-draft-flatness-edit.ts'
import { revisedPosition } from './cad-draft-position-edit.ts'
import type { Position } from './cad-draft-position.ts'
import type { Flatness } from './cad-draft-flatness.ts'
import { groupSelector, hasGroup } from './cad-draft-groups.ts'
import { revisedCounterboreDiameter, revisedGroupRecess } from './cad-draft-group-recess.ts'
import { revisedGroupTaper, revisedTaperPin } from './cad-draft-taper-edit.ts'
import { isTaperCallout, normalizeTaperLayout, type TaperPin } from './cad-draft-taper-pin.ts'
import type { BlindHole } from './cad-draft-blind-hole.ts'
import type { Counterbore } from './cad-draft-counterbore.ts'
import { bodyEdit, thicknessEdit } from './cad-draft-thickness.ts'

const endFields = {
  units: /^(?:单位[为是:：=]?)?(?:mm|毫米)$/iu,
  outer: /^外径[为是:：=]?[ØΦ⌀∅]?(\d+(?:\.\d+)?)(?:mm|毫米)?$/iu,
  bore: /^(?:(?:内孔|中心孔)(?:直径)?|内径)[为是:：=]?[ØΦ⌀∅]?(\d+(?:\.\d+)?)(?:mm|毫米)?$/iu,
  holes: /^(\d+)个[ØΦ]([0-9]+(?:\.[0-9]+)?)(通孔|盲孔|锥销孔)均布(?:在|于)[ØΦ]([0-9]+(?:\.[0-9]+)?)分度圆上?$/iu,
  count: /^(?:螺栓)?孔数[为是:：=]?(\d+)个?$/u,
  diameter: /^(?:通孔直径|孔径|孔直径)[为是:：=]?[ØΦ⌀∅]?(\d+(?:\.\d+)?)(?:mm|毫米)?$/iu,
  pitch: /^(?:PCD|分度圆(?:直径)?)[为是:：=]?[ØΦ⌀∅]?(\d+(?:\.\d+)?)(?:mm|毫米)?上?$/iu,
  uniform: /^均布$/u,
  start: /^(?:首孔|第一孔)(?:位于|在|为|[:：=])?([正负+-][XY])(?:轴|方向|轴方向)?$/iu,
  angle: /^(?:(?:首孔|第一孔|孔组)?(?:起始|初始)?角度?|首孔|第一孔)[为是:：=]?([+-]?\d+(?:\.\d+)?)(?:°|度)?$/u,
  numbering: /^(?:(?:编号)?方向[为是:：=]?)?(逆时针|顺时针)(?:编号)?$/u,
}

// 含糊或单位不支持的补答仍保留原追问，避免意外放开出图。
export const flangeReply = /^(?:好|确认|可以|行|是|继续|直接|出图|就|先出|按|默认|随便|你定|不确定|不知道|毫米|厘米|英寸|mm$|cm$|inch$|[-+.]?\d)/iu

/** 保留“内孔 100 4×Ø18”中两个数值的边界，再去掉尺寸内部的空格。 */
export function flangeText(text: string) {
  if (/PCD|分度圆|均布|首孔|编号方向|\d\s*[×x*个-]\s*[ØΦ⌀∅]/iu.test(text)) {
    text = text.replace(/(?<=\d|mm|毫米|法兰|端视图|全剖|均布|°)\s+(?=单位|外径|内径|内孔|厚|首孔|编号方向|[逆顺]时针|PCD|孔数|孔径|\d+\s*[×x*个-]\s*[ØΦ⌀∅])/giu, '，')
  }
  return text.replace(/\s+/gu, '')
}

// 只有带直径符号的孔组注法才拆成数量和孔径，避免将沉孔大径×深度当成孔组。
function throughFields(clauses: string[]) {
  return clauses.flatMap(clause => clause
    .replace(/^(\d+)[×x*个-][ØΦ⌀∅](\d+(?:\.\d+)?)(?:mm|毫米)?(?:螺栓通孔|螺栓孔|通孔|孔)?(?=均布|$)/iu, '孔数$1，孔径$2')
    .replace(/均布(?:在|于)?/u, '，均布，')
    .replace(/[ØΦ⌀∅](\d+(?:\.\d+)?)(?:mm|毫米)?分度圆上?$/iu, '分度圆$1')
    .replace(/(?<=\d|°|度|[XY]|轴|[XY]方向|轴方向)(?=逆时针|顺时针)/iu, '，')
    .split('，').filter(Boolean))
}

/** Only retain recognized clauses. Extra machining requirements belong to the generic route. */
export function partialEndView([part, ...clauses]: string[], answering = false) {
  if (!part || !/^(?:普通|带内孔|带孔|有孔)?法兰端视图$/u.test(part)) return false
  const seen = new Set<string>()
  for (const clause of throughFields(clauses)) {
    const field = Object.entries(endFields).find(([, pattern]) => pattern.test(clause))?.[0]
    if (!field || field === 'holes') return false
    const key = field === 'angle' ? 'start' : field
    // 首次输入可追问冲突，补参时不能把冲突写回已确认的字段。
    if (answering && seen.has(key)) return false
    seen.add(key)
  }
  return true
}

const axisAngles = new Map([['正X', 0], ['正Y', 90], ['负X', 180], ['负Y', 270]])
export const flangeName = /^(?:普通|盲板?|带内孔|带孔|有孔)?法兰(?!球阀)/u
const boreLabel = /^(?:内孔|中心孔|内径)/u
const noBore = /^(?:无|没有|不带|不要|去掉|取消)(?:内孔|中心孔)$/u
const blindName = /^盲板?法兰/u
const nominal = /(?:DN|PN|Class)\d+(?:\.\d+)?/giu

/** Remove rating labels only. They never supply a physical dimension or angle. */
export function withoutRatings(subject: string) {
  return subject.replace(nominal, '').replace(/^[，,、；;]+/u, '').replace(/[，,、；;]+/gu, '，').replace(/，$/u, '')
}

/**
 * @param subject - Drawing subject without the new-drawing verb or whitespace.
 * @returns A recipe only when every clause describes the simple end view.
 */
export function flangeEndView(subject: string, blindGroup: boolean | '锥销孔' = false) {
  const [part, ...raw] = withoutRatings(flangeText(subject)).split(/[，,、；;。]/u)
  const clauses = blindGroup ? raw : throughFields(raw)
  if (blindGroup === '锥销孔') normalizeTaperLayout(clauses)
  if (!part || !flangeName.test(part) || !/^的?端视图?$/u.test(part.replace(flangeName, ''))) return
  const blind = blindName.test(part)
  function match(pattern: RegExp) {
    const index = clauses.findIndex(clause => pattern.test(clause))
    if (index >= 0) return pattern.exec(clauses.splice(index, 1)[0] ?? '')
  }
  if (!match(endFields.units)) return
  const outer = match(endFields.outer)
  const bore = match(endFields.bore)
  if (blind) match(noBore)
  const boreDiameter = Number(bore?.[1] ?? 0)
  if (blind ? boreDiameter !== 0 : !(boreDiameter > 0)) return
  const holes = blindGroup ? match(endFields.holes) : undefined
  if (blindGroup && holes?.[3] !== (blindGroup === '锥销孔' ? blindGroup : '盲孔')) return
  if (!holes && !match(endFields.uniform)) return
  const holeCount = Number(holes ? holes[1] : match(endFields.count)?.[1])
  const holeDiameter = Number(holes ? holes[2] : match(endFields.diameter)?.[1])
  const pitchDiameter = Number(holes ? holes[4] : match(endFields.pitch)?.[1])
  const start = match(endFields.start)
  const angle = start ? undefined : match(endFields.angle)
  const numbering = match(endFields.numbering)
  const axis = start?.[1]?.toUpperCase().replace('+', '正').replace('-', '负')
  const startAngleDegrees = angle ? Number(angle[1]) : axisAngles.get(axis ?? '')
  if (clauses.length || !outer || startAngleDegrees === undefined || Math.abs(startAngleDegrees) > 360 || !numbering) return
  if (![Number(outer[1]), holeCount, holeDiameter, pitchDiameter].every(value => value > 0 && value <= 1e6) || holeCount > 1994) return
  return {
    units: 'mm', ...blind && { kind: 'blind' as const }, outerDiameter: Number(outer[1]), boreDiameter,
    holeCount, holeDiameter, pitchDiameter,
    startAngleDegrees, direction: numbering[1] === '逆时针' ? 'counterclockwise' : 'clockwise',
  }
}

/** Keep a contradictory or incomplete end view behind the same clarification gate. */
export function endViewQuestion(end: string[], blindGroup = false) {
  if (blindName.test(end[0] ?? '') && end.some(item => boreLabel.test(item) && /[1-9]/u.test(item))) {
    return '盲法兰无中心孔，与给出的内孔冲突。请确认盲法兰无中心孔，或改为带孔法兰并指定内孔直径'
  }
  const missing: string[] = []
  if (!blindName.test(end[0] ?? '') && !end.some(item => boreLabel.test(item) && /[1-9]/u.test(item))) {
    missing.push('正数内孔直径（无中心孔请明确盲法兰）')
  }
  if (!end.some(item => endFields.units.test(item))) missing.push('单位')
  if (!end.some(item => item.startsWith('外径'))) missing.push('外径')
  const fields = throughFields(end.slice(1))
  const has = (pattern: RegExp) => fields.some(item => pattern.test(item))
  if (blindGroup || end.some(item => isTaperCallout(item) || item.includes('锥销孔'))) {
    if (!end.some(item => item.includes('分度圆'))) {
      missing.push(blindGroup ? '孔数、盲孔直径和分度圆' : '均布孔的分度圆直径（例如“均布在Ø75分度圆上”）')
    }
  } else {
    if (!has(endFields.count)) missing.push('孔数')
    if (!has(endFields.diameter)) missing.push('通孔直径')
    if (!has(endFields.pitch)) missing.push('分度圆直径（PCD）')
    if (!has(endFields.uniform)) missing.push('是否均布')
  }
  if (!has(endFields.start) && !has(endFields.angle)) missing.push('首孔方向或起始角度')
  if (!has(endFields.numbering)) missing.push('编号方向')
  return missing.length ? '请确认' + missing.join('、') : '请核对端视尺寸与孔组，排除重复或矛盾的参数'
}

/** Resolve only an explicit choice between a blind end and a through bore. */
export function completeEndView(end: string[], answer: string) {
  const choice = answer.replace(/^(?:请|确认|按|改为|改成|就是|是)/u, '')
  if (/^盲板?法兰(?:[，,]?(?:无|没有|不带|不要)(?:内孔|中心孔))?$/u.test(choice) || (blindName.test(end[0] ?? '') && noBore.test(choice))) {
    return ['盲法兰端视图', ...end.slice(1).filter(item => !boreLabel.test(item) && !noBore.test(item))]
  }
  const bored = /^(?:带内孔|带孔|有孔|普通)法兰[，,]?/u
  const supplied = choice.replace(bored, '').split(/[，,、；;。]/u).filter(Boolean)
  if (bored.test(choice) || (!blindName.test(end[0] ?? '') && supplied.some(item => boreLabel.test(item)))) {
    const keep = end.slice(1).filter(item => !noBore.test(item) && !(supplied.some(b => boreLabel.test(b)) && boreLabel.test(item)))
    return ['法兰端视图', ...keep, ...supplied]
  }
  return [...end, ...supplied]
}

const editPrefix = /^(?:请|麻烦)?(?:帮我|给我)?再?(?:只|仅)?(?:把|将|给)?(?:(?:上一版|上一张|这张|当前|刚才|原来)的?)?(?:(?:盲板?|带内孔|带孔)?法兰(?:端视图)?的?)?(?:只|仅)?/u
const keepRest = /[，,；;。]?(?:其他|其它|其余)的?(?:尺寸|参数|部分|孔?组)?(?:均|都)?(?:保持(?:不变|原样)?|不变|不改)$/u

function revisedHoleCount(edit: string): number | undefined {
  const count = /^(?:螺栓|通)?孔(?:数|数量|的数量)(?:修改|改|调整|换|设)(?:成|为|至|到)(\d+)(?:个孔|个|孔)?$/u.exec(edit)
    ?? /^(?:修改|改|调整)孔数(?:为|至|到|[:：])(\d+)(?:个孔|个|孔)?$/u.exec(edit)
    ?? /^(?:改|调整|换)(?:成|为|至|到)(\d+)个?(?:通|螺栓)?孔$/u.exec(edit)
  if (!count) return
  const value = Number(count[1])
  if (Number.isSafeInteger(value) && value > 0) return value
}

/** Only the dimensions specified in the current message. */
export interface FlangeChanges {
  position?: Partial<Position> | null
  positionIssue?: string
  priorPositionGroup?: string
  addPosition?: boolean
  flatness?: Partial<Flatness> | null
  flatnessIssue?: string
  priorFlatnessFace?: Flatness['face']
  addFlatness?: boolean
  fullSection?: true
  thicknessIssue?: string
  target?: { ordinal: number; id: string }
  pitchDiameter?: number
  startAngleDegrees?: number
  direction?: 'clockwise' | 'counterclockwise'
  holeCount?: number
  holeDiameter?: number
  counterboreDepth?: number | null
  counterbore?: Partial<Counterbore>
  blindHole?: Partial<BlindHole> | null
  taperPin?: Partial<TaperPin> | null
  taperIssue?: string
  taperOnly?: boolean
  previousHole?: string
  blindIssue?: string
  switchHole?: boolean
  previousRecess?: string
  blindOnly?: boolean
  throughOnly?: boolean
  countersink?: Partial<Countersink> | null
  recessIssue?: string
  removeRecess?: boolean
  raisedFace?: Partial<RaisedFace> | null
  thickness?: number
}

const throughDiameter = /^(?:螺栓孔|通孔|底孔|孔)的?(?:直径|孔?径)/u
const recessDepth = /^(?:圆柱形?|柱形)?沉孔的?深度?/u
const change = /^(?:修改|更改|改|调整|换|设)(?:成|为|至|到)/u
const separator = /(?:[，,、；;]|并且?|同时|和|以及|及)+/u

function dimensions(edit: string) {
  const pair = /^(.*)分别(?:修改|改|调整|设)(?:成|为|至|到)(.+)$/u.exec(edit)
  if (!pair) return edit.split(separator)
  const fields = pair[1]?.split(separator)
  const sizes = pair[2]?.split(separator)
  if (fields?.length === 2 && sizes?.length === 2) return fields.map((field, index) => field + '改为' + (sizes[index] ?? ''))
}

/**
 * @param text - A single whitespace-normalized user message.
 * @param source - Verbatim user message for the blind-hole annotation.
 * @returns An explicit edit to one saved flange or its hole group.
 */
export function revisedFlange(text: string, source = text): FlangeChanges | undefined {
  const edit = text.replace(/\s+/gu, '').replace(/[。！!]+$/u, '').replace(editPrefix, '').replace(keepRest, '')
  if (edit.includes('位置度')) return revisedPosition(edit, source)
  if (edit.includes('平面度')) return revisedFlatness(edit, source)
  const prefix = /^(?:修改|取消|删除|去掉|移除|增加|新增|添加)/u.exec(edit)?.[0] ?? ''
  const selector = groupSelector(edit.slice(prefix.length).replace(/^首组/u, '第一组'))
  if (selector && /改|调整|换|设为|取消|删除|去掉|移除|增加|新增|添加|恢复/u.test(edit)) {
    const { ordinal, id, rest } = selector
    const body = (prefix === '修改' ? '' : prefix) + rest.replace(/^(?:均布孔|孔组)的?/u, '')
    let changes: FlangeChanges | undefined
    if (!hasGroup(body)) {
      const recess = revisedCounterboreDiameter(body, { ordinal, id })
      if (recess) return recess
      changes = revisedGroupTaper(body, source)
      // 深度在前的联合改动也要按两个字段解析，避免沉孔解析器吞掉通孔直径。
      if (recessDepth.test(body) && separator.test(body)) changes ??= revisedGroupFields(body, source)
      if (ordinal !== 1) changes ??= revisedGroupRecess(body)
      changes ??= revisedGroupFields(body, source)
    }
    if (!changes || changes.fullSection) return { recessIssue: '请明确要修改的单个孔组及参数。' }
    return { ...changes, target: { ordinal, id } }
  }
  if (hasGroup(edit)) return
  const recess = revisedCounterboreDiameter(edit)
  if (recess) return recess
  const section = thicknessEdit(edit, source)
  if (section) return section
  if (/首孔|起始角|编号方向|时针/u.test(edit) && separator.test(edit)) return revisedLayoutFields(edit)
  const pitch = /^(?:PCD|分度圆(?:直径)?)(?:修改|更改|改|调整|设)(?:成|为|至|到)[ØΦ]?(\d+(?:\.\d+)?)(?:mm|毫米)?$/iu.exec(edit)
  if (pitch && Number(pitch[1]) > 0 && Number(pitch[1]) <= 1e6) return { pitchDiameter: Number(pitch[1]) }
  const angle = /^(?:首孔(?:起始)?(?:角度?)?|起始角度?)(?:修改|更改|改|调整|设)(?:成|为|至|到)([+-]?\d+(?:\.\d+)?)(?:°|度)?$/u.exec(edit)
  if (angle && Math.abs(Number(angle[1])) <= 360) return { startAngleDegrees: Number(angle[1]) }
  const numbering = /^(?:编号方向|方向|编号)(?:修改|更改|改|调整|设)(?:成|为|至|到)(逆时针|顺时针)(?:编号)?$/u.exec(edit)
  if (numbering) return { direction: numbering[1] === '顺时针' ? 'clockwise' : 'counterclockwise' }
  const blindOnly = /^盲孔(?:数|的数量|的?(?:直径|孔?径))/u.test(edit)
  const taperOnly = /^(?:圆锥销|锥销)孔(?:数|的数量|的?(?:直径|孔?径))/u.test(edit)
  const throughOnly = /^通孔(?:数|的数量|的?(?:直径|孔?径))|^\D+\d+个?通孔$/u.test(edit)
  const group = blindOnly || taperOnly ? edit.replace(/^(?:盲|圆锥销|锥销)孔/u, '孔') : edit
  const holeCount = revisedHoleCount(group)
  const scope = { ...blindOnly && { blindOnly }, ...taperOnly && { taperOnly }, ...throughOnly && { throughOnly } }
  if (holeCount !== undefined) return { holeCount, ...scope }
  const taperEdit = !taperOnly && revisedTaperPin(edit, source)
  if (taperEdit) return taperEdit
  const blindEdit = !blindOnly && revisedBlindHole(edit, source)
  if (blindEdit) return blindEdit
  const faceEdit = revisedRaisedFace(edit)
  if (faceEdit) return faceEdit
  const sinkEdit = revisedCountersink(edit)
  if (sinkEdit) return sinkEdit
  const body = /^(?:基体净?厚|净厚|本体厚)度?(?:修改|更改|改|调整)(?:成|为|到|至)(\d+(?:\.\d+)?)(?:mm|毫米)?$/iu.exec(edit)
  if (body?.[1]) return bodyEdit(body[1])
  if (/^(?:取消|去掉|移除|清除|删除)沉孔$/u.test(edit)) return { removeRecess: true }
  if (/^(?:取消|去掉|移除|清除|删除)(?:圆柱形?|柱形)沉孔$/u.test(edit)) return { counterboreDepth: null }
  const changes: FlangeChanges = { ...scope }
  const fields = dimensions(group)
  if (!fields || fields.length > 2) return
  for (const field of fields) {
    const target = field.replace(/^(?:再)?(?:把|将)?/u, '')
    const diameter = throughDiameter.test(target)
    const label = diameter ? throughDiameter : recessDepth
    if (!label.test(target)) return
    const suffix = target.replace(label, '')
    if (!change.test(suffix) && field === fields[0]) return
    const raw = suffix.replace(change, '')
    const size = /^(\d+(?:\.\d+)?)(?:mm|毫米)?$/iu.exec(diameter ? raw.replace(/^[ØΦ]/iu, '') : raw)
    const value = Number(size?.[1])
    const key = diameter ? 'holeDiameter' : 'counterboreDepth'
    if (!(value > 0 && value <= 1e6) || changes[key] !== undefined) return
    changes[key] = value
  }
  return changes
}

function revisedGroupFields(body: string, source: string): FlangeChanges | undefined {
  if (!separator.test(body) || /盲孔|通孔|钻尖|平底|沉孔|锥销/u.test(body)) return revisedFlange(body, source)
  return revisedLayoutFields(body)
}

function revisedLayoutFields(body: string): FlangeChanges | undefined {
  const merged: FlangeChanges = {}
  for (const part of body.split(separator)) {
    const update = revisedFlange(part)
    if (!update || Object.keys(update).some(key => key in merged ||
      !['holeCount', 'holeDiameter', 'pitchDiameter', 'direction', 'startAngleDegrees'].includes(key))) return
    Object.assign(merged, update)
  }
  return merged
}
