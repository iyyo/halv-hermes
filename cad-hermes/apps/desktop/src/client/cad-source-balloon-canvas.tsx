/** Interactive source-sheet preview with a shared drawing viewport. */
import { useCallback, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode, type RefObject, type SVGProps } from 'react'
import { Button as AnimatedButton } from '@animate-ui/react/primitives/buttons/button'
import { Toolbar } from '@base-ui/react/toolbar'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { ZoomControls } from '@deepseek-ai/dsh-client-ui-primitives/src/client/ZoomControls.tsx'
import pill from '@deepseek-ai/dsh-client-ui-primitives/src/client/Pill.module.css'
import type { SourcePage, SourcePoint, sourceLayout } from '../cad-source-balloon-contract.ts'
import { maximumBalloonZoom, useBalloonZoom, type BalloonZoom } from './cad-balloon-zoom.ts'
import { frameSelection, keepVisible, zoomLabels } from './cad-drawing-zoom.ts'
import { useSourceBalloonDrag } from './cad-source-balloon-canvas-drag.ts'

type Props = {
  image: SourcePage['image']
  layout: ReturnType<typeof sourceLayout>
  selected: number
  initialZoom?: BalloonZoom
  placing: boolean
  disabled: boolean
  move: (index: number, point: SourcePoint) => void
  select: (index: number) => void
  place: (point: SourcePoint) => void
}

/** Keep the dimension and its number together. At extreme zoom, prefer the original reading. */
function frameReading(paper: HTMLDivElement, mark: Element) {
  const leader = paper.querySelector('[data-selected-leader]')
  const bounds = leader?.getBoundingClientRect()
  if (!leader || !bounds || (!bounds.width && !bounds.height)) {
    frameSelection(paper, mark, false)
    return
  }
  const margin = mark.getBoundingClientRect().width * 2
  const fits = bounds.width + margin < paper.clientWidth && bounds.height + margin < paper.clientHeight
  frameSelection(paper, fits ? leader : leader.querySelector('circle') ?? mark, false)
}

type PaperProps = Pick<Props, 'image' | 'layout'> & {
  label: string
  zoom: number
  scroller: RefObject<HTMLDivElement | null>
  focusKey: string | undefined
  gesture?: RefObject<unknown>
  handlers?: SVGProps<SVGSVGElement>
  children: ReactNode
}

/** Use the same page coordinates and focus behavior in the editor and in both comparison panes. */
export function SourceSheetPaper({ image, layout, zoom, label, focusKey, gesture, handlers, scroller, children }: PaperProps) {
  const { width, height } = layout
  useLayoutEffect(() => {
    const paper = scroller.current
    if (!paper) return
    if (zoom <= 1) {
      paper.scrollLeft = 0
      paper.scrollTop = 0
      return
    }
    const locate = () => {
      const group = paper.querySelector('[data-hole-ring]')
      const box = group?.getBoundingClientRect()
      const fits = box && box.width <= paper.clientWidth && box.height <= paper.clientHeight
      const mark = fits ? group : paper.querySelector('[data-reading-focus], [aria-pressed="true"]') ?? group
      if (mark && !gesture?.current) frameReading(paper, mark)
    }
    locate()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(locate)
    observer.observe(paper)
    return () => { observer.disconnect() }
  }, [zoom, focusKey, gesture, scroller])
  const size = String(zoom * 100) + '%'
  return <div className="halv-flange-paper" ref={scroller}>
    <svg role="group" aria-label={label} width={size} height={size} viewBox={`0 0 ${width} ${height}`} {...handlers}>
      <image href={'data:image/png;base64,' + image.data} width={image.width} height={image.height} transform={layout.transform} />
      {children}
    </svg>
  </div>
}

type ViewportProps = Omit<PaperProps, 'zoom' | 'scroller'> & Pick<Props, 'placing' | 'disabled' | 'initialZoom'> & {
  selectionRadius?: number
  fullWidth?: boolean
}

