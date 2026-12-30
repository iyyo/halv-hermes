/** Independent flange patterns. Keep partial fields local until every group is complete. */
import { z } from 'zod'
import { blindHoleSchema, blindQuestions, readBlindHole, type BlindDetails } from './cad-draft-blind-hole.ts'
import { counterboreSchema } from './cad-draft-counterbore.ts'
import { countersinkSchema, type RecessDetails } from './cad-draft-countersink.ts'
import { patternRecess, patternRecessQuestions, recessClause } from './cad-draft-group-recess.ts'
import { hasTaperFields, originalNote, patternTaper } from './cad-draft-group-note.ts'
import { taperClearance } from './cad-draft-group-clearance.ts'
import { taperClause, taperPinSchema, taperQuestions, type TaperDetails } from './cad-draft-taper-pin.ts'
import type { FlangeSection } from './cad-draft-section.ts'

export const layout = z.object({
  holeCount: z.int().min(1).max(1994), holeDiameter: z.number().positive().max(1e6),
  pitchDiameter: z.number().positive().max(1e6), startAngleDegrees: z.number().min(-360).max(360),
  direction: z.enum(['clockwise', 'counterclockwise']),
})
const groupId = z.string().regex(/^g[1-9]\d{0,5}$/u).refine(id => id !== 'g1')
/** Saved tool arguments use the desktop FlangeHoleGroup wire fields. */
export const additionalGroupsSchema = z.array(layout.extend({
  id: groupId, blindHole: blindHoleSchema.optional(), taperPin: taperPinSchema.optional(),
  counterbore: counterboreSchema.optional(), countersink: countersinkSchema.optional(),
}).strict().refine(item => [item.blindHole, item.counterbore, item.countersink, item.taperPin].filter(Boolean).length <= 1))
  .max(1993).refine(groups => new Set(groups.map(group => group.id)).size === groups.length)
export type AdditionalGroups = z.infer<typeof additionalGroupsSchema>
type Layout = z.infer<typeof layout>
type Pattern = Partial<Layout> & BlindDetails & RecessDetails & TaperDetails & { id: string; through?: boolean }
export interface GroupPlan {
  outerDiameter?: number
  boreDiameter?: number
  thickness?: number
  blind: boolean
  section: boolean
  patterns: Pattern[]
  issue?: string
}

const digits = '零一二三四五六七八九'
const groupSpacing = /第\s*([一二三四五六七八九十\d]+)\s*组\s*/gu
const marker = /第([一二三四五六七八九十\d]+)(?:孔组|组(?:孔(?=[:：，,]|均布))?)(?:[（(]?(g\d+)[）)]?)?|g\d+/giu
/** @param text - Normalized message. @returns Whether group addressing is present. */
export function hasGroup(text: string) {
  return /第[一二三四五六七八九十\d]+(?:孔组|组)|g\d+/iu.test(text)
}

/** @param text - One selector. @returns Explicit ID or ordinal, kept distinct for saved versions. */
export function groupSelector(text: string) {
  text = text.trim().replace(groupSpacing, '第$1组').replace(/(g\d+)\s+(?=\d)/giu, '$1，')
  const match = text.matchAll(marker).next().value
  if (!match || match.index !== 0) return
  return { ...groupIdentity(match), rest: text.slice(match[0].length).replace(/^[\s的:：，,]+/u, '') }
}

function groupIdentity(match: RegExpExecArray) {
  const label = match[1]
  const ordinal = label && /^\d+$/u.test(label) ? Number(label) : label === '十' ? 10 : digits.indexOf(label ?? '')
  const id = (match[2] ?? (!label ? match[0] : '')).toLowerCase()
  return { ordinal, id }
}

const labels = {
  holeCount: '孔数', holeDiameter: '孔径', pitchDiameter: '分度圆直径PCD',
  startAngleDegrees: '首孔角度', direction: '编号方向',
}
const axes: Record<string, number> = { 正X: 0, 正Y: 90, 负X: 180, 负Y: 270 }
const separator = /^[，,、；;。:：]+/u

function normalize(raw: string) {
  return raw.replace(/(g\d+)\s+(?=\d)/giu, '$1，').replace(/\s+/gu, '').replace(/[。！!]+$/u, '')
    .replace(/[，,](?:继续(?:出图)?|确认生成|保留剖视图?)$/u, '').replace(/[⌀∅]/gu, 'Ø')
}

