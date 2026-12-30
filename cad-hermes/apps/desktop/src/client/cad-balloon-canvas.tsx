/** Model-space drawing with selectable balloons. The editor shares the drawing viewer's zoom controls. */
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type MouseEvent, type PointerEvent } from 'react'
import { Toolbar } from '@base-ui/react/toolbar'
import { ZoomControls } from '@deepseek-ai/dsh-client-ui-primitives/src/client/ZoomControls.tsx'
import pill from '@deepseek-ai/dsh-client-ui-primitives/src/client/Pill.module.css'
import type { BalloonMark, BalloonPoint, BalloonScene } from '../cad-balloon-contract.ts'
import { annotationTransform, balloonLayer, balloonRender } from '../cad-balloon-render.ts'
import type { BalloonDraft } from './cad-balloon-draft.ts'
import { maximumBalloonZoom, useBalloonZoom, type BalloonZoom } from './cad-balloon-zoom.ts'
import { frameSelection, keepVisible, zoomLabels } from './cad-drawing-zoom.ts'

const accent = 'var(--dsw-alias-state-business-primary)'
const secondary = 'var(--dsw-alias-label-secondary)'
const background = 'var(--dsw-alias-bg-layer-1)'
const problem = 'var(--dsw-alias-state-error-primary)'

const Drawing = memo(function Drawing({ scene, target }: { scene: BalloonScene; target: BalloonPoint | null | undefined }) {
  const paths = useMemo(() => scene.paths.map(({ d, layer }, index) => {
    const { hatch, thin, strokeWidth, dash } = balloonLayer(layer)
    return <path key={index} d={d} fill={hatch ? secondary : 'none'} fillOpacity={0.12}
      stroke={hatch ? 'none' : thin ? secondary : 'currentColor'}
      strokeWidth={strokeWidth} vectorEffect="non-scaling-stroke" strokeDasharray={dash} />
  }), [scene.paths])
  return <g pointerEvents="none" aria-hidden="true">
    <g transform="scale(1 -1)">{paths}</g>
    {scene.texts.map((label, index) =>
      <text key={index} transform={annotationTransform(label)}
        fontSize={label.height} textAnchor="middle" dominantBaseline="central"
        fill={label.at[0] === target?.[0] && label.at[1] === target[1] ? accent : 'currentColor'}>{label.text}</text>)}
  </g>
})

type SymbolProps = {
  row: BalloonMark
  center: BalloonPoint
  symbolId: string | undefined
  geometry: ReturnType<typeof balloonRender>['geometry']
  radius: number
  onClick: (event: MouseEvent<HTMLButtonElement>) => void
}

const BalloonSymbol = memo(function BalloonSymbol({ row, center, symbolId, geometry, radius, onClick }: SymbolProps) {
  const [x, y] = center
  const { tip, dotRadius, label, fontSize } = geometry(row, center)
  const active = symbolId !== undefined
  const color = row.issue ? problem : active ? accent : 'currentColor'
  // 在 28 单位的按钮内绘制气泡，组件库的键盘焦点框按气泡大小缩放，避免随图纸单位放大。
  const buttonScale = radius / 14
  return <g data-number={label}>
    {tip && <g pointerEvents="none" stroke={color} strokeWidth={active ? 2 : 1.1}>
      <line x1={x} y1={-y} x2={tip[0]} y2={-tip[1]} vectorEffect="non-scaling-stroke" />
      {dotRadius > 0 && <circle cx={tip[0]} cy={-tip[1]} r={dotRadius} fill={color} stroke="none" />}
    </g>}
    <Toolbar.Button nativeButton={false} aria-label={'气泡 ' + label} aria-pressed={active}
      className={pill.interactive} data-key={row.key} data-locked={row.locked} onClick={onClick}
      render={<g transform={`translate(${x} ${-y}) scale(${buttonScale})`} />}>
      <g transform={`scale(${1 / buttonScale})`}>
        <g id={symbolId}>
          <circle r={radius} stroke={color} fill={active ? color : background}
            strokeWidth={active || row.locked ? 2 : 1.2} vectorEffect="non-scaling-stroke" />
          <text fontSize={fontSize} textAnchor="middle"
            dominantBaseline="central" pointerEvents="none" fill={active ? background : color}>{label}</text>
        </g>
      </g>
    </Toolbar.Button>
  </g>
})

type Drag = {
  id: number
  key: string
  x: number
  y: number
  start: BalloonPoint
  scale: number
  center?: BalloonPoint
}

function clampCenter(value: number, min: number, max: number, radius: number) {
  // 复核要求圆边严格在图框内，按模型坐标量级预留浮点舍入余量。
  const inset = radius + 8 * Number.EPSILON * Math.max(Math.abs(min), Math.abs(max))
  return Math.max(min + inset, Math.min(max - inset, value))
}

type Props = {
  draft: BalloonDraft
  selection: { key: string }
  editable: boolean
  zoom: BalloonZoom
  onZoom: (value: number) => void
  onSelect: (key: string) => void
  onPlace: (key: string, center: BalloonPoint, locked: boolean) => void
}

