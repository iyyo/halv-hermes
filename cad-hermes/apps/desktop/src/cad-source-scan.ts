/** Resolve raster annotations in the coordinate system of the verified preview. */
import { sourceScan } from './cad-source-balloon-contract.ts'
import { recognizeSourceWords, type ScanWord } from './cad-source-ocr.ts'
import { scanCandidates } from './cad-source-scan-candidates.ts'
import { readScanLabels } from './cad-source-scan-labels.ts'
import { readScanTable } from './cad-source-scan-table.ts'

function horizontal({ text, left, top, right, bottom }: ScanWord): ScanWord {
  return { text, left: top, top: 1 - right, right: bottom, bottom: 1 - left }
}

function unavailable(error: unknown) {
  // A busy crop must leave the page retryable instead of caching a partial scan.
  if (error instanceof Error && 'code' in error && error.code === 'OCR_BUSY') throw error
  return undefined
}

/**
 * @param png Rendered PDF page or orientation-corrected drawing photo.
 * @param table Optional two-row valve table detected on this page.
 * @param labels Enlarged crops bound to dimension lines, in original page coordinates.
 * @returns Recognized regions or undefined if local recognition was unavailable.
 */
export async function readSourceScan(png: Buffer, table?: Parameters<typeof readScanTable>[0],
  labels?: Parameters<typeof readScanLabels>[0]) {
  const [recognized, grid, local] = await Promise.all([
    recognizeSourceWords(png).catch(unavailable),
    table && readScanTable(table).catch(unavailable),
    labels && readScanLabels(labels).catch(unavailable),
  ])
  if (!recognized && !grid && !local?.items.length) return
  const sideways = grid?.sideways ?? recognized?.sideways ?? false
  const lines = recognized?.lines ?? []
  const printed = scanCandidates(sideways ? lines.map(line => line.map(horizontal)) : lines)
  const cells = grid?.items ?? []
  const separate = printed.items.filter(({ bounds }) => !cells.some(({ bounds: cell }) =>
    bounds.left < cell.right && cell.left < bounds.right && bounds.top < cell.bottom && cell.top < bounds.bottom))
  const items = [...cells, ...separate]
  const original = !sideways ? items : items.map(({ text, x, y, bounds }) => ({
    text, x: 1 - y, y: x,
    bounds: { left: 1 - bounds.bottom, top: bounds.left, right: 1 - bounds.top, bottom: bounds.right },
  }))
  for (const item of local?.items ?? []) {
    const box = item.bounds
    if (!original.some(({ bounds }) => bounds.left < box.right && box.left < bounds.right &&
      bounds.top < box.bottom && box.top < bounds.bottom)) original.push(item)
  }
  const incomplete = !recognized || printed.incomplete || (table && !grid) || grid?.incomplete === true ||
    (labels && !local) || local?.incomplete === true || original.length > 200
  return sourceScan.parse({ items: original.slice(0, 200), incomplete, sideways })
}

/** Rotate the row-major ink mask with the page so automatic numbering still avoids printed text. */
export function sidewaysInk(ink: string) {
  const rows: string[] = []
  for (let x = 255; x >= 0; x--) {
    let row = ''
    for (let y = 0; y < 256; y++) row += ink.charAt(y * 256 + x)
    rows.push(row)
  }
  return rows.join('')
}
