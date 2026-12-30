/** Resolve a B center drill callout against the selected end(s), never a size table. */
import { machiningIssue, stemSegment, type Segment } from './cad-draft-stem-input.ts'
import { position, remove, segmentIndex } from './cad-draft-stem-revision.ts'

export const bothEnds = /^(?:(?:左右两端|两端|双端)(?:各|均)?(?:2[×xX*])?|2[×xX*])/u
export const centerStart = /^(?:左右两端|两端|双端|2[×x*])(?:各|均)?(?:加工|新增|增加|加上?|添加|开设|开)?(?:B(?:型|\d)|中心孔)/iu
const fields = {
  diameter: '小径', outerDiameter: '保护锥大径', seatDiameter: '工作锥大径',
  depth: '端面至圆柱末端深', tipDepth: '钻尖深',
}
type Key = keyof typeof fields
type Result = { issue: string; fields: string[] } | { updates: Map<number, Segment> }
export type StemClause = { text: string; original: string }

/** A reply for a newly drilled end must not change the existing end's inherited sizes. */
export function centerRevision(clause: StemClause, segments: Segment[]): StemClause[] {
  if (!bothEnds.test(clause.text) || !clause.text.includes('中心孔')) return [clause]
  const left = !!segments[0]?.centerHole
  const right = !!segments.at(-1)?.centerHole
  if (left === right) return [clause]
  const detail = clause.text.replace(bothEnds, '')
  return ['左端', '右端'].map(end => ({ ...clause, text: end + detail }))
}

function invalid(issue: string): Result {
  return { issue, fields: [] }
}

/**
 * @param segments - Current stem including earlier cuts.
 * @param clause - Center drill requirement and original annotation.
 * @param revision - Whether to allow editing existing holes.
 * @returns All requested end changes together, or a clarification.
 */
export function centerCut(segments: Segment[], clause: StemClause, revision: boolean): Result {
  const text = clause.text.replace(remove, '')
  const label = position.exec(text)?.[1]
  const both = bothEnds.test(text)
  if (!both && !label) return { fields: ['位置'], issue: '中心孔位置（左端、右端或两端）' }
  const targets = label ? [segmentIndex(label, segments.length)] : [0, segments.length - 1]
  const detail = text.replace(both ? bothEnds : position, '')
  const input = remove.test(clause.text) ? '取消' + detail : detail
  const result = drill(segments, targets, input, clause.original, revision)
  return 'issue' in result ? { ...result, issue: (label ?? '两端') + result.issue } : result
}

function drill(segments: Segment[], targets: number[], input: string, original: string, revision: boolean): Result {
  if (targets.some(i => i !== 0 && i !== segments.length - 1)) return invalid('中心孔位置仅限左端或右端')
  const updates = new Map<number, Segment>()
  const deleting = /^(?:取消|移除|删除|去掉|清除)(?:B型)?中心孔$/iu.test(input)
  const change = /(?:调整|修改|更改|改|设|换)(?:为|成|到|至)/u
  let body = input.replace(/(?<=\d)(?:mm|毫米)(?![\d.])/giu, '')
    .replace(new RegExp('(?<![\\d.])' + change.source, 'gu'), '')
    .replace(/^(?:新增|增加|加工|加上?|添加|开设|开|钻)(?:一个|个)?/u, '')
    .replace(/中心孔/u, '，')
  const form = /B/iu.test(body)
  body = body.replace(/B型?(?=\d)/giu, '小径').replace(/B型?/iu, '')
    .replace(/(小径\d+(?:\.\d+)?)[/／](?=\d)/u, '$1，保护锥大径')
    .replace(/(?:自|从)?端面(?:至|到)圆柱末端深度?|圆柱末端深度?|圆柱深度?/u, fields.depth)
    .replace(/(?:另计)?钻尖深度?/u, fields.tipDepth)
  const values: Partial<Record<Key, number>> = {}
  const before: Partial<Record<Key, number>> = {}
  const keys = Object.keys(fields) as Key[]
  const size = /[ØΦ]?(\d+(?:\.\d+)?)/u
  for (const key of keys) {
    const pattern = new RegExp(fields[key] + '[为:：=]?(?:' + size.source + change.source + ')?' + size.source, 'iu')
    const match = pattern.exec(body)
    if (!match) continue
    if (match[1]) before[key] = Number(match[1])
    values[key] = Number(match[2])
    body = body.replace(pattern, '，')
  }
  if (!deleting && (body.replace(/[，,、；;。]/gu, '') || /\d\s+\d/u.test(original))) {
    return invalid('B 型中心孔的注法，请逐项标明尺寸并核对重复项')
  }
  for (const target of targets) {
    const item = segments[target]
    if (!item) return invalid('中心孔所在端的轴段')
    const previous = item.centerHole
    if (deleting) {
      if (!revision || !previous) return invalid('要移除的现有中心孔位置')
      updates.set(target, { ...item, centerHole: null })
      continue
    }
    if (item.square || item.thread || item.slot || item.chamfer || (!revision && previous)) return invalid('同一轴段最多一种加工特征')
    if (keys.some(key => before[key] !== undefined && before[key] !== previous?.[key])) {
      return invalid('中心孔修改前的尺寸与原图不一致')
    }
    const missing: string[] = []
    if (!previous && !form) missing.push('中心孔型式（B 型）')
    const data = { ...previous, ...values }
    for (const key of keys) if (data[key] === undefined) missing.push(fields[key])
    if (missing.length) return { issue: '中心孔的' + missing.join('、'), fields: missing }
    if (previous && !Object.keys(values).length) return invalid('中心孔要修改的尺寸')
    const parsed = stemSegment.safeParse({ ...item, centerHole: { ...data, form: 'B', original: previous?.original ?? original } })
    if (!parsed.success) return invalid('中心孔各尺寸须为正数，最多三位小数')
    const issue = machiningIssue(parsed.data, true)
    if (issue) return invalid(issue)
    updates.set(target, parsed.data)
  }
  return { updates }
}