/** @param props Current CAD frame, marks and editing actions. */
export function BalloonCanvas({ draft, selection, editable, onSelect, onPlace, zoom: request, onZoom }: Props) {
  const { scene } = draft.source
  const { frame, byKey, geometry, radius } = useMemo(() => balloonRender(scene, draft.candidates), [scene, draft.candidates])
  const { box } = scene
  const [drag, setDrag] = useState<Drag>()
  const symbolId = useId()
  const selected = selection.key
  const foreground = drag?.center ?? draft.marks.find(row => row.key === selected && row.issue)?.center
  const scroller = useRef<HTMLDivElement>(null)
  const zoom = useBalloonZoom(request, scroller, frame, radius, radius < scene.radius)
  const pointer = useRef<number | null>(null)
  const fit = useCallback(() => { onZoom(1) }, [onZoom])
  const select = useCallback((e: MouseEvent<HTMLButtonElement>) => {
    const key = e.currentTarget.dataset['key']
    if (key) onSelect(key)
  }, [onSelect])
  const start = useCallback((event: PointerEvent<SVGSVGElement>) => {
    if (!editable || !event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) return
    const target = event.target.localName === 'use'
      ? event.currentTarget.querySelector<SVGElement>('[aria-pressed="true"]')
      : event.target.closest<SVGElement>('[data-key]')
    const key = target?.getAttribute('data-key')
    const mark = draft.marks.find(row => row.key === key)
    const matrix = event.currentTarget.getScreenCTM()
    const scale = matrix?.a
    if (!key && matrix) {
      const missing = draft.marks.find(row => row.key === selected && !row.center)
      const anchor = draft.candidates.find(row => row.key === selected)?.anchor
      if (!missing || !anchor) return
      const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse())
      if (point.x > box.left + radius && point.x < box.right - radius &&
          -point.y > box.bottom + radius && -point.y < box.top - radius) {
        onPlace(selected, [point.x, -point.y], true)
      }
      return
    }
    if (!target || !key || !mark?.center || !scale) return
    // 拖动时禁止浏览器框选整段图纸文字，保留气泡的键盘焦点。
    event.preventDefault()
    target.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture(event.pointerId)
    pointer.current = event.pointerId
    onSelect(key)
    setDrag({ key, scale, id: event.pointerId, x: event.clientX, y: event.clientY, start: mark.center })
  }, [draft, selected, editable, onSelect, onPlace, box, radius])
  const move = useCallback((event: PointerEvent<SVGSVGElement>) => {
    if (drag?.id !== event.pointerId || !editable) return
    const dx = event.clientX - drag.x
    const dy = event.clientY - drag.y
    if (!drag.center && Math.hypot(dx, dy) < 3) return
    const x = clampCenter(drag.start[0] + dx / drag.scale, box.left, box.right, radius)
    const y = clampCenter(drag.start[1] - dy / drag.scale, box.bottom, box.top, radius)
    setDrag({ ...drag, center: [x, y] })
  }, [drag, editable, box, radius])
  const finish = useCallback((event: PointerEvent<SVGSVGElement>) => {
    if (drag?.id !== event.pointerId) return
    pointer.current = null
    if (drag.center && editable) onPlace(drag.key, drag.center, true)
    setDrag(undefined)
  }, [drag, editable, onPlace])
  const cancel = useCallback(() => {
    pointer.current = null
    setDrag(undefined)
  }, [])
  useEffect(() => {
    if (zoom <= 1) return
    const viewport = scroller.current
    if (!viewport) return
    const frameActive = () => {
      const mark = viewport.querySelector('[aria-pressed="true"]')
      if (mark && pointer.current === null) frameSelection(viewport, mark, zoom <= 2 && draft.source.sheet.part === 'flange')
    }
    // 展开清单或工具栏换行会改变图纸的可见范围。
    frameActive()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(frameActive)
    observer.observe(viewport)
    return () => { observer.disconnect() }
  }, [selection, zoom, draft.source])
  const size = String(zoom * 100) + '%'
  return <div className="halv-flange-stage">
    <div className="halv-flange-views" data-section="true">
      <div ref={scroller} className="halv-flange-paper">
        <svg role="group" aria-label="检验气泡图" viewBox={[frame.left, frame.top, frame.width, frame.height].join(' ')}
          width={size} height={size} onPointerDown={start} onPointerMove={move} onPointerUp={finish}
          onPointerCancel={cancel} onLostPointerCapture={cancel}>
          <Drawing scene={scene} target={byKey.get(selected)?.anchor} />
          <Toolbar.Root render={<g />} aria-label="气泡编号">
            {draft.marks.map((row) => {
              const center = drag?.key === row.key && drag.center ? drag.center : row.center
              if (!center) return null
              return <BalloonSymbol key={row.key} row={row} center={center} geometry={geometry} radius={radius}
                symbolId={selected === row.key ? symbolId : undefined} onClick={select} />
            })}
          </Toolbar.Root>
          {/* 重叠时置顶选中编号，工具栏保持原有键盘顺序。 */}
          {foreground && <use href={'#' + symbolId} x={foreground[0]} y={-foreground[1]}
            aria-hidden="true" className={pill.interactive} />}
        </svg>
      </div>
    </div>
    <ZoomControls visible zoom={zoom} maximum={maximumBalloonZoom} labels={zoomLabels} onZoom={onZoom} onActiveChange={keepVisible}
      fit={{ label: '适合窗口', selected: zoom === 1, onSelect: fit }} />
  </div>
}
