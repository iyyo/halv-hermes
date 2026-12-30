import type { StemClause } from './cad-draft-stem-center.ts'
import type { Segment, StemParent } from './cad-draft-stem-input.ts'
import { roughnessMarker } from './cad-draft-stem-roughness.ts'
import type { RuleChoice } from './cad-draft-stem-rule.ts'
import type { BatchQuestion } from './cad-draft-stem-batch.ts'

export type Work = {
  text: string
  segments: Segment[]
  clauses: StemClause[]
  datumEntries?: string[]
  parent?: StemParent
  missing?: string[]
  batch?: BatchQuestion
  fit?: { index: number; issue: string }
  choice?: RuleChoice
  ruleIndex?: number
}

export interface StemQuestion {
  route: 'stem-question'
  question: { id: string; question: string; options: { label: string }[] }
  work: Work
  index: number
  fields: string[]
}

export function ask(work: Work, index: number, fields: string[], issue: string, options: { label: string }[] = []): StemQuestion {
  const units = index === -2 || work.batch || roughnessMarker.test(work.clauses[index]?.text ?? issue) ? '' : '长度单位 mm，角度单位 °。'
  return {
    route: 'stem-question', work, index, fields,
    question: { id: 'stem_feature', question: '请确认' + issue + '。' + units, options },
  }
}

/** Check before compacting text, which would turn “2 1” and “2mm1” into 21. */
export function measurementIssue(raw: string, fields: string[] = []) {
  if (/\d(?:\s+|\s*(?:mm|毫米)\s*)[\d.]|\d\.\s+\d/iu.test(raw)) {
    return '尺寸数字中间不能有空格或单位，请核对后重新输入'
  }
  const compact = raw.replace(/\s+/gu, '')
  const angle = /(?:转角|角度|旋转|逆时针)[为:：=]?\d+(?:\.\d+)?(?:mm|毫米)/iu.test(compact)
  const bare = fields.length === 1 && fields[0] === '转角' && /^(?:确认)?\d+(?:\.\d+)?(?:mm|毫米)$/iu.test(compact)
  if (angle || bare) return '方头转角须用度数，例如 25°'
}
