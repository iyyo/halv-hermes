import type { Stem } from './cad-draft-stem-input.ts'

const select = /(?:按(?:照)?|采用|使用|套用)(?:企标|企业标准)/u
const square = /方头|铣方|□/u
const parameter = /^(系列|工序)\s*(?:为|是|[:：=])?\s*(.+)$/u

export type RuleChoice = { series?: string; operation?: string; invalid?: boolean }

/** Consume only named, independent parameters. Keep spaces inside a product code. */
export function ruleParameter(choice: RuleChoice, token: string) {
  const match = parameter.exec(token.trim())
  if (!match?.[2]) return false
  const key = match[1] === '系列' ? 'series' : 'operation'
  const value = match[2].trim()
  if (choice[key] || value.length > 64 || /\p{Cc}/u.test(value) || select.test(value)) choice.invalid = true
  else choice[key] = value
  return true
}

/** A separate opt-in applies only when exactly one square can be identified. */
export function selectRule(text: string, clauses: { text: string }[]) {
  if (!select.test(text.replace(/\s+/gu, ''))) return
  const marked = clauses.filter(item => select.test(item.text))
  const targets = marked.length ? marked : clauses.filter(item => square.test(item.text))
  const target = targets[0]
  if (targets.length !== 1 || !target || !square.test(target.text)) return -1
  target.text = target.text.replace(select, '，')
  if (select.test(target.text)) return -1
  return clauses.indexOf(target)
}

export function ruleRequested(text: string) {
  return select.test(text.replace(/\s+/gu, ''))
}

export function standaloneRule(text: string) {
  return text.replace(select, '') === ''
}

/** Restore the resolved measurement from Main. A revision passes only its parent ID back to Main. */
export function deliveredStem(stem: Stem, receipt: string): Stem | undefined {
  const { ruleScope, segments } = stem
  if (!ruleScope) return stem
  const left = ruleScope.end === 'left'
  const cut = segments.at(left ? 0 : -1)?.square
  if (!cut) return
  const lines = receipt.split(/\r?\n/u).filter(line => line.startsWith('方头企标:'))
  if (lines.length) {
    const match = /^方头企标: (左端|右端) □(\d+(?:\.\d{1,3})?) mm · 版本 [1-9]\d*$/u.exec(lines[0] ?? '')
    if (lines.length !== 1 || match?.[1] !== (left ? '左端' : '右端')) return
    const side = Number(match[2])
    if (side <= 0 || side > 10000 || (cut.side !== undefined && cut.side !== side)) return
    cut.side = side
  }
  if (cut.side === undefined) return
  return { units: 'mm', segments, ...stem.datums && { datums: stem.datums } }
}