/** The numbered dimensions and their inspection positions share one page transform and zoom control. */
export function SourceSheetViewport({ placing, disabled, initialZoom = 1, selectionRadius, fullWidth, handlers, ...paper }: ViewportProps) {
  const { layout, focusKey } = paper
  const [request, setZoom] = useState<BalloonZoom>(initialZoom)
  const scroller = useRef<HTMLDivElement>(null)
  const zoom = useBalloonZoom(request, scroller, layout, selectionRadius ?? layout.radius, false)
  const fit = useCallback(() => { setZoom(1) }, [])
  const locate = useCallback(() => { setZoom(zoom > 1 ? 1 : 'selection') }, [zoom])
  const cursor = placing && !disabled ? 'crosshair' : undefined
  return <div className={fullWidth ? 'halv-flange-stage halv-flange-footer' : 'halv-flange-stage'}>
    <div className="halv-flange-views" data-section="true">
      <div className="halv-flange-view">
        <SourceSheetPaper {...paper} scroller={scroller} zoom={zoom} handlers={{ cursor, ...handlers }} />
      </div>
    </div>
    <ZoomControls visible zoom={zoom} maximum={maximumBalloonZoom} labels={zoomLabels} onZoom={setZoom} onActiveChange={keepVisible}
      fit={{ label: '适合窗口', selected: zoom === 1, onSelect: fit }}>
      {(focusKey || zoom > 1) && <AnimatedButton asChild>
        <Button size="sm" disabled={disabled} onClick={locate}>
          {zoom > 1 ? '查看全图' : '放大选中'}
        </Button>
      </AnimatedButton>}
    </ZoomControls>
  </div>
}

export function SourceBalloonCanvas(props: Props) {
  const { layout, selected, select, disabled } = props
  const { radius, rows } = layout
  const { preview, gesture, handlers } = useSourceBalloonDrag(props)
  const choose = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    select(Number(event.currentTarget.dataset.index))
  }, [select])
  const displayed = preview ? rows.map((row, index) =>
    index === preview.index ? { ...row, center: preview.center, tip: layout.tipFor(index, preview.center) } : row) : rows
  const ink = 'var(--dsw-alias-state-business-primary)'
  const paper = 'var(--dsw-alias-bg-layer-1)'
  const active = rows[selected]
  return <SourceSheetViewport {...props} gesture={gesture} handlers={handlers} label="原图气泡预览"
    focusKey={active && `${selected}-${active.number}`}>
    {displayed.map(({ tip, center, dotRadius, number }, index) => <g key={number} stroke={ink} fill={ink} pointerEvents="none"
      data-selected-leader={selected === index || undefined}>
      <line x1={tip.x} y1={tip.y} x2={center.x} y2={center.y}
        strokeWidth={selected === index ? 2 : 1.2} vectorEffect="non-scaling-stroke" />
      <circle cx={tip.x} cy={tip.y} r={dotRadius} />
    </g>)}
    {active?.row.inspection?.locations?.map((point, index) => {
      const { x, y } = layout.pixel(point)
      const label = active.number + '.' + String(index + 1).padStart(2, '0')
      return <g key={label} transform={`translate(${x} ${y}) scale(${radius / 16})`} fill={ink} pointerEvents="none"
        data-measurement={label}>
        <circle r="4" stroke={paper} strokeWidth="1" />
        <text y={y > 2 * radius ? -8 : 20} textAnchor="middle" stroke={paper} strokeWidth="3"
          paintOrder="stroke" fontSize="14" fontWeight="600">{label}</text>
      </g>
    })}
    <Toolbar.Root render={<g />} disabled={disabled} aria-label="原图气泡编号">
      {displayed.map(({ center, number, row }, index) => <Toolbar.Button key={number} nativeButton={false}
        aria-label={`气泡 ${number} ${row.text}`} aria-pressed={index === selected} className={pill.interactive}
        render={<g transform={`translate(${center.x} ${center.y}) scale(${radius / 14})`} />}
        data-index={index} data-locked={Boolean(row.center)} onClick={choose}>
        <circle r="14" stroke={ink} strokeWidth={row.center ? 2 : 1.6} fill={index === selected ? ink : paper} />
        <text textAnchor="middle" dominantBaseline="central" pointerEvents="none"
          fontSize={number.length === 4 ? 9 : number.length === 3 ? 11 : 14}
          fill={index === selected ? paper : ink}>{number}</text>
      </Toolbar.Button>)}
    </Toolbar.Root>
  </SourceSheetViewport>
}
