/** Distinguish the bolt-circle drill group from the flange's centre bore. */
import { z } from 'zod'

const depth = z.number().nonnegative().max(1e6).refine(value => Number(value.toFixed(3)) === value)
export const blindHoleSchema = z.strictObject({
  face: z.enum(['front', 'back']), depth: depth.refine(value => value > 0), tipDepth: depth,
  original: z.string().trim().min(1).max(256).optional(),
})
export type BlindHole = z.infer<typeof blindHoleSchema>
export interface BlindDetails {
  blindHole?: Partial<BlindHole>
  blindIssue?: string | undefined
}

export const blindMarker = /盲孔|不通孔|非通孔|钻尖|平底孔/u
const conflict = '同组盲孔与通孔、圆柱沉孔或锥形沉孔冲突，请重新确认唯一孔型及盲孔参数'
const ambiguous = '盲孔深度含义不明确，请标明有效圆柱深（不含钻尖）'
const bottom = '孔底要求不明确，请标明另计的轴向钻尖深或明确平底'
const duplicate = '盲孔加工面或深度存在重复或冲突，请重新确认一组完整参数'
const side = /(?:从|在|由|加工面(?:为|是|[:：=])?)?(正面|前端面|前面|反面|背面|后端面|后面|front|back)(?:加工|开设|开)?/iu
const name = /^(?:各|每个|同组)?(?:螺栓)?(?:平底盲孔|盲孔|非通孔|不通孔|平底孔)(?:组)?的?[:：]?/u
const cylinder = /^(?:有效圆柱(?:段|部分)?|圆柱(?:段|部分)?(?:有效)?|有效孔?)深度?(?:为|是|[:：=])?([+-]?\d+(?:\.\d+)?)(?:mm|毫米)?/iu
const tip = /^(?:另计|另加|加)?(?:轴向)?钻尖(?:轴向)?(?:深度?|高度?)(?:另计)?(?:为|是|[:：=])?([+-]?\d+(?:\.\d+)?)(?:mm|毫米)?$/iu
const flat = /^(?:孔底为?|明确)?平底(?:盲孔|孔|无钻尖)?$/u
const pattern = /^(\d+个[ØΦ⌀∅]\d+(?:\.\d+)?)(平底)?(?:螺栓)?(盲孔|非通孔|不通孔|孔)(均布(?:在|于)[ØΦ⌀∅]\d+(?:\.\d+)?分度圆上?)$/iu
const incompatible = /(?<![不非])通孔|沉孔|沉头|埋头|⌵|⌴/u

/** Extract only labelled axial depths. A total depth or an unqualified depth cannot define the cylinder. */
function readField(clause: string) {
  const fields: Partial<BlindHole> = {}
  const position = side.exec(clause)
  if (position) fields.face = /正|前|front/iu.test(position[1] ?? '') ? 'front' : 'back'
  const body = clause.replace(side, '')
  const group = pattern.exec(body)
  if (group) {
    if (group[2]) fields.tipDepth = 0
    const layout = ((group[1] ?? '') + '盲孔' + (group[4] ?? '')).replace(/[⌀∅]/gu, 'Ø')
    return { fields, layout }
  }
  if (!body && position) return { fields }
  if (!name.test(body) && !/深|钻尖|平底/u.test(body)) return
  let text = body.replace(name, '')
  if (/^平底/u.test(body)) fields.tipDepth = 0
  const length = cylinder.exec(text)
  if (length) {
    fields.depth = Number(length[1])
    text = text.slice(length[0].length)
  }
  if (flat.test(text)) fields.tipDepth = 0
  else if (text) {
    const drill = tip.exec(text)
    if (!drill || fields.tipDepth !== undefined || !(Number(drill[1]) > 0)) {
      return { fields, issue: /钻尖|平底/u.test(text) ? bottom : ambiguous }
    }
    fields.tipDepth = Number(drill[1])
  }
  return { fields }
}

/** Keep the user's punctuation between adjacent pieces of the manufacturing note. */
function originalNote(source: string, clauses: Set<string>) {
  let note = ''
  let end = 0
  for (const match of source.matchAll(/[^，,、；;。！!]+/gu)) {
    const raw = match[0].trim()
    if (!clauses.has(raw.replace(/\s+/gu, ''))) continue
    const start = match.index + match[0].indexOf(raw)
    const separator = source.slice(end, start)
    if (note) note += /^[，,、；;。\s]+$/u.test(separator) ? separator : '，'
    note += raw
    end = start + raw.length
  }
  return note
}

/** Parse new groups and replies, keeping a conflict pending until the user clarifies it. */
export function readBlindHole(clauses: string[], source: string, previous: BlindDetails = {}): BlindDetails & { remaining: string[] } {
  if (!previous.blindHole && !clauses.some(clause => blindMarker.test(clause))) return { remaining: clauses }
  const remaining: string[] = []
  const fields: Partial<BlindHole> = {}
  const notes = new Set<string>()
  const layouts = new Set<string>()
  let blindIssue: string | undefined
  for (const clause of clauses) {
    if (incompatible.test(clause)) {
      blindIssue = conflict
      if (clause.includes('分度圆')) remaining.push(clause)
      continue
    }
    const part = readField(clause)
    if (!part) {
      remaining.push(clause)
      continue
    }
    if (part.layout) {
      remaining.push(part.layout)
      layouts.add(clause)
    } else notes.add(clause)
    if (part.issue) blindIssue ??= part.issue
    if (Object.keys(part.fields).some(key => key in fields)) blindIssue ??= duplicate
    Object.assign(fields, part.fields)
  }
  const blindHole = { ...previous.blindHole, ...fields }
  const original = originalNote(source, notes.size ? notes : layouts)
  if (original && (!blindHole.original || blindHole.original.length > 256)) blindHole.original = original
  if (previous.blindIssue === ambiguous && fields.depth === undefined) blindIssue ??= ambiguous
  if (previous.blindIssue === bottom && fields.tipDepth === undefined) blindIssue ??= bottom
  if (previous.blindIssue === duplicate && !blindHoleSchema.safeParse(fields).success) blindIssue ??= duplicate
  if (previous.blindIssue === conflict && !clauses.some(item => item.includes('盲孔'))) blindIssue = conflict
  return { remaining, blindHole, blindIssue }
}

export const blindFaceLabel = '盲孔加工面（正面或背面）'

/** Compare in whole microns to avoid accepting a nominally zero bottom allowance. */
export function blindQuestions({ blindHole, blindIssue }: BlindDetails, thickness?: number) {
  const missing: string[] = []
  if (!blindHole) return missing
  if (blindIssue) missing.push(blindIssue)
  if (!thickness) missing.push('基体净厚（不含凸高）')
  if (!blindHole.face) missing.push(blindFaceLabel)
  const parsed = blindHoleSchema.safeParse(blindHole)
  if (!parsed.success) {
    const fields = new Set(parsed.error.issues.map(issue => issue.path[0]))
    if (fields.has('depth') && blindIssue !== ambiguous) missing.push('盲孔有效圆柱深（正数，最多三位小数）')
    if (fields.has('tipDepth') && blindIssue !== bottom) missing.push('另计轴向钻尖深（正数，最多三位小数）或明确平底')
    if (fields.has('original')) missing.push('盲孔原注法（1～256 字符）')
  } else if (thickness) {
    const { depth, tipDepth } = parsed.data
    if ((Math.round(depth * 1000) + Math.round(tipDepth * 1000)) / 1000 >= thickness) {
      missing.push('盲孔圆柱深与钻尖深之和须严格小于基体净厚，请核对两项深度或厚度')
    }
  }
  return missing
}
