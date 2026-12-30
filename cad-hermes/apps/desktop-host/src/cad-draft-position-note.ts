/** Separate position callouts before bolt-circle, machining and flatness parsing. */
import { invalidTolerance, positionSchema, type Position, type PositionDetails } from './cad-draft-position.ts'

const group = /^(?:受控)?(?:孔组(?:改为|改成|[为是:：=])?)?([Gg]\d+|主组|首组|第一组)(?:螺栓)?(?:孔组|组孔|通孔|孔)?的?/u
const header = /^(?:要求|标注|增加|新增|添加|加上?|补充|设置|并|且)?(?:法兰)?/u
const title = /^(?:螺栓孔组?|通孔|孔组|孔)?的?位置度的?(?:公差)?(?:带直径|值|直径)?(?:为|是|取|[:：=]|≤|不大于)?/u
const value = /^(?:公差带直径|公差值?|直径)?[为是:：=]?[ØΦ⌀∅]?(\d+(?:\.\d{1,6})?|\.\d{1,6})(?:mm|毫米)?$/iu
const datumStart = /^(?:[以按带]?基准(?!端|截面|[为是:：=]?[大小]端)|[A-Za-z]{1,3}(?:[=:：为是]|基体|本体|内孔|外圆|正面|背面|[Gg]\d|定位孔|[\/|｜]|$))/u
const reference = /^([A-Z]{1,2})(?:为|是|[:：=])?(?:基体|本体)?(正面|背面|反面|内孔轴线|外圆轴线|([Gg]\d+)(?:组)?定位孔轴线)$/u
const features = new Map<string, Position['datums'][number]['feature']>([
  ['正面', 'front'], ['背面', 'back'], ['反面', 'back'], ['内孔轴线', 'boreAxis'], ['外圆轴线', 'outerAxis'],
])
const invalid = '请单独给出一个受控孔组、位置度公差带直径和有序基准，其他修改请分开确认'
const tooLong = '位置度原注法须为 1～256 字符，请重新确认'

/** @param text - A normalized group name. @returns Its stable ID and the unmatched text. */
export function positionGroup(text: string) {
  const match = group.exec(text)
  if (!match?.[1]) return
  const groupId = /^[Gg]/u.test(match[1]) ? match[1].toLowerCase() : 'g1'
  return { groupId, rest: text.slice(match[0].length) }
}

function readDatums(text: string) {
  const datums: Position['datums'] = []
  for (const part of text.split(/[，/|｜]|(?<=轴线|正面|背面|反面)(?=(?:基准)?[A-Z])/u)) {
    const entry = part.replace(/^(?:按|以|带)?基准(?:特征|顺序)?(?:依次)?(?:改为|改成|[为是:：=])?/u, '')
    const match = reference.exec(entry)
    if (!match?.[1] || !match[2]) return []
    const label = match[1]
    if (match[3]) datums.push({ label, feature: 'holeAxis', groupId: match[3].toLowerCase() })
    else {
      const feature = features.get(match[2])
      if (!feature) return []
      datums.push({ label, feature })
    }
  }
  return datums
}

function readNote(original: string, reply: boolean): PositionDetails {
  const position: Partial<Position> = {}
  const text = original.replace(/\s+/gu, '').replace(/[,、；;·]/gu, '，')
  if (original.length > 256) return { position, positionIssue: tooLong }
  if (/\d\s+\d/u.test(original) || text.indexOf('位置度') !== text.lastIndexOf('位置度')) {
    return { position, positionIssue: invalid }
  }
  const references: string[] = []
  let hasValue = false
  for (let part of text.split('，')) {
    if (part.includes('位置度')) {
      part = part.replace(header, '')
      const target = positionGroup(part)
      if (target) {
        if (position.groupId) return { position, positionIssue: invalid }
        position.groupId = target.groupId
        part = target.rest
      }
      if (!title.test(part)) return { position, positionIssue: invalid }
      part = part.replace(title, '')
      if (!part) continue
    }
    const target = positionGroup(part)
    if (target?.rest === '') {
      if (position.groupId) return { position, positionIssue: invalid }
      position.groupId = target.groupId
      continue
    }
    if (datumStart.test(part)) {
      references.push(part)
      continue
    }
    const index = part.indexOf('基准')
    if (index > 0) {
      references.push(part.slice(index))
      part = part.slice(0, index)
    }
    if (hasValue) return { position, positionIssue: invalid }
    hasValue = true
    let size = value.exec(part)
    if (!size && !/^(?:[ØΦ⌀∅]|[ØΦ⌀∅]?[-+.\d]+(?:mm|毫米|μm|cm)?)$/iu.test(part)) {
      const shorthand = /^(.+?)([A-Z](?:[\/|｜][A-Z])*)$/u.exec(part)
      size = value.exec(shorthand?.[1] ?? '')
      if (!size || !shorthand?.[2]) return { position, positionIssue: invalid }
      references.push(shorthand[2])
    }
    const tolerance = Number(size?.[1])
    if (positionSchema.shape.tolerance.safeParse(tolerance).success) position.tolerance = tolerance
  }
  if (references.length) position.datums = readDatums(references.join('，'))
  if (hasValue && !position.tolerance) return { position, positionIssue: invalidTolerance }
  if (!reply || text.includes('位置度')) position.original = original
  return { position }
}

/** @param source - Verbatim input or normalized drawing subject.
 * @param reply - Recognize labelled partial answers without a repeated title.
 * @returns The isolated callout plus every other drawing clause.
 */
export function separatePosition(source: string, reply = false) {
  const parts = source
    .replace(/(?<=\d|mm|毫米|时针|编号|平底|°)(?<![Gg]\d{1,6})\s*(?=(?:[Gg]\d+|主组|第一组)?(?:螺栓孔组?|通孔|孔组|孔)?位置度)/gu, '，')
    .replace(/(?<=基体[正背]面)\s*(?=基体|[正背]面)/gu, '，')
    .replace(/(?<=轴线)\s*(?=基体净厚|(?:基体)?(?:正面|背面)?(?:平面度|RF|凸台|沉孔|盲孔)|PCD|孔数|孔径|首孔|分度圆|圆柱深|钻尖深)/gu, '，')
    .replace(/(位置度[^，,、；;。！!]*?(?:\d|mm|毫米))\s*(?=基体净厚|孔径|孔数|首孔|PCD|分度圆)/giu, '$1，')
    .split(/([，,、；;。！!·])/u)
  let remaining = ''
  let note = ''
  let last = -1
  for (let index = 0; index < parts.length; index += 2) {
    const raw = parts[index] ?? ''
    const part = raw.replace(/\s+/gu, '')
    if (!part) continue
    const separator = parts[index - 1] ?? ''
    const adjacent = last === index - 2
    const measurement = /^(?:[ØΦ⌀∅]|公差带直径|公差值?[为是:：=]?[ØΦ⌀∅])/iu.test(part) ||
      (adjacent && /位置度(?:公差)?$/u.test(note.trim()) && value.test(part))
    const related = (reply || adjacent) && (datumStart.test(part) || positionGroup(part)?.rest === '' || measurement)
    if (part.includes('位置度') || related) {
      if (note) note += adjacent ? separator : '，'
      note += raw
      last = index
    } else {
      if (remaining) remaining += separator
      remaining += raw
    }
  }
  return { remaining: remaining.trim(), ...note && readNote(note.trim(), reply) }
}
