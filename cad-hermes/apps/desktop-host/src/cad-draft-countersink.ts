/** Parse conical recesses separately from cylindrical depth notation. */
import { z } from 'zod'
import { readCounterbore, type Counterbore } from './cad-draft-counterbore.ts'

export const countersinkSchema = z.strictObject({
  diameter: z.number().positive().max(1e6),
  angleDegrees: z.number().positive().lt(180),
  face: z.enum(['front', 'back']),
  original: z.string().trim().min(1).max(256).optional(),
})
export type Countersink = z.infer<typeof countersinkSchema>

export interface RecessDetails {
  counterbore?: Partial<Counterbore>
  countersink?: Partial<Countersink>
  recessIssue?: string | undefined
}

const cone = /(?:圆?锥(?:形|型)?(?:沉头孔|沉孔)|沉头孔|埋头孔|⌵)/u
const cylinder = /(?:圆柱形?|柱形)沉孔|⌴/u
const angular = /(?:[ØΦ⌀∅]\d+(?:\.\d+)?(?:mm|毫米)?[×x*]|沉孔[^，,、；;。]*[×x*])[+-]?\d+(?:\.\d+)?(?:°|度)|锥角|全角/iu
const side = /(?:从|在|由|加工面(?:为|是|[:：=])?)?(正面|前端面|前面|反面|背面|后端面|后面|front|back)(?:加工|开设|开)?/iu
const label = /^(?:各|每个)?(?:通孔|螺栓孔)?(?:均)?(?:加工|设|带|加)?(?:(?:圆?锥[形型]?)?(?:沉头孔|沉孔)|埋头孔|⌵)的?[:：]?⌵?/u
const width = /^(?:大端直径|大径|直径|孔径)?(?:为|是|[:：=])?[ØΦ⌀∅]?([+-]?\d+(?:\.\d+)?)(?:mm|毫米)?/iu
const angle = /^(?:[×x*]|的?(?:圆?锥角|全角|夹角|顶角|角度?)(?:为|是|[:：=])?)([+-]?\d+(?:\.\d+)?)(?:°|度)?$/iu
const degrees = /^([+-]?\d+(?:\.\d+)?)(?:°|度)$/u
const pair = /^\d+(?:\.\d+)?(?:mm|毫米)?[×x*]/iu
const conflict = '沉孔注法冲突，请仅指定一种孔型、一个加工面及一组尺寸。锥形沉孔请给大径×全角，圆柱沉孔请给大径和深度'

/** Detect a cone before the cylindrical parser can interpret a multiplier as depth. */
export function mentionsCountersink(text: string) {
  return cone.test(text) || angular.test(text)
}

function sinkField(clause: string) {
  let text = clause.replace(/[（(](正面|背面|反面|前端面|后端面)[）)]/u, '$1')
  const part: Partial<Countersink> = {}
  const position = side.exec(text)
  if (position) {
    part.face = /正|前|front/iu.test(position[1] ?? '') ? 'front' : 'back'
    text = text.replace(position[0], '')
  }
  const named = label.test(text)
  text = text.replace(label, '')
  if (!text) return part
  const full = degrees.exec(text) ?? angle.exec(text)
  if (full) return { ...part, angleDegrees: Number(full[1]) }
  if (!named && !pair.test(text) && !/^(?:大端直径|大径|直径|[ØΦ⌀∅])/iu.test(text)) return
  const diameter = width.exec(text)
  if (!diameter) return
  part.diameter = Number(diameter[1])
  const suffix = text.slice(diameter[0].length)
  if (!suffix) return part
  const included = angle.exec(suffix)
  if (included) return { ...part, angleDegrees: Number(included[1]) }
}

function sinkClause(text: string) {
  if (/^\d+[×x*][ØΦ⌀∅]/iu.test(text)) return false
  return mentionsCountersink(text) || /沉孔|沉头|深|加工面|⌴|^(?:大径|大端直径|直径|顶角|夹角|角度|[ØΦ⌀∅])/iu.test(text)
    || side.test(text) || degrees.test(text) || pair.test(text)
}

/**
 * @param clauses - Normalized clauses after extracting the raised face.
 * @param source - User text with original spelling and whitespace.
 * @param previous - Confirmed fields from the same dialogue.
 * @returns Recess fields and untouched end-view or thickness clauses.
 */
