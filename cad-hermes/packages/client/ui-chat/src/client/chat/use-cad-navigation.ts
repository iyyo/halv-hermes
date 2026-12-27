import { useCallback, useEffect, useRef } from 'react'
import type { TurnRailItem } from './turn-rail-items.ts'

/** Bridge the sibling desktop attachment controls to the same paged jump as a turn mark. */
export function useCadNavigation(items: readonly TurnRailItem[], navigate: (item: TurnRailItem) => void) {
  const frame = useRef<HTMLDivElement>(null)
  const desktop = '__HALV_CAD_DESKTOP__' in globalThis
  useEffect(() => {
    if (!desktop) return
    const conversation = frame.current?.closest('[data-conversation-session]')
    if (!conversation) return
    const jump = (event: Event) => {
      if (!(event instanceof CustomEvent)) return
      const item = items.find(row => row.turn === event.detail)
      if (item) navigate(item)
    }
    conversation.addEventListener('halv-cad-turn-jump', jump)
    return () => { conversation.removeEventListener('halv-cad-turn-jump', jump) }
  }, [desktop, items, navigate])
  const select = useCallback((item: TurnRailItem) => {
    navigate(item)
    if (desktop) frame.current?.dispatchEvent(new CustomEvent('halv-cad-turn-selected', { bubbles: true, detail: item.turn }))
  }, [desktop, navigate])
  return { frame, desktop, select }
}
