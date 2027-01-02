/** Machining details scoped to one flange pattern. */
import { counterboreQuestions, counterboreSchema } from './cad-draft-counterbore.ts'
import { countersinkSchema, readRecess, sinkQuestions, type RecessDetails } from './cad-draft-countersink.ts'
import { blindHoleSchema } from './cad-draft-blind-hole.ts'
import { taperPinSchema } from './cad-draft-taper-pin.ts'
import type { FlangeChanges } from './cad-draft-flange.ts'
import type { FlangeSection } from './cad-draft-section.ts'
import type { AdditionalGroups } from './cad-draft-groups.ts'

const label = /^(?:带|加工|增加)?(?:(?:圆柱形?|柱形|圆?锥[形型]?)?沉头?孔|埋头孔|⌵|⌴)/u
const face = /^(?:加工面[为是:：=]?)?(?:正面|背面|反面|前端面|后端面)(?:加工)?/u
const width = /^(?:大端直径|大径|直径|孔径)?[为是:：=]?[ØΦ]?[+-]?\d+(?:\.\d+)?(?:mm|毫米)?/iu
const measure = /^(?:[×x*](?:深度?)?|深度?|全角|圆?锥角|夹角|顶角|角度?)[为是:：=]?[+-]?\d+(?:\.\d+)?(?:°|度|mm|毫米)?/iu
const conflict = '同组盲孔、圆柱沉孔和锥形沉孔互斥，请确认唯一孔型及其参数'

/**
 * @param text - Remaining pattern text, starting at a field boundary.
 * @param active - Whether preceding clauses already named a recess.
 * @returns Only the machining clause, leaving layout and body dimensions for the pattern parser.
 */
export function recessClause(text: string, active: boolean) {
  let rest = text.replace(face, '')
  const named = label.test(rest)
  const pair = /^[ØΦ]\d+(?:\.\d+)?[×x*]\d+(?:\.\d+)?(?:°|度)/iu.test(rest)
  if (!named && !pair && !active && !/^(?:全角|锥角|大端直径|大径)/u.test(rest)) {
    if (rest !== text && /^[，,、；;。]+/u.test(rest) && /沉孔|沉头孔|埋头孔|⌵|⌴/u.test(rest)) return text.slice(0, text.length - rest.length)
    return
  }
  rest = rest.replace(label, '').replace(face, '')
  if (named || pair || /^(?:大端直径|大径|直径|[ØΦ])/iu.test(rest)) {
    rest = rest.replace(width, '').replace(/^(?:°|度)/u, '')
  } else if (active) {
    rest = rest.replace(/^[+-]?\d+(?:\.\d+)?(?:°|度)/u, '')
  }
  rest = rest.replace(measure, '').replace(face, '')
  return text.slice(0, text.length - rest.length)
}

/**
 * @param clauses - Local machining fields.
 * @param original - Original punctuation and spelling of the note.
 * @param prior - Partial dimensions from the same pattern.
 * @returns Details or an explicit conflict for a mixed callout.
 */
export function patternRecess(clauses: string[], original: string, prior: RecessDetails): RecessDetails {
  const normalized = clauses.map(item => item.replace(/^带/u, '').replace('⌴', '圆柱沉孔'))
  const { remaining, ...details } = readRecess(normalized, original, prior)
  if (remaining.length || (!details.counterbore && !details.countersink)) return { recessIssue: details.recessIssue ?? conflict }
  if (original.length > 256) return { recessIssue: '沉孔原注法最多 256 个字符，请缩短后重新确认' }
  if (details.counterbore && !prior.counterbore?.original) details.counterbore.original = original
  if (details.countersink && !prior.countersink?.original) details.countersink.original = original
  return details
}

/** @param group - Partial group. @param thickness - Shared body thickness. @returns Missing or invalid recess dimensions. */
export function patternRecessQuestions(group: {
  holeDiameter?: number
  counterbore?: RecessDetails['counterbore']
  countersink?: RecessDetails['countersink']
  recessIssue?: string | undefined
}, thickness?: number) {
  if (group.recessIssue) return [group.recessIssue]
  if (group.countersink) {
    const labels = { diameter: '锥形沉孔大径', face: '锥形沉孔加工面', angleDegrees: '锥形沉孔全角（0°至180°之间，最多8位小数）',
      thickness: '法兰厚度最多支持 8 位小数，请重新输入厚度', penetration: '锥形沉孔会穿透，请核对大径、全角或厚度' }
    return sinkQuestions(group.countersink, group.holeDiameter, thickness).map(key => labels[key])
  }
  if (!group.counterbore) return []
  const labels = { diameter: '圆柱沉孔直径', face: '圆柱沉孔加工面', depth: '圆柱沉孔深度' }
  return counterboreQuestions(group.counterbore, group.holeDiameter ?? 0, thickness).map(key => labels[key])
}

