import { z } from 'zod'
import { insideReading, issuedNumber, sourceDraft, sourceMarks, sourcePage,
  type SourceMark, type SourcePage, type SourcePoint } from './cad-source-balloon-contract.ts'
import { sourcePoint } from './cad-source-inspection.ts'

const mark = sourceMarks.element
const reference = mark.shape.references.unwrap().element.partial({ serial: true })

/** Validate individual entries before resolving legacy numbers and checking the whole page. */
export const draftInput = sourceDraft.extend({
  marks: z.array(mark.extend({
    references: z.array(reference).max(199).optional(),
  })).max(200),
})

/** Only the on-disk record may carry deleted anchors and an unfinished OCR recovery. */
export const storedDraft = draftInput.extend({
  photo: sourcePage.shape.photo,
  removed: z.array(sourcePoint).max(9999).optional(),
  pendingScan: z.literal(true).optional(),
}).transform(({ removed, pendingScan, ...draft }) => ({
  draft: { ...draft, marks: numberDraftMarks(draft) }, removed, pendingScan,
}))

type Stored = z.infer<typeof storedDraft>
type Draft = z.infer<typeof sourceDraft>

/**
 * @param input Stored page or incoming edit, possibly missing numbers.
 * @param previous Saved revision for an edit. Without one, retain available legacy row numbers.
 * @returns Validated marks with unique numbers across primary and linked readings.
 */
export function numberDraftMarks(input: z.infer<typeof draftInput>, previous?: z.infer<typeof sourceDraft>) {
  const saved = previous?.marks.flatMap(row => [row, ...(row.references ?? [])])
  const reserved = new Set<number>()
  const issued = issuedNumber(previous?.marks ?? [], previous?.lastNumber)
  let last = Math.max(input.lastNumber ?? 0, previous ? issued : input.marks.length)
  for (const row of input.marks) {
    for (const entry of [row, ...(row.references ?? [])]) {
      if (entry.serial === undefined) continue
      reserved.add(entry.serial)
      last = Math.max(last, entry.serial)
    }
  }

  function numberFor(entry: z.infer<typeof reference>, position?: number) {
    if (entry.serial !== undefined) return entry.serial
    if (saved) {
      const matches = saved.filter(item => item.x === entry.x && item.y === entry.y && item.original === entry.original)
      if (matches.length > 1) throw new Error('原标注对应多个编号，请重新打开图纸。')
      if (matches[0]?.serial !== undefined) return matches[0].serial
      if (entry.original !== null) throw new Error('新增原标注缺少编号，请重新打开图纸。')
    } else if (position !== undefined && !reserved.has(position)) {
      return position
    }
    return ++last
  }

  return sourceMarks.parse(input.marks.map((row, index) => ({
    ...row, serial: numberFor(row, index + 1),
    ...(row.references && { references: row.references.map(ref => ({ ...ref, serial: numberFor(ref) })) }),
  })))
}

/** Include linked readings when checking capacity, serials, recovery and deletions. */
export function originals(marks: SourceMark[]) {
  return marks.flatMap((mark, index) => [{ ...mark, serial: mark.serial ?? index + 1 }, ...(mark.references ?? [])])
}

function sameAnchor(a: SourcePoint, b: SourcePoint) {
  return a.x === b.x && a.y === b.y
}

/** Keep existing annotations authoritative, including hand placements inside a newly recognized label. */
export function recoveredReadings(saved: Stored, page: SourcePage) {
  const { draft, removed, pendingScan } = saved
  if (page.method === 'scan' && (!page.scan || (draft.scan && !pendingScan))) return
  const used = originals(draft.marks)
  const occupied = [...used, ...(removed ?? [])]
  const last = issuedNumber(draft.marks, draft.lastNumber)
  const remaining = Math.min(200 - used.length, 9999 - last)
  const suggestions: SourceMark[] = []
  for (const item of page.marks) {
    if (suggestions.length >= remaining) break
    const bounds = page.readings?.find(reading => sameAnchor(item, reading))?.bounds
    if (occupied.some(point => sameAnchor(point, item) || (bounds && insideReading(point, bounds)))) continue
    suggestions.push({ ...item, serial: last + suggestions.length + 1 })
  }
  if (suggestions.length || (page.method === 'scan' && !draft.scan)) return suggestions
}

/** Validate original text, anchor and serial against the same trusted page used to offer suggestions. */
export function nextDraft(body: Draft, existing: Stored | undefined, page: SourcePage | undefined, scan: Draft['scan']) {
  const { marks } = body
  const prior = existing?.draft
  const initial = !prior && page && (page.method !== 'scan' || scan) ? page.marks : []
  const previous = originals(prior?.marks ?? initial)
  const issued = issuedNumber(prior?.marks ?? initial, prior?.lastNumber)
  const saved = new Map(previous.map(item => [item.serial, item]))
  const offered = existing && page ? recoveredReadings(existing, page) : undefined
  const submitted = originals(marks)
  const retained = new Set(submitted.map(item => item.serial))
  let accepted = false
  for (const item of submitted) {
    if (item.serial > issued) {
      if (item.original === null) continue
      // Legacy first saves can carry numbered CAD annotations without a vector preview.
      if (!prior && page?.method === 'cad' && !initial.length) continue
      const match = offered?.[item.serial - issued - 1]
      if (!match || match.original !== item.original || !sameAnchor(match, item)) {
        throw new Error('新增气泡请使用手动补标。')
      }
      accepted = true
      continue
    }
    const before = saved.get(item.serial)
    if (!before || before.original !== item.original || !sameAnchor(before, item)) {
      throw new Error('原标注与编号不符，请重新打开图纸。')
    }
  }
  const lastNumber = Math.max(issued, body.lastNumber ?? 0)
  const highest = issuedNumber(marks)
  const draft: Draft = {
    revision: body.revision + 1, marks, ...(scan && { scan }),
    ...(lastNumber > highest && { lastNumber }),
  }
  const removed = [...(existing?.removed ?? [])]
  const deleted = previous.filter(item => !retained.has(item.serial))
  // Bulk recovery assigns the whole contiguous range. A cleared batch leaves just its high-water mark.
  const clearedBatch = offered && highest <= issued && lastNumber === issued + offered.length
  if (offered && (accepted || clearedBatch)) {
    for (const item of originals(offered)) {
      if (item.serial <= Math.max(lastNumber, highest) && !retained.has(item.serial)) deleted.push(item)
    }
  }
  for (const item of deleted) {
    if (!removed.some(point => sameAnchor(point, item))) removed.push({ x: item.x, y: item.y })
  }
  const occupied = [...submitted, ...removed]
  const pendingScan = scan && existing && (!prior?.scan || existing.pendingScan) &&
    scan.items.some(item => !occupied.some(point => sameAnchor(point, item) || insideReading(point, item.bounds)))
  const stored = {
    ...draft, photo: page?.photo ?? prior?.photo,
    ...(removed.length && { removed }), ...(pendingScan && { pendingScan: true }),
  }
  return { draft, stored }
}