export function readRecess(clauses: string[], source: string, previous: RecessDetails = {}): RecessDetails & { remaining: string[] } {
  const conical = clauses.some(mentionsCountersink)
    || (clauses.some(item => item.includes('沉孔')) && clauses.some(item => degrees.test(item) || angle.test(item)))
  if (!conical && !previous.countersink) {
    if (previous.recessIssue && !clauses.some(item => item.includes('沉孔'))) return { remaining: clauses, recessIssue: previous.recessIssue }
    return { ...readCounterbore(clauses, previous.counterbore), recessIssue: undefined }
  }
  const remaining: string[] = []
  const fields: Partial<Countersink> = {}
  const originals = new Map<string, { text: string; start: number }>()
  for (const match of source.matchAll(/[^，,、；;。！!]+/gu)) {
    const text = match[0].trim()
    originals.set(text.replace(/\s+/gu, ''), { text, start: match.index + match[0].indexOf(text) })
  }
  const notes: string[] = []
  let lastEnd: number | undefined
  let issue = previous.counterbore ? conflict : undefined
  for (const clause of clauses) {
    if (!sinkClause(clause)) {
      remaining.push(clause)
      continue
    }
    const part = sinkField(clause)
    if (!part || cylinder.test(clause) || Object.keys(part).some(key => key in fields)) {
      issue = conflict
      continue
    }
    Object.assign(fields, part)
    const note = originals.get(clause)
    const separator = note && lastEnd !== undefined ? source.slice(lastEnd, note.start) : ''
    if (notes.length) notes.push(/^[，,、；;。\s]+$/u.test(separator) ? separator : '，')
    notes.push(note?.text ?? clause)
    lastEnd = note ? note.start + note.text.length : undefined
  }
  if (issue) return { remaining, recessIssue: issue }
  const countersink = { ...previous.countersink, ...fields }
  if (!countersink.original && notes.length) countersink.original = notes.join('')
  if (countersink.original && countersink.original.length > 256) {
    return { remaining, recessIssue: '请重新给出 1 至 256 字符的锥形沉孔原注法' }
  }
  return { remaining, countersink, recessIssue: undefined }
}

/** Only request fields which prevent a non-through cone on the common drill group. */
export function sinkQuestions(sink: Partial<Countersink>, hole?: number, thickness?: number) {
  const missing: ('face' | 'diameter' | 'angleDegrees' | 'penetration' | 'thickness')[] = []
  if (thickness !== undefined && Number(thickness.toFixed(8)) !== thickness) missing.push('thickness')
  if (!sink.face) missing.push('face')
  const { diameter, angleDegrees } = sink
  if (!diameter || diameter <= (hole ?? 0) || diameter > 1e6) missing.push('diameter')
  if (!angleDegrees || angleDegrees <= 0 || angleDegrees >= 180 || Number(angleDegrees.toFixed(8)) !== angleDegrees) {
    missing.push('angleDegrees')
  }
  if (diameter && angleDegrees && hole && thickness && !missing.includes('diameter') && !missing.includes('angleDegrees')) {
    const radial = (diameter - hole) / 2
    const depth = angleDegrees === 90 ? radial : radial / Math.tan(angleDegrees * Math.PI / 360)
    if (!(depth > 0) || thickness - depth <= Number.EPSILON * thickness) missing.push('penetration')
  }
  return missing
}

/** Parse explicit edits without replacing the original callout stored by Main. */
export function revisedCountersink(edit: string) {
  if (!mentionsCountersink(edit) || /^(?:新绘|绘制|绘|画|出一张|生成)/u.test(edit)) return
  if (/^(?:取消|去掉|移除|清除|删除)(?:(?:圆?锥[形型]?)?(?:沉头孔|沉孔)|埋头孔|⌵)$/u.test(edit)) {
    return { countersink: null }
  }
  const normalized = edit.replace(/^(?:新增|增加|添加|加上?)/u, '').replace(/(?:修改|更改|改|调整|换|设)(?:成|为|到|至)/gu, '')
  if (normalized === edit) return
  const { countersink, remaining, recessIssue } = readRecess(normalized.split(/[，,、；;]|并且?|同时/u), edit)
  if (remaining.length || recessIssue || !countersink) return { recessIssue: conflict }
  delete countersink.original
  return { countersink }
}
