import type { FeatureResult } from './cad-draft-stem-features.ts'
import type { Segment } from './cad-draft-stem-input.ts'
import { reviseThread } from './cad-draft-thread-edit.ts'
import type { StemQuestion } from './cad-draft-stem-question.ts'

export const depthChoice = '内螺纹要修改的深度'
const unspecified = /^(?:内螺纹孔?|螺纹孔?)(?:的)?深度?/u
const depths = [
  { label: '有效深度', key: 'length' },
  { label: '底孔圆柱深度', key: 'drillDepth' },
  { label: '钻尖深度', key: 'tipDepth' },
] as const

/** 即使只有一项满足边界，也须用户指明具体深度。 */
export function threadDepthQuestion(item: Segment, text: string, original: string): FeatureResult | undefined {
  if (!unspecified.test(text)) return
  const thread = item.thread
  if (thread?.kind !== 'internal') return { kind: 'invalid', issue: '原轴段没有内螺纹，请核对加工端' }
  const change = text.replace(unspecified, '')
  const options = []
  const values = []
  for (const { label, key } of depths) {
    values.push(label + ' ' + String(thread[key]) + ' mm')
    const candidate = reviseThread(item, '内螺纹' + label + change, original)
    if (candidate?.kind === 'ready') options.push({ label })
  }
  const current = '原图' + values.join('、')
  if (!options.length) return { kind: 'invalid', issue: current + '。请核对原值和新值，明确要修改的一项深度' }
  const unit = /(?:mm|毫米)$/iu.test(change) ? '' : ' mm'
  return { kind: 'missing', fields: [depthChoice], options, hint: current + '。请选择要' + change + unit + '的尺寸' }
}

export function specifyDepth(request: StemQuestion, text: string, reply: string) {
  const normalized = reply.replace(/^确认/u, '').replace(/^(?:内螺纹|螺纹)的?/u, '')
  const choice = request.question.options.find(({ label }) => label === normalized || label.slice(0, -1) === normalized)
  if (!choice) return
  return text.replace(/(?:内螺纹孔?|螺纹孔?)(?:的)?深度?/u, '内螺纹' + choice.label)
}
