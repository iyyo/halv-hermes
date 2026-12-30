/** Selection and comparison of revisions belonging to one local flange drawing. */
import { useCallback, useMemo, useState } from 'react'
import type { FeedbackRegion, feedbackTicket } from '../cad-feedback-contract.ts'
import { changedHoleFeatures, flangeHoleDiff, type HoleDiff } from './cad-flange-hole-diff.ts'
import { endViewFeature, holesOf } from './cad-flange-sketch.tsx'
import type { LocalCadResult } from './cad-local-progress.tsx'

type FlangeResult = LocalCadResult & { flange: NonNullable<LocalCadResult['flange']> }
/** Source revision and optional end-view location, without ticket attachments or notes. */
export type TicketLocation = Pick<ReturnType<typeof feedbackTicket.parse>, 'drawingId' | 'featureId' | 'region'>
type Comparison = { jobId: string; parentId: string; region?: FeedbackRegion; featureId?: string }

function isFlange(result: LocalCadResult): result is FlangeResult {
  return Boolean(result.flange)
}

/** @param current Active revision. @returns Inspection selection limited to the current version and pattern. */
export function useFlangeInspection(current: FlangeResult) {
  const [highlight, setHighlight] = useState<{ jobId: string; id: string }>()
  const [inspectionId, setInspectionId] = useState<string>()
  const setFeature = useCallback((id: string | undefined) => {
    setHighlight(id ? { jobId: current.jobId, id } : undefined)
  }, [current.jobId])
  const inspected = highlight?.jobId === current.jobId ? highlight.id : undefined
  const controlled = current.flange.recipe.position?.groupId
  const selectPattern = useCallback((groupId: string | undefined) => {
    if (inspected === 'position' && (groupId ?? 'g1') === controlled) return
    const prefix = groupId ? groupId + '-' : ''
    const sameFeature = ['holes', 'counterbores', 'countersinks', 'taper-other'].some(kind => endViewFeature(inspected) === prefix + kind)
    if (!sameFeature) setInspectionId(undefined)
  }, [inspected, controlled])
  return { inspected, inspectionId, setInspectionId, setFeature, selectPattern }
}

/**
 * @param initial Drawing delivered by the active conversation turn.
 * @param versions Results from the same session, ordered by creation time.
 * @returns Current revision, its direct parent and the selected stable hole identity.
 */
