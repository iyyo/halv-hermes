/** Explicit through taper pins on one bolt circle. Nominal diameter refers to the selected end. */
import { z } from 'zod'

export const taperPinSchema = z.strictObject({
  face: z.enum(['front', 'back']),
  datum: z.enum(['small', 'large']),
  ratio: z.number().positive(),
  specification: z.string().min(1).max(40).regex(/^[^\r\n]+$/u).refine(text => !!text.trim()),
  original: z.string().trim().min(1).max(256).optional(),
})
export type TaperPin = z.infer<typeof taperPinSchema>
export interface TaperDetails {
  taperPin?: Partial<TaperPin>
  taperIssue?: string | undefined
}

export const taperMarker = /(?:圆锥销|锥销)孔/u
const callout = /^(\d+)[×x*](?:圆)?锥销孔[ØΦ⌀∅](\d+(?:\.\d+)?)(均布.*)?$/iu

/** Recognize a printed count and diameter independently of the missing pitch circle. */
export function isTaperCallout(clause: string) {
  return callout.test(clause)
}

/** Join an explicit print callout and its bolt circle, including a follow-up reply. */
export function normalizeTaperLayout(clauses: string[]) {
  const index = clauses.findIndex(isTaperCallout)
  const match = callout.exec(clauses[index] ?? '')
  if (!match) return
  const circle = clauses.findIndex(clause => /^均布(?:在|于)[ØΦ⌀∅][\d.]+分度圆上?$/iu.test(clause))
  const layout = match[3] ?? clauses[circle]
  if (!layout) return
  clauses[index] = (match[0].replace(callout, '$1个Ø$2锥销孔') + layout).replace(/[⌀∅]/gu, 'Ø')
  if (!match[3] && circle >= 0) clauses.splice(circle, 1)
}
export const taperFaceLabel = '锥销孔大端加工面（正面或背面）'
export const taperDatumLabel = '标称孔径基准（小端或大端）'
const conflict = '锥销孔与其他孔型冲突，请明确只保留锥销孔'
const duplicate = '锥销孔参数重复，请重新确认一组完整参数'
const delimiters = /[，,、；;。]/u
const specLabel = /^(?:引用)?规格(?:为|是|[:：=])?/u
const side = /^(?:大端(?:加工面|面)?(?:位于|在|为|朝|[:：=])?)?(正面|前面|背面|反面|后面)(?:大端(?!为?基准))?/u
const datum = /^(?:标称(?:直径|孔径)|孔径)?(?:以|基准(?:截面)?(?:为|是|[:：=])?)?(小端|大端)(?:为?基准(?:截面)?)?/u
const ratio = /^(?:锥度(?:为|是|[:：=])?)?1[:：](\d+(?:\.\d+)?)$/u
const name = /^(?:只保留|确认|同组)?(?:贯穿式?)?(?:圆)?锥销孔组?的?[:：]?/u
const specField = /^(?:引用)?规格[为是:：=]?[^，,、；;。]*?(?=正面|背面|反面|小端|大端|锥度|(?:引用)?规格|(?:首孔|孔数|孔径|分度圆|PCD|厚度?)\d|通孔|盲孔|平底|沉孔|锥销孔|[，,、；;。]|$)/iu

/** @param text - Compact pattern or edit starting at a field. @returns One taper field, excluding subsequent layout fields. */
export function taperClause(text: string) {
  if (/^(?:正面|背面|反面)(?:盲孔|平底|圆柱|锥形|沉孔|沉头孔|⌴|⌵)/u.test(text)) return
  return name.exec(text)?.[0] ?? side.exec(text)?.[0] ?? datum.exec(text)?.[0]
    ?? /^(?:锥度(?:为|是|[:：=])?)?[+-]?\d+[:：][+-]?(?:\d+(?:\.\d+)?|Infinity|NaN)?/iu.exec(text)?.[0]
    ?? /^(?:锥度|按图)/u.exec(text)?.[0]
    ?? specField.exec(text)?.[0]
}

function pinField(text: string, raw: string): Partial<TaperPin> | undefined {
  const face = side.exec(text)
  if (face?.[0] === text) return { face: /正|前/u.test(face[1] ?? '') ? 'front' : 'back' }
  const reference = datum.exec(text)
  if (reference?.[0] === text) return { datum: reference[1] === '小端' ? 'small' : 'large' }
  const taper = ratio.exec(text)
  if (taper || /^(?:锥度|1[:：])/u.test(text)) return { ratio: Number(taper?.[1]) }
  if (text === '按图') return { specification: text }
  if (specLabel.test(text)) {
    const value = raw.replace(/^.*?规\s*格\s*(?:为|是|[:：=])?/u, '').trim()
    return { specification: /^(?:默认|随意|待定|未定|你定|不知道|无)$/u.test(value) ? '' : value }
  }
}

