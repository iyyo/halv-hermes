/** The visible candidates also define the order of continuous measurement. */
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { BalloonCandidate } from '../cad-balloon-contract.ts'
import type { BalloonDraft } from './cad-balloon-draft.ts'

const shortcuts = [
  { value: 'issue', label: '待调整' },
  { value: 'new', label: '新增' },
  { value: 'recheck', label: '待复验' },
] as const
type Shortcut = typeof shortcuts[number]['value']
type Filter = 'all' | Shortcut

function collect({ candidates, marks, parentUnavailable }: BalloonDraft) {
  const byKey = new Map(marks.map(mark => [mark.key, mark]))
  const groups: Record<Filter, BalloonCandidate[]> = { all: candidates, issue: [], new: [], recheck: [] }
  for (const row of candidates) {
    if (byKey.get(row.key)?.issue) groups.issue.push(row)
    if (!parentUnavailable && (row.change === 'new' || row.change === 'recheck')) groups[row.change].push(row)
  }
  const choices: { value: Filter; label: string }[] = [{ value: 'all', label: '查看全部' }]
  for (const { value, label } of shortcuts) {
    const count = groups[value].length
    if (count) choices.push({ value, label: label + ' ' + String(count) })
  }
  return { marks: byKey, groups, choices }
}

/**
 * @param draft Current drawing, operation and numbering mode.
 * @param selected Key shared with the drawing and feedback dialog.
 * @param onSelect Locate the first match when a shortcut is activated.
 * @returns Visible candidates, layout marks and the controlled filter.
 */
export function useBalloonFilter(draft: BalloonDraft, selected: string, onSelect: (key: string) => void) {
  const { marks, groups, choices } = useMemo(() => collect(draft), [draft])
  const scope = JSON.stringify([draft.source.sheet.versionId, draft.current?.operation, draft.mode, draft.itemIds])
  const [requested, setRequested] = useState<{ scope: string; value: Shortcut }>()
  const matches = requested?.scope === scope && groups[requested.value].some(row => row.key === selected)
  const filter = matches ? requested.value : 'all'
  // Leaving the subset or fixing the selected issue clears the shortcut until explicitly chosen again.
  useEffect(() => {
    if (requested && !matches) setRequested(undefined)
  }, [requested, matches])
  const changeFilter = useCallback((value: Filter) => {
    if (value === 'all') {
      setRequested(undefined)
      return
    }
    const first = groups[value][0]
    if (!first) return
    setRequested({ scope, value })
    onSelect(first.key)
  }, [groups, scope, onSelect])
  return { marks, choices, filter, rows: groups[filter], changeFilter }
}
