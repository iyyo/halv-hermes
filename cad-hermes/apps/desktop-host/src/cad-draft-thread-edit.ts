import { checkValue } from './cad-draft-dimension-change.ts'
import type { FeatureResult } from './cad-draft-stem-features.ts'
import { machiningIssue, stemSegment, type Segment } from './cad-draft-stem-input.ts'
import { measurementIssue } from './cad-draft-stem-question.ts'

type Thread = NonNullable<Segment['thread']>
const prefix = /^(内螺纹|外螺纹|螺纹)的?/u
const change = /改为|改成|改到|改至|调整为|换成|换为|→/u
const invalid = { kind: 'invalid', issue: '请核对原螺纹类型、字段、原值和新值，每次只改一项' } as const

function hand(text: string) {
  if (text === '左旋' || text === 'LH') return 'left'
  if (text === '右旋' || text === 'RH') return 'right'
}

function designation(thread: Thread, field: string, raw: string, after: string): Thread | undefined {
  const previous = raw.replace(/^[从由]/u, '')
  if (raw && !previous) return
  if (field === '旋向') {
    const next = hand(after)
    if (!next || next === thread.hand || (previous && hand(previous) !== thread.hand)) return
    return { ...thread, hand: next }
  }
  if (after === thread.grade || (previous && previous !== thread.grade)) return
  return { ...thread, grade: after }
}

function size(previous: string, next: string, current: number, diameter = false) {
  // 在转为浮点数前拒绝小于整微米的尾数，包括会被 Number 舍入的旧值。
  if ([previous, next].some(value => /\.\d{3}\d*[1-9]/u.test(value))) return
  if (diameter) {
    previous = previous.replace(/^([从由]?)[ØΦ⌀∅](?=\d)/iu, '$1')
    next = next.replace(/^[ØΦ⌀∅](?=\d)/iu, '')
  }
  const value = checkValue(previous + '改为' + next, current)
  if (value !== current) return value
}

function tip(thread: Extract<Thread, { kind: 'internal' }>, before: string, after: string) {
  const current = thread.tipDepth
  const fromFlat = /^(?:底孔|孔底)?(?:从|由)?平底$/u.test(before)
  const depth = /^(?:底孔)?钻尖(?:深度?|高度?)(.*)$/u.exec(before)
  if (fromFlat && current !== 0) return
  if (!fromFlat && !depth && !/^(?:底孔|孔底|(?:底孔)?钻尖)?$/u.test(before)) return
  if (after === '平底') return size(depth?.[1] ?? '', '0', current)
  const pointed = /^钻尖(?:深度?|高度?)(.+)$/u.exec(after)
  if (!depth && !pointed) return
  const value = size(depth?.[1] ?? '', pointed?.[1] ?? after, current)
  if (pointed && value === 0) return
  return value
}

function update(thread: Thread, before: string, after: string): Thread | undefined {
  const code = /^(旋向|精度等级|等级|公差等级|公差带|精度)/u.exec(before)
  if (code) return designation(thread, code[0], before.slice(code[0].length), after)
  const field = /^(螺距|有效长度?|有效深度?|小径|根径|牙底径|底孔直径|底孔圆柱段?深度?)(.*)$/u.exec(before)
  const name = field?.[1]
  const previous = field?.[2] ?? ''
  if (name === '螺距') {
    const pitch = size(previous, after, thread.pitch)
    if (pitch !== undefined) return { ...thread, pitch }
    return
  }
  if (name?.startsWith('有效')) {
    if (thread.kind === 'external' && name.startsWith('有效深')) return
    const length = size(previous, after, thread.length)
    if (length !== undefined) return { ...thread, length }
    return
  }
  if (thread.kind === 'external') {
    if (name !== '小径' && name !== '根径' && name !== '牙底径') return
    const rootDiameter = size(previous, after, thread.rootDiameter, true)
    if (rootDiameter !== undefined) return { ...thread, rootDiameter }
    return
  }
  if (name === '底孔直径') {
    const drillDiameter = size(previous, after, thread.drillDiameter, true)
    if (drillDiameter !== undefined) return { ...thread, drillDiameter }
    return
  }
  if (name?.startsWith('底孔圆柱')) {
    const drillDepth = size(previous, after, thread.drillDepth)
    if (drillDepth !== undefined) return { ...thread, drillDepth }
    return
  }
  const tipDepth = tip(thread, before, after)
  if (tipDepth !== undefined) return { ...thread, tipDepth }
}

/** 修改已有螺纹的单项参数。端位和整类替换由外层解析。 */
export function reviseThread(item: Segment, text: string, original: string): FeatureResult | undefined {
  const compact = text.replace(/\s+/gu, '')
  const match = prefix.exec(compact)
  if (!match) return
  const thread = item.thread
  const expected = thread?.kind === 'internal' ? '内螺纹' : '外螺纹'
  if (!thread || (match[1] !== '螺纹' && match[1] !== expected)) return invalid
  const issue = measurementIssue(original) ?? measurementIssue(text)
  if (issue) return { kind: 'invalid', issue }
  const [before, after, extra] = compact.slice(match[0].length).split(change)
  if (before === undefined || !after || extra !== undefined) return invalid
  const updated = update(thread, before, after)
  if (!updated) return invalid
  const parsed = stemSegment.safeParse({ ...item, thread: { ...updated, original } })
  if (!parsed.success) return invalid
  const geometry = machiningIssue(parsed.data, true)
  return geometry ? { kind: 'invalid', issue: geometry } : { kind: 'ready', item: parsed.data }
}
