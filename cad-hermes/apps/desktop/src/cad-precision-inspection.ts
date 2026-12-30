/** Admission rules shared by the review form and the trusted desktop process. */
import { detailId, matchesProjection, projectionId, sourcePathOf, type PrecisionItem, type PrecisionReview } from './cad-precision-contract.ts'
import { comparePage, confirmedDecisions } from './cad-precision-pair.ts'

type Match = NonNullable<PrecisionReview['viewMatches']>[number]

export function sectionLabel(section: NonNullable<Match['projections'][number]['section']>, zh: boolean) {
  const stepped = section.cutSegment !== undefined
  const name = zh ? (stepped ? '阶梯剖面' : '剖面') : (stepped ? 'Stepped section' : 'Section')
  return name + ' ' + section.label
}

export function projectionIds(matches: PrecisionReview['viewMatches']) {
  const ids = new Set<string>()
  const targets = new Set<string>()
  for (const match of matches ?? []) {
    if (match.detail) {
      const target = [...match.detail.insertPath, match.detail.circleHandle].join('/')
      if (targets.has(target)) throw new Error('详图圆关联了多个来源，请重新核对。')
      targets.add(target)
      ids.add(detailId(match, match.detail))
    }
    for (const projection of match.projections) {
      const id = projectionId(match, projection)
      if (ids.has(id)) throw new Error('投影依据重复，请重新读图。')
      ids.add(id)
    }
  }
  return ids
}

function title(review: PrecisionReview, field: 'number' | 'revision') {
  const values = new Set(review.titleEvidence?.dwg.filter(row => row.field === field).map(row => row.value))
  return values.size === 1 ? [...values][0] : undefined
}

function identify(review: PrecisionReview, match: Match, zh: boolean) {
  const evidence = review.inspectionEvidence
  const titles = review.titleEvidence
  if (!evidence || evidence.incomplete || titles?.incomplete || (titles?.dwg.length ?? 0) >= 64) {
    return zh ? '读图依据不完整，请重新读图。' : 'Incomplete evidence. Reopen the drawing.'
  }
  if (review.units !== 'mm') return zh ? '请使用毫米单位的原图。' : 'Select a drawing in millimetres.'
  if (!title(review, 'number') || !title(review, 'revision')) {
    return zh ? '请核实原图的图号和版次后重新读图。' : 'Verify the drawing number and revision, then reopen the drawing.'
  }
  if (evidence.paired) {
    const pages = match.pdfLocation ? [match.pdfLocation.page] : [...new Set(titles?.pdf.map(item => item.page))]
    if (!pages.length || pages.some(page => comparePage(titles, page) !== 'match')) {
      return zh ? '请重新选择图号、版次一致的 PDF。' : 'Select a PDF with matching drawing number and revision.'
    }
  }
}

function inspect(review: PrecisionReview, match: Match, zh: boolean) {
  const id = [...match.insertPath, match.circleHandle].join('/')
  const diameter = Number(match.diameter.toPrecision(14))
  const label = 'Ø' + String(diameter) + ' · ' + match.viewName + ' · ' + id
  const replies = new Map(review.viewDecisions?.map(item => [item.id, item.status]))
  const sides = match.projections.filter(view => replies.get(projectionId(match, view)) === 'same')
  const detail = match.detail
  const includeDetail = detail && replies.get(detailId(match, detail)) === 'same'
  const views = [match.viewName, ...sides.map(view => view.section
    ? sectionLabel(view.section, zh) + ' · ' + view.viewName
    : view.viewName)]
  if (includeDetail) views.push(detail.viewName)
  let blocked = identify(review, match, zh)
  if (!blocked && (match.projections.some(view => !replies.has(projectionId(match, view)))
      || (detail && !replies.has(detailId(match, detail))))) {
    blocked = zh ? '请先核对该圆的全部投影和详图。' : 'Review all projections and details of this circle.'
  }
  if (!blocked && !sides.length) {
    blocked = zh ? '需要至少一个核对为同一特性的投影。' : 'Confirm at least one matching projection.'
  }
  const confirmed = confirmedDecisions(review)
  const linked = review.inspectionEvidence?.links.filter((link) => {
    const path = link.insertPath.join('/')
    if (match.insertPath.join('/') === path && link.circles.includes(match.circleHandle)) return true
    if (includeDetail && detail.insertPath.join('/') === path && link.circles.includes(detail.circleHandle)) return true
    return sides.some(view => matchesProjection(link, view))
  }) ?? []
  const decisions = linked.map(link => confirmed.find(decision => decision.id === link.id))
  if (!blocked && decisions.some((item, index) =>
    !item || Math.abs(item.value * (linked[index]?.radius ? 2 : 1) - match.diameter) > 1e-8)) {
    blocked = zh ? '请先确认关联尺寸，读数须与原图直径一致。' : 'Resolve related dimensions against the source diameter.'
  }
  return { id, diameter, label, blocked, views, sides, decisions, match }
}

/** Return selectable source circles with their current admission result. */
export function inspectionChoices(review: PrecisionReview, zh = true) {
  return review.viewMatches?.map(match => inspect(review, match, zh)) ?? []
}

