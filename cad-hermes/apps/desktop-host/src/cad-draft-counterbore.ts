/** A cylindrical recess belongs to the through-hole group, with one explicit machining face. */
import { z } from 'zod'

const size = z.number().positive().max(1e6)
export const counterboreSchema = z.strictObject({
  diameter: size, depth: size, face: z.enum(['front', 'back']),
  original: z.string().trim().min(1).max(256).optional(),
})
export type Counterbore = z.infer<typeof counterboreSchema>

const facePattern = /(?:从|在|由|加工面(?:为|是|[:：])?)?(正面|前端面|前面|反面|背面|后端面|后面|front|back)(?:加工|开设|开)?/iu
const recess = /^(?:各|每个)?(?:通孔|螺栓孔)?(?:均)?(?:加工|设|带|加)?(?:圆柱形?|柱形)?沉孔/u
const diameter = /^(?:的?(?:直径|大径|孔径)(?:为|是|[:：=])?)?[ØΦ]?(\d+(?:\.\d+)?)(?:mm|毫米)?/iu
const depth = /^(?:[×x*](?:深度?)?|的?深度?)(?:为|是|[:：=])?(\d+(?:\.\d+)?)(?:mm|毫米)?$/iu

function recessField(clause: string) {
  let text = clause.replace(/[（(](正面|背面|反面|前端面|后端面)[）)]/u, '$1')
  const position = facePattern.exec(text)
  const fields: Partial<Counterbore> = {}
  if (position) {
    const prefix = text.slice(0, position.index)
    if (prefix && !/(?:通孔|螺栓孔|沉孔)$/u.test(prefix) && !text.endsWith(position[0])) return
    fields.face = /正|前|front/iu.test(position[1] ?? '') ? 'front' : 'back'
    text = text.replace(position[0], '')
  }
  const named = recess.test(text)
  text = text.replace(recess, '')
  if (!named && text && !/^(?:直径|大径|深|[ØΦ])/iu.test(text)) return
  const width = diameter.exec(text)
  if (width) {
    fields.diameter = Number(width[1])
    text = text.slice(width[0].length)
  }
  if (text) {
    const step = depth.exec(text)
    if (!step) return
    fields.depth = Number(step[1])
  }
  return fields
}

/**
 * @param clauses - Clauses of one request or a follow-up answer.
 * @param previous - Previously supplied recess details, only for an answer.
 * @returns Recognized dimensions and the untouched clauses for the end-view parser.
 */
export function readCounterbore(clauses: string[], previous?: Partial<Counterbore>) {
  if (!previous && !clauses.some(clause => clause.includes('沉孔'))) return { remaining: clauses }
  const fields: Partial<Counterbore> = {}
  const remaining: string[] = []
  for (const clause of clauses) {
    const part = recessField(clause)
    if (!part || Object.keys(part).some(key => key in fields)) remaining.push(clause)
    else Object.assign(fields, part)
  }
  return { remaining, counterbore: { ...previous, ...fields } }
}

/**
 * @param recess - Dimensions the user supplied for the cylindrical counterbore.
 * @param hole - Confirmed through diameter in mm.
 * @param thickness - Confirmed thickness if available.
 * @returns Only the missing or conflicting dimensions. Main checks the resulting hole pattern.
 */
export function counterboreQuestions(recess: Partial<Counterbore>, hole: number, thickness?: number) {
  const missing: ('face' | 'diameter' | 'depth')[] = []
  if (!recess.face) missing.push('face')
  if (!recess.diameter || recess.diameter <= hole || recess.diameter > 1e6) missing.push('diameter')
  if (!recess.depth || recess.depth >= (thickness ?? 1e6)) missing.push('depth')
  return missing
}