/**
 * @param clauses - Normalized feature and end-view clauses.
 * @param source - User wording before removing spacing in specification identifiers.
 * @param previous - Values already confirmed in this conversation.
 * @returns Updated feature and unrelated clauses for end-view validation.
 */
export function readTaperPin(clauses: string[], source: string, previous: TaperDetails = {}) {
  const fields: Partial<TaperPin> = {}
  const remaining: string[] = []
  const notes: string[] = []
  const raw = source.trim().replace(/[。！!]+$/u, '').split(delimiters).map(item => item.trim())
  let taperIssue: string | undefined
  let layout = ''
  for (const clause of clauses) {
    const original = raw.find(item => item.replace(/\s+/gu, '') === clause)
      ?? (specLabel.test(clause) ? raw.find(item => item.replace(/\s+/gu, '').endsWith(clause)) : undefined)
      ?? clause
    if (/通孔|盲孔|沉孔|沉头孔|埋头孔|⌵|⌴|钻尖|平底孔/u.test(clause) && !specLabel.test(clause)) {
      taperIssue = conflict
      if (clause.includes('分度圆')) remaining.push(clause)
      continue
    }
    if (callout.test(clause)) {
      notes.push(original)
      remaining.push(clause)
      continue
    }
    if (clause.includes('分度圆') && taperMarker.test(clause)) {
      layout = original
      remaining.push(clause.replace(taperMarker, '锥销孔').replace(/[⌀∅]/gu, 'Ø'))
      continue
    }
    const text = clause.replace(name, '')
    if (!text) continue
    const part = pinField(text, original)
    if (!part) {
      remaining.push(clause)
      continue
    }
    if (Object.keys(part).some(key => key in fields)) taperIssue ??= duplicate
    Object.assign(fields, part)
    notes.push(original)
  }
  const taperPin = { ...previous.taperPin, ...fields }
  const note = notes.join('，') || layout
  if (note && !taperPin.original && note.length <= 256 && !/[\r\n]/u.test(note)) taperPin.original = note
  if (previous.taperIssue === duplicate && !taperPinSchema.safeParse(fields).success) taperIssue ??= duplicate
  if (previous.taperIssue === conflict && !clauses.some(item => taperMarker.test(item))) taperIssue = conflict
  return { remaining, taperPin, taperIssue }
}

/** Determine both face openings from the net thickness, excluding any raised face. */
export function taperOpenings(pin: TaperPin, diameter: number, thickness: number) {
  const delta = thickness / pin.ratio
  return pin.datum === 'small' ? { small: diameter, large: diameter + delta } : { small: diameter - delta, large: diameter }
}

/** Require explicit reference, ratio and both end identities before accepting a tool call. */
export function taperQuestions({ taperPin, taperIssue }: TaperDetails, diameter?: number, thickness?: number) {
  const missing: string[] = []
  if (!taperPin) return missing
  if (taperIssue) missing.push(taperIssue)
  if (!thickness || thickness > 1e6) missing.push('基体净厚（不含凸高）')
  if (!taperPin.face) missing.push(taperFaceLabel)
  if (!taperPin.datum) missing.push(taperDatumLabel)
  if (!taperPinSchema.shape.ratio.safeParse(taperPin.ratio).success) missing.push('锥度 1:N（N 为有限正数）')
  if (!taperPinSchema.shape.specification.safeParse(taperPin.specification).success) {
    missing.push('引用规格（单行 1～40 字符，可明确填写“按图”）')
  }
  if (!taperPinSchema.shape.original.safeParse(taperPin.original).success) missing.push('锥销孔原注法（1～256 字符）')
  const pin = taperPinSchema.safeParse(taperPin)
  if (pin.success && diameter && thickness) {
    const { small, large } = taperOpenings(pin.data, diameter, thickness)
    if (!(small > 0 && large > small && large <= 1e6)) missing.push('小端直径须大于零，大端须大于小端且不超过 1000000 mm，请核对基准、锥度和厚度')
  }
  return missing
}
