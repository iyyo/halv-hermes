/** Printed mechanical callouts on one raster page, in the OCR engine's reading order. */
import { sourceInspectionHint } from './cad-source-inspection-hint.ts'
import type { ScanWord } from './cad-source-ocr.ts'

type Bounds = Omit<ScanWord, 'text'>
type Candidate = { text: string; x: number; y: number; bounds: Bounds }

const diameter = /^[Ø∅⌀Φφϕø]/u
const heading = /^(?:[Dd][123]?|L[12]?|H|b|f)(?=$|[\s:：=])|^(?:DN|PN|SR|R[az]?|Z|孔径|直径|长度|角度)/u
const column = /^(?:[Dd][123]?|L[12]?|H|b|f)(?:\s*[:：=]\s*|\s+)/u
const decimal = /^(?:\d{1,12}(?:\.\d{1,12})?|\.\d{1,12})$/u
const holes = /^[1-9]\d{0,2}\s*[xX×−–－-]\s*[Ø∅⌀Φφϕø]/u
const numbered = /^(?:\d+(?:\.\d+)?|\.\d+)\s*(?:mm|[μµu]m|°|±|[+＋−–－-])/u

function dimension(text: string) {
  if (!text || text.length > 160) return false
  const value = text.replace(column, '')
  if (/^[+＋−–－-]/u.test(value)) return false
  // A bare table column can be printed without a property name, unit or limits.
  if (value !== text) {
    if (value.includes('°')) return false
    if (decimal.test(value)) return Number(value) > 0
  }
  const hint = sourceInspectionHint(text)
  const reading = text.replace(/^D1\s*[/／]\s*PCD/iu, '')
  if (/[±+＋/／]/u.test(reading)) return hint.upperLimit !== undefined
  return Boolean(hint.name || hint.unit)
}

function annotationLine(words: ScanWord[]) {
  // WinRT can return notes and standard identifiers one character at a time.
  const text = words.map(word => word.text).join('').replace(/\s/gu, '')
  const rest = text.replace(/孔径|直径|长度|角度|通孔|PCD|mm|um/giu, '')
  if (/\p{Script=Han}|[a-z]{3}|GB|JB|HG|SH|NB|SY|EN|BS/iu.test(rest)) return false
  if (/^\(?\d{1,3}[.．、)）](?!\d)/u.test(text)) return false
  if (/^\d+$/u.test(words[0]?.text ?? '') && heading.test(words[1]?.text ?? '')) return false
  return !/\d{4}[-./／]\d{1,2}[-./／]\d{1,2}/u.test(text)
}

// A rotated page has top-to-bottom word order in the original PNG.
function adjacent(a: ScanWord, b: ScanWord) {
  const height = Math.max(a.bottom - a.top, b.bottom - b.top)
  const width = Math.max(a.right - a.left, b.right - b.left)
  const horizontal = a.bottom > b.top && b.bottom > a.top && b.left >= a.left && b.left - a.right <= 2 * height
  const vertical = a.right > b.left && b.right > a.left && b.top >= a.top && b.top - a.bottom <= 2 * width
  return horizontal || vertical
}

function candidate(words: ScanWord[], text: string): Candidate | undefined {
  if (!dimension(text)) return
  let left = 1
  let top = 1
  let right = 0
  let bottom = 0
  let previous: ScanWord | undefined
  for (const word of words) {
    if (previous && !adjacent(previous, word)) return
    left = Math.min(left, word.left)
    top = Math.min(top, word.top)
    right = Math.max(right, word.right)
    bottom = Math.max(bottom, word.bottom)
    previous = word
  }
  return { text, x: (left + right) / 2, y: (top + bottom) / 2, bounds: { left, top, right, bottom } }
}

function startsField(text: string, words: ScanWord[], index: number) {
  const next = words[index]?.text
  if (!next) return false
  // Retain a legible PCD independently if the preceding column label is uncertain.
  if (/^PCD/iu.test(next)) return !/^D1\s*[/／]$/iu.test(text)
  if (diameter.test(next)) return dimension(text)
  if (/^d$/iu.test(next) && /^Z\s*[-x×−–－]$/iu.test(text)) return false
  if (next === 'H' && diameter.test(text) && /^\d{1,2}$/u.test(words[index + 1]?.text ?? '')) return false
  if (heading.test(next)) return true
  if (!/^[.\d]/u.test(next)) return /^[Dd][?Il]$/u.test(next)
  const lookahead = words.slice(index, index + 3).map(word => word.text).join(' ')
  if (holes.test(lookahead)) return /\d/u.test(text)
  if (/^(?:[Dd] [123]|L [12])$/u.test(text)) return false
  return numbered.test(lookahead) && dimension(text)
}

function* lineCandidates(line: ScanWord[]) {
  if (!annotationLine(line)) return
  const words = line.map(word => ({ ...word, text: word.text.trim().replace(/\s+/gu, ' ') }))
  let start = 0
  let text = ''
  for (const [index, word] of words.entries()) {
    const separator = /^[;；|、]$/u.test(word.text)
    if (text && (separator || startsField(text, words, index))) {
      yield candidate(words.slice(start, index), text)
      start = index
      text = ''
    }
    if (separator) {
      start = index + 1
      continue
    }
    text = text ? text + ' ' + word.text : word.text
    const following = words[index + 1]?.text
    if (following && (heading.test(following) || diameter.test(following) || /^PCD/iu.test(following))) {
      text = text.replace(/\s*[,，;；|、]$/u, '')
    }
  }
  if (text) yield candidate(words.slice(start), text)
}

/**
 * @param lines OCR word boxes grouped by line in normalized original PNG coordinates.
 * @returns Up to 200 distinct readings. Flag truncated lists and unresolved dimension prefixes.
 */
export function scanCandidates(lines: ScanWord[][]): { items: Candidate[]; incomplete: boolean } {
  const items: Candidate[] = []
  const seen = new Set<string>()
  let incomplete = false
  for (const line of lines) {
    if (line.some((word, i) => /^[DL]\?$/u.test(word.text) && decimal.test(line[i + 1]?.text ?? ''))) {
      incomplete = true
    }
    for (const item of lineCandidates(line)) {
      if (!item) continue
      const key = [item.text, item.x.toFixed(5), item.y.toFixed(5)].join('|')
      if (seen.has(key)) continue
      if (items.length === 200) return { items, incomplete: true }
      seen.add(key)
      items.push(item)
    }
  }
  return { items, incomplete }
}