/**
 * @param choices Admission results for the current revision.
 * @param id Primary source circle.
 * @param items Saved characteristics in this revision.
 * @returns Other eligible circles in the same block instance with the exact source diameter.
 */
export function batchChoices(choices: ReturnType<typeof inspectionChoices>, id: string, items: PrecisionItem[]) {
  const excluded = new Set(items.map(item => item.id))
  const seen = new Set<string>()
  for (const choice of choices) {
    if (seen.has(choice.id)) excluded.add(choice.id)
    seen.add(choice.id)
  }
  const primary = choices.find(choice => choice.id === id)
  if (!primary || primary.blocked || excluded.has(id)) return []
  const path = primary.match.insertPath.join('/')
  return choices.filter(choice => choice.id !== id && !choice.blocked && !excluded.has(choice.id)
    && choice.match.insertPath.join('/') === path && choice.match.diameter === primary.match.diameter)
}

function selected(review: PrecisionReview, item: PrecisionItem) {
  const candidate = review.viewMatches?.find(match => [...match.insertPath, match.circleHandle].join('/') === item.id)
  if (!candidate) throw new Error('找不到来源圆，请重新读图。')
  const choice = inspect(review, candidate, true)
  if (choice.blocked) throw new Error(choice.blocked)
  if (choice.diameter + item.lower <= 0 || choice.diameter + item.lower >= choice.diameter + item.upper) {
    throw new Error('请核对极限尺寸。')
  }
  return choice
}

/** A previous confirmation never transfers to a different set of accepted features or readings. */
export function retainItems(previous: PrecisionReview, next: PrecisionReview) {
  if (!previous.inspectionItems?.length) return
  const before = inspectionChoices(previous)
  const after = inspectionChoices(next)
  next.inspectionItems = previous.inspectionItems.filter((item) => {
    const current = after.find(choice => choice.id === item.id)
    const original = before.find(choice => choice.id === item.id)
    return current && !current.blocked && JSON.stringify(current) === JSON.stringify(original)
  })
}

/** Locks belong to one placement. Nested blocks have their own independent placements. */
export function retainPlacements(review: PrecisionReview, changedPath?: string) {
  const active = new Set(review.inspectionItems?.map(item => item.id))
  if (review.inspectionPositions) {
    review.inspectionPositions = Object.fromEntries(Object.entries(review.inspectionPositions)
      .filter(([id]) => active.has(id) && sourcePathOf(id) !== changedPath))
  }
  if (review.inspectionViewports) {
    const paths = new Set([...active].map(sourcePathOf))
    const entries = Object.entries(review.inspectionViewports).filter(([path]) => paths.has(path))
    review.inspectionViewports = entries.length ? Object.fromEntries(entries) : undefined
  }
}

/** Append new characteristics in request order. Edits and removals address one circle. */
export function updateItem(review: PrecisionReview, id: string, item: PrecisionItem | null, additionalIds?: string[]) {
  const items = [...(review.inspectionItems ?? [])]
  const index = items.findIndex(row => row.id === id)
  if (additionalIds && (!item || index >= 0)) throw new Error('仅新增检验特性时可同时加入其他孔。')
  if (!item) {
    if (index < 0) throw new Error('找不到该检验特性。')
    items.splice(index, 1)
  } else {
    if (item.id !== id) throw new Error('来源圆不符。')
    selected(review, item)
    if (additionalIds) {
      const choices = batchChoices(inspectionChoices(review), id, items)
      const available = new Set(choices.map(choice => choice.id))
      if (additionalIds.some(target => !available.delete(target))) {
        throw new Error('请核对同一图块内的同径孔，每个可加入的来源圆只能选择一次。')
      }
      return [...items, item, ...additionalIds.map(target => ({ ...item, id: target }))]
    }
    items[index < 0 ? items.length : index] = item
  }
  return items
}

/** Removing a row reserves its number for this file and source circle. */
export function inspectionNumbers(review: PrecisionReview, items: PrecisionItem[]) {
  const numbers = { ...review.inspectionNumbers }
  const allocated = Object.values(numbers)
  if (new Set(allocated).size !== allocated.length) throw new Error('气泡编号重复。')
  let last = allocated.reduce((maximum, number) => Math.max(maximum, number), 0)
  for (const item of [...(review.inspectionItems ?? []), ...items]) {
    if (numbers[item.id] !== undefined) continue
    last += 1
    if (last > 999999) throw new Error('气泡编号已用完。')
    numbers[item.id] = last
  }
  return numbers
}

/** Build the print data from saved evidence only. Pending and excluded views cannot supply annotations. */
export function sheetData(review: PrecisionReview) {
  const items = review.inspectionItems
  if (!items?.length || new Set(items.map(item => item.id)).size !== items.length) throw new Error('请核对检验特性清单。')
  const numbers = inspectionNumbers(review, items)
  return {
    number: title(review, 'number'), revision: title(review, 'revision'), reviewRevision: review.revision,
    ...(review.inspectionViewports && { viewports: review.inspectionViewports }),
    items: items.map((item) => {
      const { match, diameter, views } = selected(review, item)
      const position = review.inspectionPositions?.[item.id]
      return { ...item, number: numbers[item.id], position, nominal: diameter, views, match: { ...match, pdfLocation: undefined } }
    }),
  }
}
