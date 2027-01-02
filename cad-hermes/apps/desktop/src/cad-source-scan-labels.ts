/** Associate each enlarged dimension with the original reading area on its dimension line. */
import { z } from 'zod'
import { sourceCandidate, sourceImage } from './cad-source-balloon-contract.ts'
import { recognizeSourceWords, type ScanWord } from './cad-source-ocr.ts'
import { scanCandidates } from './cad-source-scan-candidates.ts'

const box = sourceCandidate.shape.bounds.unwrap()
const diameterGlyph = z.strictObject({ index: z.int().min(0).max(4), count: z.int().min(2).max(32) })
export const scanLabels = z.strictObject({
  data: sourceImage.shape.data,
  cells: z.array(z.strictObject({ bounds: box, slot: box, diameter: diameterGlyph.optional() })).min(1).max(128),
})
type Box = z.infer<typeof box>

function readLabel(words: ScanWord[], slot: Box, diameter?: z.infer<typeof diameterGlyph>) {
  const inside = words.filter(word => word.right > slot.left && word.left < slot.right &&
    word.bottom > slot.top && word.top < slot.bottom).sort((a, b) => a.left - b.left)
  const first = inside[0]
  const last = inside.at(-1)
  // A cropped or missing prefix changes the meaning of the measurement.
  if (!first || !last || Math.abs(first.left - slot.left) > .002 || Math.abs(last.right - slot.right) > .002) return
  const tolerance = (slot.bottom - slot.top) * .17
  if (inside.some(word => word.top < slot.top - tolerance || word.bottom > slot.bottom + tolerance)) return
  const text = inside.map(word => word.text).join(' ').replace(/^([LD]) ([12]) (?=\d)/u, '$1$2 ')
  if (diameter) {
    // The crop excludes the independently detected slashed circle. Reject partial OCR.
    const compact = text.replace(/\s/gu, '')
    const before = compact.slice(0, diameter.index)
    const value = compact.slice(diameter.index)
    if (compact.length + 1 !== diameter.count || !/^(?:[1-9]\d*|0)(?:\.\d+)?$/u.test(value) ||
      (before && !/^[1-9]\d{0,2}[-×xX−–－]$/u.test(before))) return
    const reading = before + 'Ø' + value
    return scanCandidates([[{ ...slot, text: reading }]]).items[0]?.text
  }
  if (/^(?:0|[1-9]\d{0,5})(?:\.\d{1,5})?$/u.test(text) && Number(text) > 0) return text
  return scanCandidates([[{ ...slot, text }]]).items[0]?.text
}

/** Bare values are admitted only within a measured pair of extension lines. */
export async function readScanLabels(labels: z.infer<typeof scanLabels>) {
  const result = await recognizeSourceWords(Buffer.from(labels.data, 'base64'), 'table')
  if (result.sideways) return
  const words = result.lines.flat()
  const items = labels.cells.flatMap(({ bounds, slot, diameter }) => {
    const text = readLabel(words, slot, diameter)
    if (!text) return []
    const x = (bounds.left + bounds.right) / 2
    const y = (bounds.top + bounds.bottom) / 2
    return [{ text, bounds, x, y }]
  })
  return { items, incomplete: items.length !== labels.cells.length }
}
