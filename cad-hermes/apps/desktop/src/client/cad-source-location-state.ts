import { useCallback, useMemo, useState } from 'react'
import type { Dialog } from '@animate-ui/react/primitives/base-ui/dialog'
import type { SourceMark, SourcePage, SourcePoint } from '../cad-source-balloon-contract.ts'
import type { SourceInspection } from '../cad-source-inspection.ts'
import { sourceInspectionHint } from '../cad-source-inspection-hint.ts'

export type Direction = 'clockwise' | 'counterclockwise'
export type PositionGroup = NonNullable<SourcePage['positionGroups']>[number]

function samePoint(a: SourcePoint, b: SourcePoint | undefined) {
  return a.x === b?.x && a.y === b.y
}

/** 只按原始标注的坐标和完整读数关联位置度框，气泡移动后的中心不参与匹配。 */
export function positionGroupForMark(mark: SourceMark, groups: SourcePage['positionGroups']) {
  if (!groups?.length || mark.references?.length || mark.original !== mark.text) return
  const matches = groups.filter(group => samePoint(mark, group) && group.text === mark.text)
  if (matches.length === 1 && sourceInspectionHint(mark.text).name === '位置度') return matches[0]
}

function sameLocations(a: SourcePoint[], b: SourcePoint[]) {
  return a.length === b.length && a.every((point, index) => samePoint(point, b[index]))
}

/** The original has a downward Y axis. Rotating the page to read it preserves the winding. */
export function fromFirstHole(ring: SourcePoint[], first: SourcePoint, direction: Direction) {
  const x = ring.reduce((sum, point) => sum + point.x, 0) / ring.length
  const y = ring.reduce((sum, point) => sum + point.y, 0) / ring.length
  const angle = (point: SourcePoint) => Math.atan2(point.y - y, point.x - x)
  const sign = direction === 'clockwise' ? 1 : -1
  const sorted = ring.toSorted((a, b) => sign * (angle(a) - angle(b)))
  const start = sorted.findIndex(point => samePoint(point, first))
  if (start < 0) return []
  return [...sorted.slice(start), ...sorted.slice(0, start)]
}

type Draft = {
  method: string
  direction: Direction
  locations: SourcePoint[]
  selected: number
  replacing: boolean
}

type Prompt = 'clear' | 'discard'

/** Saved positions identify a ring only when the entire ordered sequence has one exact match. */
function matchRing(rings: SourcePoint[][], locations: SourcePoint[]) {
  const first = locations[0]
  if (!first) return
  let match: Pick<Draft, 'method' | 'direction'> | undefined
  for (const [index, ring] of rings.entries()) {
    for (const direction of ['clockwise', 'counterclockwise'] as const) {
      // 对径两孔选定首孔后只有一种点序。
      if (ring.length === 2 && direction === 'counterclockwise') continue
      if (!sameLocations(locations, fromFirstHole(ring, first, direction))) continue
      if (match) return
      match = { method: String(index), direction }
    }
  }
  return match
}

