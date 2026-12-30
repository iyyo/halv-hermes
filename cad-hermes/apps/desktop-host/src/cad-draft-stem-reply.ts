import { stemAnswer, type StemQuestion } from './cad-draft-stem.ts'
import { depthChoice } from './cad-draft-thread-depth.ts'

export function centerReply(request: StemQuestion, text: string) {
  const { work, fields } = request
  return !work.parent && fields[0] === '位置' && work.clauses.length === 1
    && work.clauses[0]?.text === '中心孔' && work.text.endsWith('，中心孔')
    && /^(?:左端|右端|两端|双端|左右两端|2[×x*]).*中心孔/iu.test(text.trim())
}

const position = /^(左端|右端|首段|末段|第(\d+|[一二三四五六七八九十])段)的?/u
const feature = /^(方头|铣方|外螺纹|内螺纹)的?/u
const edit = /改|调整|换成|换为|新增|增加|删除|移除|取消|去掉|→/u

function end(match: RegExpExecArray, count: number) {
  if (match[1] === '左端' || match[1] === '首段') return 1
  if (match[1] === '右端' || match[1] === '末段') return count
  const ordinal = match[2] ?? ''
  return /^\d+$/u.test(ordinal) ? Number(ordinal) : '一二三四五六七八九十'.indexOf(ordinal) + 1
}

/** 只有同端同特征的补答才去掉重复前缀。错端或冲突继续原追问，显式改版交回路由。 */
export function locatedFeatureAnswer(request: StemQuestion, answer: string) {
  const { work, fields, index } = request
  const clause = work.clauses[index]?.text
  if (!clause || !fields.length || edit.test(answer)) return
  const square = fields.some(field => ['方头对边边长', '铣方长度', '转角'].includes(field))
  const depth = fields[0] === depthChoice
  if (!square && !depth && clause.lastIndexOf('外螺纹') <= clause.lastIndexOf('内螺纹')) return
  const source = position.exec(clause)
  const text = answer.replace(/\s+/gu, '').replace(/[。！!]+$/u, '')
  const target = position.exec(text)
  const label = feature.exec(text.replace(position, ''))
  if (!source || !target || !label) return
  const count = work.segments.length
  if (end(source, count) !== end(target, count)) return request
  const expected = depth ? '内螺纹' : '外螺纹'
  if (square ? label[1] !== '方头' && label[1] !== '铣方' : label[1] !== expected) return request
  const detail = text.slice(target[0].length + label[0].length)
  // “左端方头14”可能在重述对边，不能把 14 当作缺失的转角。
  if (!detail || /^\d+(?:\.\d+)?(?:mm|毫米)?$/iu.test(detail)) return request
  return stemAnswer(request, detail, answer) ?? request
}
