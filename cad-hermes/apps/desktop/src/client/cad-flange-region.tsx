/** A draggable square coordinate surface shared by the preview and saved feedback. */
import { useRef, useState, type PointerEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import type { FeedbackRegion } from '../cad-feedback-contract.ts'
import { flangeRegionCopy } from './cad-flange-region-copy.ts'
import type { FlangeRegionState } from './cad-flange-region-state.ts'

type Point = { x: number; y: number }
type Pointer = PointerEvent<HTMLDivElement>

function point(event: Pointer): Point | undefined {
  const bounds = event.currentTarget.getBoundingClientRect()
  if (!bounds.width || !bounds.height) return
  return {
    x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
    y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)),
  }
}

function box(start: Point, end?: Point): FeedbackRegion | undefined {
  if (!end || end.x === start.x || end.y === start.y) return
  return {
    viewId: 'end-view', page: 1,
    x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y),
  }
}

function Marker({ region }: { region: FeedbackRegion }) {
  return <div className="halv-flange-marker" role="img" aria-label={flangeRegionCopy().mark} style={{
    left: `${region.x * 100}%`, top: `${region.y * 100}%`,
    width: `${region.width * 100}%`, height: `${region.height * 100}%`,
  }} />
}

type LayerProps = Pick<FlangeRegionState, 'marker' | 'draw' | 'selection'>

function Picker({ marker, draw }: LayerProps) {
  const drag = useRef<{ id: number; start: Point } | undefined>(undefined)
  const [preview, setPreview] = useState<FeedbackRegion>()
  function begin(event: Pointer) {
    if (event.button !== 0 || drag.current) return
    const start = point(event)
    if (!start) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { id: event.pointerId, start }
  }
  function move(event: Pointer) {
    if (drag.current?.id === event.pointerId) setPreview(box(drag.current.start, point(event)))
  }
  function clear(event: Pointer) {
    if (drag.current?.id !== event.pointerId) return
    drag.current = undefined
    setPreview(undefined)
  }
  function end(event: Pointer) {
    if (drag.current?.id !== event.pointerId) return
    const region = box(drag.current.start, point(event))
    clear(event)
    if (region) draw(region)
  }
  const visible = preview ?? marker
  return <div className="halv-flange-region" data-selecting="" aria-label={flangeRegionCopy().hint} role="group"
    onPointerDown={begin} onPointerMove={move} onPointerUp={end}
    onPointerCancel={clear} onLostPointerCapture={clear}>
    {visible && <Marker region={visible} />}
  </div>
}

/**
 * @param props Current marker and drawing controls for this revision and hole.
 * @returns A pointer surface in selection mode or a passive marker while browsing.
 */
export function FlangeRegion(props: LayerProps) {
  if (props.selection) return <Picker {...props} />
  if (!props.marker) return null
  return <div className="halv-flange-region"><Marker region={props.marker} /></div>
}

/**
 * @param props Selection actions and locked drawing identity.
 * @returns Controls for completed rectangles, independent of the current zoom.
 */
export function FlangeRegionBar({ selection, undo, confirm, cancel }: Pick<FlangeRegionState,
  'selection' | 'undo' | 'confirm' | 'cancel'>) {
  if (!selection) return null
  const copy = flangeRegionCopy()
  const { version, hole, label } = selection.target
  const empty = selection.boxes.length === 0
  return <>
    <span className={fields.hint} role="status">{copy.source(version, hole, label)}{empty && ' · ' + copy.hint}</span>
    <div className={fields.head}>
      <Button size="sm" variant="outline" disabled={empty} onClick={undo}>{copy.undo}</Button>
      <Button size="sm" variant="outline" autoFocus onClick={cancel}>{copy.cancel}</Button>
      <Button size="sm" variant="primary" disabled={empty} onClick={confirm}>{copy.confirm}</Button>
    </div>
  </>
}