function readPattern(plan: GroupPlan, pattern: Pattern, raw: string, answering: boolean) {
  let text = normalize(raw)
  const fields: Partial<Layout> = {}
  const notes: string[] = []
  const recess: string[] = []
  const taper: string[] = []
  const pin = !!pattern.taperPin || hasTaperFields(text)
  if (answering && /^只保留(?:圆)?锥销孔/u.test(text)) {
    delete pattern.through
    delete pattern.blindHole
    delete pattern.blindIssue
    delete pattern.counterbore
    delete pattern.countersink
    delete pattern.recessIssue
  }
  function set(key: keyof Layout, value: number | string) {
    if (key in fields || (!answering && key in pattern)) plan.issue = pattern.id + ' 存在重复参数，请重新给出完整分组'
    Object.assign(fields, { [key]: value })
  }
  while (text) {
    const take = (regex: RegExp) => {
      const match = regex.exec(text)
      if (match) text = text.slice(match[0].length)
      return match
    }
    if (take(separator) || take(/^(?:均布(?:在|于)?|螺栓孔组)/u)) continue
    const size = take(/^(外径|内径|内孔|中心孔|(?:法兰|基体净?|本体|净)?厚度?)(?:直径)?[为是:：=]?[ØΦ]?(\d+(?:\.\d+)?)(?:mm|毫米)?/iu)
    if (size) {
      const key = size[1] === '外径' ? 'outerDiameter' : size[1]?.includes('厚') ? 'thickness' : 'boreDiameter'
      if (plan[key] !== undefined && !answering) plan.issue = '请确认唯一的外径、内孔和厚度'
      plan[key] = Number(size[2])
      continue
    }
    const callout = pin && take(/^(\d+)[×x*](?:圆)?锥销孔[ØΦ](\d+(?:\.\d+)?)(?:mm|毫米)?(?:均布(?:在|于)[ØΦ](\d+(?:\.\d+)?)分度圆上?)?/iu)
    if (callout) {
      set('holeCount', Number(callout[1]))
      set('holeDiameter', Number(callout[2]))
      if (callout[3]) set('pitchDiameter', Number(callout[3]))
      taper.push(callout[0])
      continue
    }
    const field = pin && taperClause(text)
    if (field) {
      taper.push(field)
      text = text.slice(field.length)
      continue
    }
    const clause = recessClause(text, !!(pattern.counterbore || pattern.countersink || recess.length))
    if (clause) {
      recess.push(clause)
      text = text.slice(clause.length)
      continue
    }
    const count = take(/^(?:孔数[为是:：=]?)?(\d+)(?:[×x*个-]|(?=孔|[ØΦ]))/iu) ?? take(/^孔数[为是:：=]?(\d+)/u)
    if (count) {
      set('holeCount', Number(count[1]))
      continue
    }
    const pitch = take(/^(?:PCD|分度圆(?:直径)?)[为是:：=]?[ØΦ]?(\d+(?:\.\d+)?)(?:mm|毫米)?/iu)
      ?? take(/^[ØΦ](\d+(?:\.\d+)?)分度圆上?/iu)
    if (pitch) {
      set('pitchDiameter', Number(pitch[1]))
      continue
    }
    const diameter = take(/^(?:(?:孔径|孔直径|直径)[为是:：=]?[ØΦ]?|[ØΦ])(\d+(?:\.\d+)?)(?:mm|毫米)?/iu)
    if (diameter) {
      set('holeDiameter', Number(diameter[1]))
      continue
    }
    const axis = take(/^(?:首孔|第一孔)(?:位于|在)?([正负][XY])(?:轴方向|轴|方向)?/iu)
    const angle = axis ? undefined : take(/^(?:(?:首孔|第一孔|孔组)?(?:起始|初始)?角度?|首孔|第一孔)[为是:：=]?([+-]?\d+(?:\.\d+)?)(?:°|度)?/u)
    if (axis || angle) {
      set('startAngleDegrees', axis ? Number(axes[axis[1]?.toUpperCase() ?? '']) : Number(angle?.[1]))
      continue
    }
    const direction = take(/^(?:编号方向[为是:：=]?)?(逆时针|顺时针)(?:编号)?/u)
    if (direction) {
      set('direction', direction[1] === '逆时针' ? 'counterclockwise' : 'clockwise')
      continue
    }
    if (take(/^通孔/u)) {
      pattern.through = true
      continue
    }
    const note = take(/^(?:正面|背面|反面|平底盲孔|平底孔?|盲孔|非通孔|不通孔|(?:有效圆柱|圆柱|有效|另计轴向钻尖|另计钻尖|轴向钻尖|钻尖|总)?深度?[为是:：=]?[+-]?\d+(?:\.\d+)?(?:mm|毫米)?)/iu)
    if (note) {
      notes.push(note[0])
      continue
    }
    if (take(/^孔(?=均布|[，,]|$)/u)) continue
    plan.issue = pattern.id + ' 存在未识别的参数，请重新给出完整分组'
    return
  }
  Object.assign(pattern, fields)
  if (taper.length) Object.assign(pattern, patternTaper(taper, raw, pattern))
  if (recess.length) {
    const details = patternRecess(recess, originalNote(raw, recess), pattern)
    Object.assign(pattern, details)
  }
  if (notes.length) {
    const source = originalNote(raw, notes)
    const details = readBlindHole(notes, notes.join('，'), { ...pattern, blindHole: pattern.blindHole ?? {} })
    if (details.remaining.length) plan.issue = pattern.id + ' 请核对盲孔参数'
    pattern.blindHole = { ...details.blindHole, original: pattern.blindHole?.original ?? source }
    pattern.blindIssue = details.blindIssue
  }
}

