/** Recover group-local machining notes after layout and whitespace normalization. */
import { isTaperCallout, readTaperPin, taperClause, taperMarker, type TaperDetails } from './cad-draft-taper-pin.ts'

/** @param raw - Original text of one group. @param notes - Recognized fields. @returns The original spelling and separators. */
export function originalNote(raw: string, notes: string[]) {
  const chars = [...raw.matchAll(/[^\s，,、；;。]/gu)]
  const compact = chars.map(match => match[0]).join('').replace(/[⌀∅]/gu, 'Ø')
  let offset = 0
  let original = ''
  for (const note of notes) {
    const index = compact.indexOf(note, offset)
    const start = chars[index]?.index
    const end = chars[index + note.length - 1]?.index
    if (start === undefined || end === undefined) return notes.join('，')
    if (original) original += index === offset ? raw.slice((chars[offset - 1]?.index ?? 0) + 1, start) : '，'
    original += raw.slice(start, end + 1)
    offset = index + note.length
  }
  return original
}

/** @param text - One compact pattern. @returns Whether end-specific fields identify a taper pin. */
export function hasTaperFields(text: string) {
  return taperMarker.test(text) || /锥度|[大小]端为?基准|大端加工面|(?:正面|背面|反面)大端(?!直径)/u.test(text)
}

/** @param text - Compact change. @returns The individual taper fields for the single-group parser. */
export function taperFields(text: string) {
  const fields: string[] = []
  while (text) {
    text = text.replace(/^(?:[，,、；;。]|并且?|同时|以及|和)+(?:把|将)?/u, '')
    if (!text) break
    const field = taperClause(text)
    if (!field) return
    fields.push(field)
    text = text.slice(field.length)
  }
  return fields
}

/**
 * @param clauses - Pin fields in the current pattern, including any explicit print callout.
 * @param raw - Unmodified user text for this pattern.
 * @param prior - Previously confirmed fields of the same group.
 * @returns Confirmed fields and the earliest user annotation.
 */
export function patternTaper(clauses: string[], raw: string, prior: TaperDetails): TaperDetails {
  const original = originalNote(raw, clauses)
  const specification = clauses.find(item => /^(?:引用)?规格/u.test(item))
  const source = specification ? originalNote(raw, [specification]) : original
  const fields = clauses.filter(item => !isTaperCallout(item.replace(/(?:mm|毫米)$/iu, '')))
  const { taperPin, taperIssue, remaining } = readTaperPin(fields, source, prior)
  if (!prior.taperPin?.original || prior.taperPin.original.length > 256) taperPin.original = original
  if (remaining.length) return { taperPin, taperIssue: '请核对锥销孔参数' }
  return { taperPin, taperIssue }
}
