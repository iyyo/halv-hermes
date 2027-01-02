/** Parse terminal outside chamfers without treating shaft fits or square dimensions as callouts. */
import { checkValue } from './cad-draft-dimension-change.ts'
import { batchDimensions } from './cad-draft-stem-batch.ts'
import { machiningIssue, stemSegment, type Segment } from './cad-draft-stem-input.ts'
import { ask, type StemQuestion, type Work } from './cad-draft-stem-question.ts'
import { position, remove, segmentIndex } from './cad-draft-stem-revision.ts'

/** Bare callouts require a clause or segment boundary. A fit such as Ø30c2 is not a cut. */
const chamferPrefix = /(?:^|[端段的，,、；;]|并且?|以及|同时)(?:新增|增加|添加|加工|加上?|改为|改成)?/u
const chamferSize = /(?:C(?:\d|$)|\d+(?:\.\d+)?(?:mm|毫米)?[×x*]\d+(?:\.\d+)?(?:°|度))/u
export const chamferMarker = new RegExp('倒角|' + chamferPrefix.source + chamferSize.source, 'iu')
const add = /^(?:新增|增加|添加|加工|加上?|车)(?:一个|个)?/u
const name = /^(?:外圆)?倒角(?:的?尺寸)?[为:：=，,]?/u
const change = /(?:修改|更改|改|调整|换|设)(?:为|成|到|至)|→/u
const split = /[，,、；;]|并且?|以及|同时|和|及|(?<=\d|mm|毫米)(?=(?:新增|增加|加上?|添加)(?:外圆)?倒角)/u
const locationField = '倒角位置'
const sizeField = '倒角尺寸'

function callout(text: string) {
  const original = text.replace(name, '').replace(/(?:外圆)?倒角$/u, '')
  const match = /^(?:C(\d+(?:\.\d+)?)(?:mm|毫米)?|(\d+(?:\.\d+)?)(?:mm|毫米)?[×x*]45(?:°|度))$/iu.exec(original)
  if (match) return { size: Number(match[1] ?? match[2]), angleDegrees: 45 as const, original }
}

/**
 * @param body - Compact revision with the part prefix removed.
 * @param work - Copy of the parent dimensions to edit together with the cut.
 * @returns The combined request, or undefined if a clause is unaccounted for.
 */
export function chamferRevision(body: string, work: Work): Work | undefined {
  const lengths: string[] = []
  let previousLength: string | undefined
  for (const raw of body.split(split)) {
    if (!raw) continue
    const clause = raw.replace(/^(?:把|将|给|在)/u, '')
    const label = position.exec(clause)?.[1]
    const detail = clause.replace(position, '').replace(/^改长(?=[为到至成])/u, '长改')
    if (label && /^(?:段长|长度?)/u.test(detail) && !chamferMarker.test(detail)) {
      lengths.push(label + detail)
      previousLength = label
      continue
    }
    if (!chamferMarker.test(clause)) return
    const prefix = clause.match(add)?.[0] ?? clause.match(remove)?.[0] ?? ''
    const rest = clause.slice(prefix.length).replace(/^(?:阶梯阀杆|阶梯轴|台阶轴|阀杆)的?/u, '')
    const located = position.exec(rest)
    let text = located ? located[0] + prefix + rest.slice(located[0].length) : prefix + rest
    if (!located && previousLength && lengths.length === 1 && !work.clauses.length) {
      const target = segmentIndex(previousLength, work.segments.length)
      if (target === 0 || target === work.segments.length - 1) text = previousLength + clause
    }
    work.clauses.push({ text, original: raw })
    previousLength = undefined
  }
  return lengths.length ? batchDimensions(lengths.join('，'), work) : work
}

/**
 * @param work - Original request used to retry missing values.
 * @param index - Clause being processed.
 * @param segments - Working copy with all requested length changes.
 * @param ends - Ends already specified in this turn.
 * @returns A clarification if this cut cannot be applied.
 */
export function chamferCut(work: Work, index: number, segments: Segment[], ends: Set<number>) {
  const text = work.clauses[index]?.text ?? ''
  const label = position.exec(text)?.[1]
  if (!label) return ask(work, index, [locationField], '外圆倒角位置（首段左端或末段右端）')
  const target = segmentIndex(label, segments.length)
  const item = segments[target]
  if (!item || (target !== 0 && target !== segments.length - 1)) return ask(work, index, [], '外圆倒角仅可在首段或末段')
  if (ends.has(target)) return ask(work, index, [], label + '唯一的倒角要求')
  ends.add(target)
  const side = target === 0 ? /^左端的?/u : /^右端的?/u
  const detail = text.replace(position, '').replace(side, '')
    .replace(/^((?:外圆)?倒角)(移除|去掉|取消|删除|清除)$/u, '$2$1')
  const prior = item.chamfer
  if (remove.test(detail)) {
    if (!work.parent || !prior || !/^(?:外圆)?倒角$/u.test(detail.replace(remove, ''))) {
      return ask(work, index, [], label + '要取消的现有外圆倒角')
    }
    segments[target] = { ...item, chamfer: null }
    return
  }
  const input = detail.replace(add, '').replace(name, '')
  const values = input.split(change)
  const before = values.length === 2 ? values[0] : undefined
  const value = values.at(-1) ?? ''
  const resize = prior && /倒角的?尺寸/u.test(detail) ? checkValue(input, prior.size) : undefined
  if (values.length > 2 || (values.length === 2 && !work.parent) || (prior && add.test(detail))
    || (before && resize === undefined && (!prior || callout(before.replace(/^(?:从|由)/u, ''))?.size !== prior.size))) {
    return ask(work, index, [], label + '的原倒角和唯一的新尺寸')
  }
  const cut = resize === undefined ? callout(value) : { ...prior, size: resize }
  if (!cut) {
    const fields = !value || /^(?:C|\d+(?:\.\d+)?(?:mm|毫米)?(?:[×x*]\d+(?:\.\d+)?[°度])?|45[°度])$/iu.test(value) ? [sizeField] : []
    return ask(work, index, fields, label + '外圆倒角的完整注法，仅支持 45°，例如 C2 或 2×45°')
  }
  const chamfer = { ...cut, original: prior?.original ?? cut.original }
  const parsed = stemSegment.safeParse({ ...item, chamfer })
  if (!parsed.success) return ask(work, index, [], label + '倒角尺寸须为正数，精确至整微米')
  const issue = machiningIssue(parsed.data, true)
  if (issue) return ask(work, index, [], label + '的加工要求，' + issue)
  segments[target] = parsed.data
}

/**
 * @param request - Pending chamfer clarification.
 * @param text - Original clause at the requested end.
 * @param reply - Compact user answer.
 * @returns A completed clause, the pending question for a retry, or undefined for unrelated input.
 */
export function chamferAnswer(request: StemQuestion, text: string, reply: string) {
  const answer = reply.replace(/^确认/u, '')
  const label = position.exec(answer)?.[1]
  const detail = answer.replace(position, '')
  const count = request.work.segments.length
  if (detail && !chamferMarker.test(detail) && !/^[\d.+-]/u.test(detail)) return
  if (request.fields[0] === locationField) {
    if (!label) return request
    if (!detail) return label + text
    const cut = callout(detail)
    if (!cut) return request
    const original = text.replace(add, '')
    if (callout(original)?.size === cut.size) return label + text
    if (!original.replace(name, '')) return label + text + cut.original
    return request
  }
  const end = position.exec(text)?.[1]
  if (!end || (label && segmentIndex(end, count) !== segmentIndex(label, count))) return request
  return callout(detail) ? end + detail : request
}
