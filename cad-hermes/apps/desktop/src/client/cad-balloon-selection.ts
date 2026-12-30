import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BalloonCandidate } from '../cad-balloon-contract.ts'

type Target = { item: string; point: string | undefined }

/** 按检验特性和测点在按组、逐孔两种编号之间定位，重复选择同一行也重新居中。 */
export function useBalloonSelection(candidates: BalloonCandidate[] | undefined, initial: Target) {
  const [selected, setSelected] = useState(initial)
  const workspace = useRef<HTMLDivElement>(null)
  const focusTarget = useRef<string | undefined>(undefined)
  const selection = useMemo(() => {
    const active = candidates?.find(row => row.item.id === selected.item &&
      (!selected.point || row.positions.some(point => point.id === selected.point))) ?? candidates?.[0]
    const point = active?.positions.find(row => row.id === selected.point) ?? active?.positions[0]
    return { active, point, key: active?.key ?? '' }
  }, [candidates, selected])
  const select = useCallback((key: string, point?: string) => {
    const row = candidates?.find(candidate => candidate.key === key)
    if (!row) return
    setSelected((previous) => {
      const retained = previous.item === row.item.id && row.positions.some(position => position.id === previous.point)
      return { item: row.item.id, point: point ?? (retained ? previous.point : row.positions[0]?.id) }
    })
  }, [candidates])
  const focus = useCallback((key: string) => {
    focusTarget.current = key
    select(key)
  }, [select])
  useEffect(() => {
    if (focusTarget.current !== selection.key) return
    focusTarget.current = undefined
    // 未放置的气泡只有清单行。常规点选和连续实测保留当前控件的焦点。
    const target = workspace.current?.querySelector<SVGElement | HTMLElement>('[data-key][aria-pressed="true"]')
    target?.focus({ preventScroll: true })
  }, [selection])
  return { selection, select, setSelected, workspace, focus }
}
