/** Keep pointer previews in SVG space until the workspace accepts a single release. */
import { useCallback, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react'
import type { SourcePoint, sourceLayout } from '../cad-source-balloon-contract.ts'

type Layout = ReturnType<typeof sourceLayout>
type Options = {
  layout: Layout
  disabled: boolean
  placing: boolean
  move?: (index: number, point: SourcePoint) => void
  select?: (index: number) => void
  place: (point: SourcePoint) => void
}
type Gesture = {
  svg: SVGSVGElement
  pointer: number
  start: SourcePoint
  shifted: boolean
  drag?: { index: number; offset: SourcePoint }
}

function coordinates(event: MouseEvent<SVGSVGElement>) {
  const matrix = event.currentTarget.getScreenCTM()
  if (!matrix) return
  const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse())
  if (Number.isFinite(point.x) && Number.isFinite(point.y)) return point
}

function position(event: PointerEvent<SVGSVGElement>, gesture: Gesture, layout: Layout) {
  const { start, drag } = gesture
  if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < 3) return
  gesture.shifted = true
  if (!drag) return
  const point = coordinates(event)
  if (!point) return
  // Leave room for rounding on the return trip through normalized original-page coordinates.
  const { radius, width, height } = layout
  const margin = radius + 8 * Number.EPSILON * Math.max(width, height)
  return {
    x: Math.max(margin, Math.min(width - margin, point.x - drag.offset.x)),
    y: Math.max(margin, Math.min(height - margin, point.y - drag.offset.y)),
  }
}

/**
 * @param options Original page layout and the workspace's selection and placement actions.
 * @returns SVG handlers and the provisional center of the captured number.
 */
export function useSourceBalloonDrag({ layout, disabled, placing, move, select, place }: Options) {
  const gesture = useRef<Gesture | undefined>(undefined)
  const suppressClick = useRef(false)
  const [preview, setPreview] = useState<{ index: number; center: SourcePoint }>()
  const cancel = useCallback(() => {
    const active = gesture.current
    if (!active) return
    gesture.current = undefined
    suppressClick.current = true
    setPreview(undefined)
    if (typeof active.svg.hasPointerCapture === 'function' && active.svg.hasPointerCapture(active.pointer)) {
      active.svg.releasePointerCapture(active.pointer)
    }
  }, [])
  useLayoutEffect(() => {
    cancel()
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !gesture.current) return
      event.preventDefault()
      event.stopPropagation()
      cancel()
    }
    window.addEventListener('keydown', escape, true)
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('blur', cancel)
    }
  }, [cancel, layout, disabled, placing])
  const start = useCallback((event: PointerEvent<SVGSVGElement>) => {
    if (gesture.current || !event.isPrimary || event.button !== 0 || disabled) return
    suppressClick.current = false
    const svg = event.currentTarget
    const start = { x: event.clientX, y: event.clientY }
    const press = { svg, pointer: event.pointerId, start, shifted: false }
    if (!(event.target instanceof Element) || event.target.closest('[data-location]')) return
    const target = event.target.closest<SVGElement>('[data-index]')
    if (!target) {
      if (placing) {
        svg.setPointerCapture(event.pointerId)
        gesture.current = press
      }
      return
    }
    const index = Number(target.dataset.index)
    const row = layout.rows[index]
    const point = coordinates(event)
    if (!row || !point) return
    event.preventDefault()
    target.focus({ preventScroll: true })
    svg.setPointerCapture(event.pointerId)
    const offset = { x: point.x - row.center.x, y: point.y - row.center.y }
    gesture.current = { ...press, drag: { index, offset } }
  }, [disabled, placing, layout])
  const drag = useCallback((event: PointerEvent<SVGSVGElement>) => {
    const active = gesture.current
    if (!active || active.pointer !== event.pointerId) return
    const center = position(event, active, layout)
    setPreview(center && active.drag && !placing ? { index: active.drag.index, center } : undefined)
  }, [layout, placing])
  const finish = useCallback((event: PointerEvent<SVGSVGElement>) => {
    const active = gesture.current
    if (!active || active.pointer !== event.pointerId) return
    gesture.current = undefined
    setPreview(undefined)
    const center = position(event, active, layout)
    suppressClick.current = active.shifted || Boolean(active.drag)
    if (!active.drag || disabled) return
    if (center && !placing) move?.(active.drag.index, layout.original(center))
    else if (!active.shifted) select?.(active.drag.index)
  }, [layout, disabled, placing, move, select])
  const lost = useCallback((event: PointerEvent<SVGSVGElement>) => {
    if (gesture.current?.pointer === event.pointerId) cancel()
  }, [cancel])
  const filterClick = useCallback((event: MouseEvent<SVGSVGElement>) => {
    if (disabled || suppressClick.current) {
      event.stopPropagation()
      suppressClick.current = false
    }
  }, [disabled])
  const allowKey = useCallback(() => { suppressClick.current = false }, [])
  const click = useCallback((event: MouseEvent<SVGSVGElement>) => {
    if (!placing || event.button !== 0) return
    const point = coordinates(event)
    if (point && point.x >= 0 && point.y >= 0 && point.x <= layout.width && point.y <= layout.height) {
      place(layout.original(point))
    }
  }, [layout, placing, place])
  return {
    preview, gesture,
    handlers: { onPointerDown: start, onPointerMove: drag, onPointerUp: finish, onPointerCancel: lost,
      onLostPointerCapture: lost, onClickCapture: filterClick, onKeyDownCapture: allowKey, onClick: click },
  }
}