function missingFields(pattern: Pattern, thickness?: number) {
  const problems: string[] = []
  for (const key of Object.keys(labels) as (keyof Layout)[]) {
    if (!layout.shape[key].safeParse(pattern[key]).success) problems.push(labels[key])
  }
  if (pattern.through && pattern.blindHole) problems.push('通孔与盲孔冲突')
  if (pattern.through && pattern.taperPin) problems.push('通孔与锥销孔冲突')
  if ([pattern.blindHole, pattern.counterbore, pattern.countersink, pattern.taperPin].filter(Boolean).length > 1) {
    return [...problems, '盲孔、圆柱沉孔、锥形沉孔和锥销孔互斥，请重新确认孔型']
  }
  problems.push(...patternRecessQuestions(pattern, thickness))
  problems.push(...taperQuestions(pattern, pattern.holeDiameter, thickness).filter(item => !item.startsWith('基体净厚')))
  return problems.concat(blindQuestions(pattern, thickness).filter(item => !item.startsWith('基体净厚')))
}

/** @param plan - Partial or completed patterns. @returns Group-specific clarification text. */
export function groupQuestions(plan: GroupPlan) {
  if (plan.issue) return [plan.issue]
  const missing: string[] = []
  if (!plan.outerDiameter || plan.outerDiameter > 1e6) missing.push('外径')
  if (plan.blind ? plan.boreDiameter : !plan.boreDiameter || plan.boreDiameter > 1e6) {
    missing.push(plan.blind ? '盲法兰无中心孔' : '内孔直径')
  }
  if (plan.thickness !== undefined ? !plan.thickness || plan.thickness > 1e6
    : plan.section || plan.patterns.some(item => item.blindHole || item.counterbore || item.countersink || item.taperPin)) missing.push('法兰厚度')
  if (plan.patterns.reduce((sum, item) => sum + (item.holeCount ?? 0), 0) > 1994) missing.push('总孔数不得超过1994')
  for (const pattern of plan.patterns) {
    const fields = missingFields(pattern, plan.thickness)
    if (fields.length) missing.push((pattern.id === 'g1' ? '第一组' : pattern.id) + ' 的' + fields.join('、'))
  }
  const interference = !missing.length && taperClearance(plan, plan.patterns)
  if (interference) missing.push(interference)
  return missing
}

function section(groups: GroupPlan): FlangeSection {
  return { route: 'flange-section', generic: false, flange: undefined, thickness: groups.thickness, groups }
}

/** @param source - Original request. @param name - Recognized flange name. @returns One plan for all patterns. */
export function groupedFlange(source: string, name: string) {
  const subject = source.replace(groupSpacing, '第$1组')
  let current: Pattern = { id: 'g1' }
  const plan: GroupPlan = { patterns: [current], blind: /^盲板?法兰/u.test(name), section: subject.includes('剖') }
  const body = subject.slice(subject.indexOf('法兰') + 2).replace(/^\s*的/u, '')
    .replace(/(?:引用)?规格[^，,、；;。]*|(?:DN|PN|Class)\d+(?:\.\d+)?/giu, part => part.includes('规格') ? part : '')
    .replace(/端视图?\s*(?:和|及|与|\/)?|(?:A[-—]A\s*)?全剖(?:视图?)?|单位[为是:：=]?\s*(?:mm|毫米)|(?<!第)[多两二三四五六七八九\d]组(?:独立)?均布孔/giu, '')
    .replace(/无中心孔/gu, '内孔0')
  const markers = body.matchAll(marker)
  const seen = new Set<string>()
  let offset = 0
  for (const match of markers) {
    readPattern(plan, current, body.slice(offset, match.index), false)
    const { ordinal, id } = groupIdentity(match)
    const key = id || 'g' + String(ordinal)
    if (ordinal === 1 && !id && !seen.size) {
      seen.add('g1')
    } else {
      if (!groupId.safeParse(key).success || seen.has(key) || (ordinal && ordinal !== plan.patterns.length + 1)) {
        plan.issue = '请按顺序明确各组，附加组 ID 须唯一且符合 g2 至 g999999 的格式'
        return section(plan)
      }
      current = { id: key }
      plan.patterns.push(current)
      seen.add(key)
    }
    offset = match.index + match[0].length
  }
  readPattern(plan, current, body.slice(offset), false)
  return section(plan)
}