/** All point positions are confirmed together. A partial sequence exists only inside the dialog. */
export function useSourceLocations(sheet: SourcePage, text: string, plan: SourceInspection,
  onApply: (plan: SourceInspection) => void, position?: PositionGroup) {
  const [draft, setDraft] = useState<Draft>()
  const [prompt, setPrompt] = useState<Prompt>()
  const [error, setError] = useState<string>()
  const count = sourceInspectionHint(text).count
  const rings = useMemo(() => {
    if (position) return position.holes.length === plan.count ? [position.holes] : []
    if (count !== plan.count) return []
    return sheet.holeRings?.filter(ring => ring.length === count) ?? []
  }, [position, sheet.holeRings, plan.count, count])
  const unmatched = !rings.length && count === plan.count && count > 1 ? count : undefined
  const singlePdfRingCount = !position && (sheet.method === 'text' || sheet.method === 'stroke') && sheet.holeRings?.length === 1
    ? sheet.holeRings[0]?.length : undefined
  const initialMethod = rings.length ? '0' : 'manual'
  const ring = draft && rings[Number(draft.method)]
  const locations = draft?.locations ?? []
  const complete = locations.length === plan.count
  const dirty = draft && !sameLocations(locations, plan.locations ?? [])
  const placing = Boolean(draft && (draft.replacing || (!ring && !complete)))
  const reset = useCallback(() => {
    setError(undefined)
    setPrompt(undefined)
    setDraft(undefined)
  }, [])
  const change = useCallback((open: boolean, event: Dialog.Root.ChangeEventDetails) => {
    if (open) {
      const saved = plan.locations && matchRing(rings, plan.locations)
      setDraft({
        method: saved?.method ?? (plan.locations ? 'manual' : initialMethod),
        direction: saved?.direction ?? 'clockwise',
        locations: plan.locations ?? [], selected: 0, replacing: false,
      })
    } else if (prompt || dirty) {
      event.cancel()
      setPrompt(prompt ? undefined : 'discard')
    } else reset()
  }, [plan.locations, rings, initialMethod, prompt, dirty, reset])
  const restart = useCallback(() => {
    if (!draft) return
    setError(undefined)
    setDraft({ ...draft, method: ring ? draft.method : initialMethod, locations: [], selected: 0, replacing: false })
  }, [draft, ring, initialMethod])
  const method = useCallback((value: string) => {
    if (!draft || draft.locations.length) return
    setError(undefined)
    setDraft({ ...draft, method: value, selected: 0 })
  }, [draft])
  const direction = useCallback((value: Direction) => {
    if (!draft || !ring) return
    const first = draft.locations[0]
    const ordered = first ? fromFirstHole(ring, first, value) : []
    setDraft({ ...draft, direction: value, selected: 0, locations: ordered })
  }, [draft, ring])
  const select = useCallback((index: number) => {
    if (!draft || prompt) return
    setError(undefined)
    const first = ring?.[index]
    if (ring && first && !draft.locations.length) {
      setDraft({ ...draft, locations: fromFirstHole(ring, first, draft.direction), selected: 0 })
    } else if (draft.locations[index]) {
      setDraft({ ...draft, selected: index, replacing: false })
    }
  }, [draft, prompt, ring])
  const place = useCallback((point: SourcePoint) => {
    if (!draft || !placing || prompt) return
    const index = draft.replacing ? draft.selected : draft.locations.length
    const next = [...draft.locations]
    const duplicate = next.findIndex((p, i) => i !== index && Math.hypot(
      (point.x - p.x) * sheet.image.width, (point.y - p.y) * sheet.image.height,
    ) < 1)
    if (duplicate >= 0) {
      setError(`此处已有测点 ${duplicate + 1}，请选择另一个位置。`)
      return
    }
    const method = samePoint(point, next[index]) ? draft.method : 'manual'
    next[index] = point
    setError(undefined)
    setDraft({ ...draft, method, locations: next, selected: index, replacing: false })
  }, [draft, placing, prompt, sheet.image])
  const replace = useCallback(() => {
    setError(undefined)
    if (draft) setDraft({ ...draft, replacing: !draft.replacing })
  }, [draft])
  const undo = useCallback(() => {
    if (!draft) return
    const next = draft.locations.slice(0, -1)
    setError(undefined)
    setDraft({ ...draft, locations: next, selected: Math.max(0, next.length - 1), replacing: false })
  }, [draft])
  const clear = useCallback(() => { setPrompt('clear') }, [])
  const cancel = useCallback(() => { setPrompt(undefined) }, [])
  const confirm = useCallback(() => {
    if (prompt === 'clear') onApply({ ...plan, locations: undefined })
    reset()
  }, [prompt, plan, reset, onApply])
  const apply = useCallback(() => {
    if (!draft || prompt || !complete || placing || !dirty) return
    onApply({ ...plan, locations: draft.locations })
    reset()
  }, [draft, plan, prompt, complete, placing, dirty, reset, onApply])
  return { draft, ring, rings, prompt, error, complete, dirty, placing, unmatched, singlePdfRingCount,
    change, restart, method, direction, select, place, replace, undo, clear, cancel, confirm, apply }
}

export type LocationEditor = ReturnType<typeof useSourceLocations>
