import { useCallback, useMemo, useRef, useState, type RefObject } from 'react'
import { Dialog } from '@animate-ui/react/primitives/base-ui/dialog'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { ZoomControls } from '@deepseek-ai/dsh-client-ui-primitives/src/client/ZoomControls.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import modal from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.module.css'
import { insideReading, sourceLayout, type SourceMark, type SourcePage } from '../cad-source-balloon-contract.ts'
import { maximumBalloonZoom, useBalloonZoom, type BalloonZoom } from './cad-balloon-zoom.ts'
import { keepVisible, zoomLabels } from './cad-drawing-zoom.ts'
import { SourceSheetPaper } from './cad-source-balloon-canvas.tsx'

type ComparisonProps = {
  sheet: SourcePage
  current: SourceMark
  primary: string
  other: SourceMark
  number: string
  linked: boolean
  action: string
  apply: () => void
}

type PaneProps = {
  sheet: SourcePage
  layout: ReturnType<typeof sourceLayout>
  zoom: number
  mark: SourceMark
  label: string
  scroller: RefObject<HTMLDivElement | null>
}

/** Use the printed glyph box, even when the bubble has been dragged or its reading corrected. */
function ReadingPane({ sheet, layout, zoom, mark, label, scroller }: PaneProps) {
  const bounds = sheet.readings?.find(item => (item.x === mark.x && item.y === mark.y) ||
    (mark.original === null && insideReading(mark, item.bounds)))?.bounds
  const a = layout.pixel(bounds ? { x: bounds.left, y: bounds.top } : mark)
  const b = layout.pixel(bounds ? { x: bounds.right, y: bounds.bottom } : mark)
  const pad = layout.radius * (bounds ? .18 : .74)
  return <section className="halv-flange-view" aria-label={label}>
    <div className={`halv-flange-caption ${modal.header}`}>
      <span className={fields.label}>{label} · {mark.text}</span>
      {mark.original === null && <span className={fields.hint}>手动补标</span>}
      {mark.original && mark.original !== mark.text && <span className={fields.hint}>原文 {mark.original}</span>}
    </div>
    <SourceSheetPaper image={sheet.image} layout={layout} scroller={scroller} label={label + ' 原图位置'}
      focusKey={label} zoom={zoom}>
      <rect data-reading-focus="" x={Math.min(a.x, b.x) - pad} y={Math.min(a.y, b.y) - pad}
        width={Math.abs(a.x - b.x) + 2 * pad} height={Math.abs(a.y - b.y) + 2 * pad}
        fill="none" stroke="var(--dsw-alias-state-business-primary)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </SourceSheetPaper>
  </section>
}

/** Both panes follow one zoom setting while keeping their own original positions in view. */
export function ReadingComparison({ sheet, current, primary, other, number, linked, action, apply }: ComparisonProps) {
  const layout = useMemo(() => sourceLayout({ ...sheet, marks: [] }), [sheet])
  const left = useRef<HTMLDivElement>(null)
  const right = useRef<HTMLDivElement>(null)
  const [request, setZoom] = useState<BalloonZoom>('selection')
  // A drawing digit is about two fifths of a balloon radius on the source sheets.
  const detail = useBalloonZoom(request, left, layout, layout.radius * .4, false)
  const zoom = request === 'selection' ? Math.max(6, detail) : detail
  const fit = useCallback(() => { setZoom(1) }, [])
  const toggle = useCallback(() => { setZoom(zoom > 1 ? 1 : 'selection') }, [zoom])
  const title = linked ? '关联标注' : '待核对标注'
  return <Dialog.Popup className={`${modal.dialog} halv-flange-workspace`}>
    <header className={modal.header}>
      <Dialog.Close render={<Button size="sm" />}>返回气泡</Dialog.Close>
      <Dialog.Title className={modal.title}>对照原图</Dialog.Title>
      <Dialog.Description className={fields.hint}>第 {sheet.page} 页 · {primary} 与 {number}</Dialog.Description>
      {other.inspection ? <span className={fields.hint}>{number} 已关联测点</span> :
        <Dialog.Close render={<Button size="sm" variant="primary" />} onClick={apply}>{action}</Dialog.Close>}
    </header>
    <div className="halv-flange-stage halv-flange-footer">
      <div className="halv-flange-views" data-compare="true">
        <ReadingPane sheet={sheet} layout={layout} scroller={left} zoom={zoom} mark={current} label={'气泡 ' + primary} />
        <ReadingPane sheet={sheet} layout={layout} scroller={right} zoom={zoom} mark={other} label={title + ' ' + number} />
      </div>
      <ZoomControls visible zoom={zoom} maximum={maximumBalloonZoom} labels={zoomLabels} onZoom={setZoom}
        onActiveChange={keepVisible} fit={{ label: '适合窗口', selected: zoom === 1, onSelect: fit }}>
        <Button size="sm" onClick={toggle}>{zoom > 1 ? '查看全图' : '放大标注'}</Button>
      </ZoomControls>
    </div>
  </Dialog.Popup>
}