/** @param groups - Pending fields. @param text - One reply. @returns An updated plan for an unambiguous target. */
export function answerGroups(groups: GroupPlan, text: string): FlangeSection | undefined {
  if (groups.issue) return
  text = text.trim().replace(groupSpacing, '第$1组')
  const parts = [...text.matchAll(marker)]
  if (parts.length > 1) {
    if (parts[0]?.index !== 0) return
    let updated = groups
    for (const [index, part] of parts.entries()) {
      const reply = answerGroups(updated, text.slice(part.index, parts[index + 1]?.index).replace(/[，,；;]+$/u, ''))
      if (!reply?.groups) return
      updated = reply.groups
    }
    return section(updated)
  }
  const plan = structuredClone(groups)
  const selector = groupSelector(text)
  const pending = plan.patterns.filter(item => missingFields(item, plan.thickness).length)
  const target = selector?.id ? plan.patterns.find(item => item.id === selector.id)
    : selector ? plan.patterns[selector.ordinal - 1] : pending.length === 1 ? pending[0] : undefined
  let body = (selector?.rest ?? text).trim()
  if (selector && (!target || (selector.ordinal && plan.patterns[selector.ordinal - 1] !== target))) return
  if (selector && target && pending.length && !pending.includes(target)) return
  if (target?.taperPin && /^[A-Z][A-Z0-9/._-]*\d[A-Z0-9/._-]*$/iu.test(normalize(body))) {
    const missing = missingFields(target, plan.thickness)
    if (missing.length === 1 && missing[0]?.startsWith('引用规格')) body = '规格' + body
  }
  if (/^\d+(?:\.\d+)?(?:mm|毫米)?$/iu.test(normalize(body))) {
    const questions = groupQuestions(plan)
    if (questions.length !== 1) return
    const fields = target && missingFields(target, plan.thickness)
    if (fields && fields.length !== 1) return
    const label = fields?.[0] ?? questions[0] ?? ''
    if (/之和|冲突|总孔数|锥度|基准|规格|锥销孔/u.test(label)) return
    if (label.includes('穿透') || label.includes('加工面')) return
    if (label.includes('全角')) {
      if (/(?:mm|毫米)$/iu.test(body)) return
      body = '全角' + body
    } else {
      const field = label.replace(/^(?:锥形|圆柱)沉孔/u, '').replace('分度圆直径PCD', 'PCD')
      body = (label.includes('圆柱深') ? '圆柱深' : label.includes('钻尖深') ? '钻尖深' : field) + body
    }
  }
  const shared: Pattern = { id: 'shared' }
  readPattern(plan, target ?? shared, body, true)
  if (plan.issue || Object.keys(shared).length > 1) return
  return section(plan)
}

/** @param plan - Confirmed patterns. @returns Legacy first group plus complete additional groups. */
export function groupRecipe(plan: GroupPlan) {
  const [first, ...others] = plan.patterns
  function fields(pattern: Pattern) {
    return {
      ...layout.parse(pattern),
      ...pattern.blindHole && { blindHole: blindHoleSchema.parse(pattern.blindHole) },
      ...pattern.counterbore && { counterbore: counterboreSchema.parse(pattern.counterbore) },
      ...pattern.countersink && { countersink: countersinkSchema.parse(pattern.countersink) },
      ...pattern.taperPin && { taperPin: taperPinSchema.parse(pattern.taperPin) },
    }
  }
  if (!first || groupQuestions(plan).length) return
  return {
    units: 'mm', outerDiameter: plan.outerDiameter, boreDiameter: plan.boreDiameter ?? 0,
    ...plan.blind && { kind: 'blind' }, ...plan.thickness && { thickness: plan.thickness }, ...fields(first),
    ...others.length && { additionalGroups: others.map(item => ({ id: item.id, ...fields(item) })) },
  }
}
