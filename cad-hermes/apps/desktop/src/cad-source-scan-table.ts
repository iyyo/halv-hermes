/** Match OCR to the measured grid before giving an otherwise bare number a dimension name. */
import { z } from 'zod'
import { sourceCandidate, sourceImage } from './cad-source-balloon-contract.ts'
import { recognizeSourceWords, type ScanWord } from './cad-source-ocr.ts'

const fraction = z.number().min(0).max(1)
const span = z.tuple([fraction, fraction]).refine(([left, right]) => left < right)
export const scanTable = z.strictObject({
  data: sourceImage.shape.data, sideways: z.boolean(),
  cells: z.array(z.strictObject({
    header: span, value: span, bounds: sourceCandidate.shape.bounds.unwrap(),
  })).min(8).max(9),
})
type Table = z.infer<typeof scanTable>

function readCell(words: ScanWord[], [left, right]: [number, number]) {
  const inside = words.filter(word => word.right > left && word.left < right).sort((a, b) => a.left - b.left)
  const first = inside[0]
  const last = inside.at(-1)
  // Reject text spanning adjacent cells, and partial reads that lost leading or trailing strokes.
  if (!first || !last || Math.abs(first.left - left) > .003 || Math.abs(last.right - right) > .003) return
  return inside.map(word => word.text).join('').replace(/\s/gu, '').replace(/[—–−－]/gu, '-')
}

function validValue(header: string, value: string) {
  if (header === 'Z-d') return /^[1-9]\d{0,2}-[Øø∅⌀Φφ]?(?:[1-9]\d{0,4}|0(?=\.))(?:\.\d{1,4})?$/u.test(value)
  return /^\d{1,5}(?:\.\d{1,4})?$/u.test(value) && Number(value) > 0
}

/**
 * @param table Cropped text in two rows plus per-column source positions.
 * @returns Verified column associations in the horizontal reading orientation.
 */
export async function readScanTable(table: Table) {
  const page = await recognizeSourceWords(Buffer.from(table.data, 'base64'), 'table')
  if (page.sideways) return
  const words = page.lines.flat()
  const headers = words.filter(word => word.bottom < .5)
  const values = words.filter(word => word.top > .5)
  const expected = ['DN', 'L', ...(table.cells.length === 9 ? ['L2'] : []), 'D', 'D1', 'D2', 'b', 'f', 'Z-d']
  const items = []
  let incomplete = false
  for (const [index, cell] of table.cells.entries()) {
    const header = readCell(headers, cell.header)?.replace(/^D[Il]$/u, 'D1').replace(/^Z-[Øø∅⌀Φφ]d$/u, 'Z-d')
    if (!header || header !== expected[index]) return
    const value = readCell(values, cell.value)
    if (!value || !validValue(header, value)) {
      incomplete = true
      continue
    }
    if (header === 'DN') continue
    const { bounds } = cell
    const x = (bounds.left + bounds.right) / 2
    const y = (bounds.top + bounds.bottom) / 2
    items.push({ text: header + ' ' + value, bounds, x, y })
  }
  return { items, incomplete, sideways: table.sideways }
}