export function useFlangeVersions(initial: LocalCadResult, versions: LocalCadResult[]) {
  const [entryId, setEntryId] = useState(initial.jobId)
  const [selectedId, setSelectedId] = useState(initial.jobId)
  const [picked, setPicked] = useState(() => new Map<string, string>())
  const [comparison, setComparison] = useState<Comparison>()
  const [filtered, setFiltered] = useState(false)
  if (entryId !== initial.jobId) {
    setFiltered(false)
    setEntryId(initial.jobId)
    setSelectedId(initial.jobId)
    // Older revisions follow the manually selected parent hole into the comparison.
    const featureId = !initial.focusGroupId && !picked.has(initial.jobId) ? picked.get(selectedId) : undefined
    const pair = { jobId: initial.jobId, parentId: selectedId, ...(featureId && { featureId }) }
    setComparison(initial.flange?.parentId === selectedId ? pair : undefined)
  }
  const related = useMemo(() => {
    const rows = versions.filter(isFlange).filter(row => row.flange.drawingId === initial.flange?.drawingId)
    if (isFlange(initial) && !rows.some(row => row.jobId === initial.jobId)) rows.push(initial)
    return rows
  }, [versions, initial])
  const current = related.find(row => row.jobId === selectedId) ?? related.find(row => row.jobId === initial.jobId)
  if (!current) throw new Error('请重新选择法兰图纸。')
  const parent = related.find(row => row.jobId === current.flange.parentId)
  const pairMatches = comparison?.jobId === current.jobId && comparison.parentId === parent?.jobId
  const pair = pairMatches ? comparison : undefined
  const choices = related.map(({ jobId, flange }, index) => {
    const groups = [flange.recipe, ...flange.recipe.additionalGroups ?? []]
    const count = groups.reduce((sum, group) => sum + group.holeCount, 0)
    return { value: jobId, label: `第 ${index + 1} 版 · ${count} 孔`, parentId: flange.parentId }
  })
  const recipe = current.flange.recipe
  const holes = useMemo(() => holesOf(recipe), [recipe])
  const focusGroupId = current.focusGroupId ?? (current.jobId === initial.jobId ? initial.focusGroupId : undefined)
    ?? (pair ? parent?.focusGroupId : undefined) ?? recipe.position?.groupId ?? (pair ? parent?.flange.recipe.position?.groupId : undefined)
  const selectedHole = picked.get(current.jobId) ?? (focusGroupId && holes.find(hole => hole.group?.id === focusGroupId)?.id)
  const setSelectedHole = useCallback((id: string | undefined, jobId = current.jobId) => {
    setPicked((previous) => {
      const next = new Map(previous)
      if (id) next.set(jobId, id)
      else next.delete(jobId)
      return next
    })
  }, [current.jobId])
  const previousRecipe = pair && parent?.flange.recipe
  const previous = useMemo(() => previousRecipe ? holesOf(previousRecipe) : [], [previousRecipe])
  const rows = useMemo(() => previousRecipe ? flangeHoleDiff(previousRecipe, recipe, previous, holes) : [],
    [previousRecipe, recipe, previous, holes])
  const changesOnly = Boolean(pair && filtered)
  const visible = changesOnly ? rows.filter(row => row.kind !== 'kept') : rows
  const selectedRow = visible.find(row => pair?.featureId
    ? row.before?.id === pair.featureId : row.after && row.after.id === selectedHole) ?? visible[0]
  const selected = selectedRow?.after ?? holes.find(hole => hole.id === selectedHole) ?? holes[0]
  if (!selected) throw new Error('图纸中找不到孔组。')
  const afterId = pair ? selectedRow?.after?.id ?? '' : selected.id
  const changed = changedHoleFeatures(selectedRow, previousRecipe, recipe)
  const beforeId = selectedRow?.before?.id ?? ''
  const shown = changesOnly ? visible.flatMap(row => row.after ?? []) : holes
  const earlier = changesOnly ? visible.flatMap(row => row.before ?? []) : previous
  const matchedBefore = new Set<string>()
  const matchedAfter = new Set<string>()
  for (const { before, after } of rows) {
    if (before && after) {
      matchedBefore.add(before.id)
      matchedAfter.add(after.id)
    }
  }
  const added = holes.length - matchedAfter.size
  const removed = previous.length - matchedBefore.size
  const chooseRow = useCallback((row: HoleDiff) => {
    setSelectedHole(row.after?.id)
    setComparison((value) => {
      if (!value) return value
      const { jobId, parentId, region } = value
      return { jobId, parentId, ...(region && { region }), ...(row.before && { featureId: row.before.id }) }
    })
  }, [setSelectedHole])
  const toggleChanges = useCallback(() => {
    if (!changesOnly && selectedRow?.kind === 'kept') {
      const change = rows.find(row => row.kind !== 'kept')
      if (change) chooseRow(change)
    }
    setFiltered(!changesOnly)
  }, [changesOnly, selectedRow, rows, chooseRow])
  const toggleCompare = useCallback(() => {
    if (!parent) return
    const next = { jobId: current.jobId, parentId: parent.jobId }
    setFiltered(false)
    if (pair) setSelectedHole(selectedRow?.after?.id)
    setComparison(pair ? undefined : next)
  }, [pair, current.jobId, parent, selectedRow, setSelectedHole])
  const selectVersion = useCallback((id: string) => {
    setFiltered(false)
    setSelectedId(id)
    setComparison(undefined)
  }, [])
  const compareRepair = useCallback(({ drawingId, featureId, region }: TicketLocation, jobId: string) => {
    setFiltered(false)
    setSelectedId(jobId)
    setComparison({ jobId, parentId: drawingId, ...(region && { region }), ...(featureId && { featureId }) })
    setSelectedHole(undefined, jobId)
  }, [setSelectedHole])
  return { current, parent, related, choices, recipe, holes, matchedBefore, selected, afterId, beforeId, pair, previous,
    rows, shown, earlier, changed, changesOnly, selectedRow, chooseRow, toggleChanges,
    matchedAfter, added, removed, toggleCompare, selectVersion, setSelectedHole, compareRepair }
}