/** A diameter edit requires an existing cylindrical recess and inherits its face and depth. */
export function revisedCounterboreDiameter(body: string, target?: FlangeChanges['target']): FlangeChanges | undefined {
  const match = /^(?:圆柱形?|柱形)?沉孔的?(?:直径|大径|孔径)(?:修改|更改|改|调整|换|设)(?:成|为|到|至)[ØΦ⌀∅]?(\d+(?:\.\d+)?)(?:mm|毫米)?$/iu.exec(body)
  if (!match) return
  const diameter = Number(match[1])
  if (!(diameter > 0 && diameter <= 1e6)) return { recessIssue: '请确认圆柱沉孔大径（mm）。' }
  if (target?.id === 'g1' && target.ordinal <= 1) target = { ordinal: 1, id: '' }
  return { counterbore: { diameter }, previousRecess: '圆柱沉孔', ...target && { target } }
}

/** @param body - Edit stripped of its additional group selector. @returns An explicit recess change or removal. */
export function revisedGroupRecess(body: string): FlangeChanges | undefined {
  if (/^(?:改为|改成|恢复为|换成|切换为)通孔$/u.test(body)) return { switchHole: true, throughOnly: true }
  if (/盲孔|钻尖|平底/u.test(body)) return
  if (/^(?:通孔|螺栓孔|底孔|孔)的?(?:直径|孔?径)/u.test(body)) return
  const remove = /^(?:取消|去掉|移除|清除|删除)(.+)$/u.exec(body)
  const plain = /^(.+?)(?:改为|改成|恢复为)通孔$/u.exec(body)
  const old = remove?.[1] ?? plain?.[1]
  if (old) {
    if (old === '沉孔') return { removeRecess: true }
    if (/^(?:圆柱形?|柱形)沉孔$/u.test(old)) return { counterboreDepth: null }
    if (/^(?:锥形沉孔|沉头孔|埋头孔|⌵)$/u.test(old)) return { countersink: null }
    return
  }
  if (!/沉孔|沉头孔|埋头孔|⌴|⌵|全角|锥角/u.test(body)) return
  const switching = /^(?:(圆柱沉孔|锥形沉孔|沉孔|通孔))?(?:改为|改成|换成|切换为)(?=(?:正面|背面|反面)?(?:圆柱|锥形|沉头|⌵|⌴))/u.exec(body)
  const text = body.slice(switching?.[0].length ?? 0).replace(/^(?:新增|增加|添加|加上?|修改|调整)/u, '')
    .replace(/(?:修改|更改|改|调整|换|设)(?:成|为|到|至)/gu, '').replace(/加工面(?=正面|背面|反面)/u, '')
  if (text === body) return
  const clauses = text.split(/(?:[，,、；;]|并且?|同时|以及|和)+/u).filter(Boolean)
  const details = patternRecess(clauses, text, {})
  if (details.recessIssue) return { recessIssue: details.recessIssue }
  return {
    ...details.counterbore && { counterbore: details.counterbore },
    ...details.countersink && { countersink: details.countersink },
    ...switching && { switchHole: true }, ...switching?.[1] && { previousRecess: switching[1] },
  }
}

/**
 * @param groups - Complete array from the selected parent.
 * @param id - Saved target identity.
 * @param request - Validated feature fields after any clarification.
 * @returns Replacement of just the selected machining operation.
 */
export function replaceGroupFeature(groups: AdditionalGroups, id: string, request: FlangeSection): AdditionalGroups {
  return groups.map((item) => {
    if (item.id !== id) return item
    const next = { ...item }
    delete next.blindHole
    delete next.taperPin
    delete next.counterbore
    delete next.countersink
    if (request.taperPin) next.taperPin = taperPinSchema.parse(request.taperPin)
    else if (request.blindHole) next.blindHole = blindHoleSchema.parse(request.blindHole)
    else if (request.counterbore) next.counterbore = counterboreSchema.parse(request.counterbore)
    else next.countersink = countersinkSchema.parse(request.countersink)
    return next
  })
}
