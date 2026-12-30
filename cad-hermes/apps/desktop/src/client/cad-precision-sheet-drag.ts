import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type RefObject } from 'react'
import type { sheetPreview } from '../cad-precision-preview-contract.ts'

type Sheet = ReturnType<typeof sheetPreview.parse>
type Target = Sheet['targets'][number]
type Point = { x: number; y: number }
type Gesture = {
  area: HTMLAreaElement
  pointer: number
  target: Target
  start: Point
  offset: Point
}
type Options = {
  image: RefObject<HTMLImageElement | null>
  sheet: Pick<Sheet, 'targets' | 'width'>
  disabled: boolean
  onPosition?: ((id: string, position: Point | null) => Promise<boolean>) | undefined
  onSelect: (id: string) => void
}

function coordinates(event: PointerEvent, image: HTMLImageElement | null, width: number) {
  const rect = image?.getBoundingClientRect()
  if (!rect?.width) return
  const ratio = width / rect.width
  return { x: (event.clientX - rect.left) * ratio, y: (event.clientY - rect.top) * ratio }
}

/** Capture the original balloon and drawing band until release, irrespective of the hovered block. */
export function useSheetDrag({ image, sheet, disabled, onPosition, onSelect }: Options) {
  const gesture = useRef<Gesture | undefined>(undefined)
  const suppressClick = useRef(false)
  const [preview, setPreview] = useState<(Point & { r: number })>()
  const cancel = useCallback(() => {
    const current = gesture.current
    if (!current) return
    gesture.current = undefined
    suppressClick.current = true
    setPreview(undefined)
    if (typeof current.area.hasPointerCapture === 'function' && current.area.hasPointerCapture(current.pointer)) {
      current.area.releasePointerCapture(current.pointer)
    }
  }, [])
  useEffect(() => {
    if (disabled || !onPosition) {
      cancel()
      return
    }
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || !gesture.current) return
      event.preventDefault()
      cancel()
    }
    window.addEventListener('keydown', escape, true)
    return () => { window.removeEventListener('keydown', escape, true) }
  }, [disabled, onPosition, cancel])
  const start = useCallback((event: PointerEvent<HTMLAreaElement>) => {
    if (gesture.current || event.button !== 0 || !event.isPrimary) return
    suppressClick.current = false
    if (disabled || !onPosition) return
    const area = event.currentTarget
    const target = sheet.targets.find(entry => entry.id === area.dataset['id'])
    const point = coordinates(event, image.current, sheet.width)
    if (!target || !point) return
    event.preventDefault()
    area.setPointerCapture(event.pointerId)
    gesture.current = {
      area, target, pointer: event.pointerId, start: { x: event.clientX, y: event.clientY },
      offset: { x: point.x - target.x, y: point.y - target.y },
    }
  }, [disabled, onPosition, sheet, image])
  const move = useCallback((event: PointerEvent<HTMLAreaElement>) => {
    const current = gesture.current
    if (!current || current.pointer !== event.pointerId || disabled || !onPosition) return
    const { start, offset, target } = current
    const point = coordinates(event, image.current, sheet.width)
    if (!point || Math.hypot(event.clientX - start.x, event.clientY - start.y) < 3) {
      setPreview(undefined)
      return
    }
    const x = Math.max(target.r, Math.min(sheet.width - target.r, point.x - offset.x))
    const y = Math.max(target.top + target.r, Math.min(target.bottom - target.r, point.y - offset.y))
    setPreview({ x, y, r: target.r })
    return { x: x / sheet.width, y: (y - target.top) / (target.bottom - target.top) }
  }, [disabled, onPosition, sheet, image])
  const finish = useCallback((event: PointerEvent<HTMLAreaElement>) => {
    const current = gesture.current
    if (!current || current.pointer !== event.pointerId) return
    const position = move(event)
    gesture.current = undefined
    setPreview(undefined)
    if (!position || !onPosition) return
    suppressClick.current = true
    onSelect(current.target.id)
    void onPosition(current.target.id, position)
  }, [move, onPosition, onSelect])
  const lost = useCallback((event: PointerEvent<HTMLAreaElement>) => {
    if (gesture.current?.pointer === event.pointerId) cancel()
  }, [cancel])
  const pick = useCallback((event: MouseEvent<HTMLAreaElement> | KeyboardEvent<HTMLAreaElement>) => {
    event.preventDefault()
    const id = event.currentTarget.dataset['id']
    if ('button' in event && suppressClick.current) {
      suppressClick.current = false
      return
    }
    if (id && !disabled) onSelect(id)
  }, [disabled, onSelect])
  const keyDown = useCallback((event: KeyboardEvent<HTMLAreaElement>) => {
    if (event.key === 'Enter' || event.key === ' ') pick(event)
  }, [pick])
  return {
    preview,
    handlers: { onPointerDown: start, onPointerMove: move, onPointerUp: finish, onLostPointerCapture: lost,
      onPointerCancel: lost, onClick: pick, onKeyDown: keyDown },
  }
}
