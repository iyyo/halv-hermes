import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import type { PrecisionReview } from '../cad-precision-contract.ts'
import { useSheetPicture, type Picture } from './cad-precision-sheet-picture.ts'
import { RestoreButton } from './cad-restore-review-controls.tsx'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { restoreReviewCopy } from './cad-restore-review-copy.ts'
import { useSheetDrag } from './cad-precision-sheet-drag.ts'
import { SheetViewports, type ViewportSave, needsViewport } from './cad-precision-sheet-viewports.tsx'
import './cad-flange-workspace.css'
import './cad-restore-review.css'

type Props = {
  run?: ViewportSave
  sessionId: string
  review: PrecisionReview
  zh: boolean
  disabled: boolean
  selected: string
  onSelect: (id: string) => void
  onEdit?: (() => void) | undefined
  onPosition?: ((id: string, position: { x: number; y: number } | null) => Promise<boolean>) | undefined
  onIssues?: ((revision: number, ids: string[]) => void) | undefined
  onLoading?: (loading: boolean) => void
}
type RevisionProps = Props & { zoom: number; setZoom: (zoom: number) => void }
type Focus = 'pair' | 'balloon' | 'circle'

function marker(sheet: Picture, x: number, y: number, radius: number) {
  return {
    left: String((x - radius) / sheet.width * 100) + '%',
    top: String((y - radius) / sheet.height * 100) + '%',
    width: String(2 * radius / sheet.width * 100) + '%',
    height: String(2 * radius / sheet.height * 100) + '%',
  }
}

function SheetImage({ sheet, selected, onSelect, disabled, zh, onError, review, onEdit, onPosition, zoom, setZoom }: RevisionProps & {
  sheet: Picture
  onError: () => void
}) {
  const copy = restoreReviewCopy(zh)
  const mapId = useId()
  const viewport = useRef<HTMLDivElement>(null)
  const image = useRef<HTMLImageElement>(null)
  const { preview, handlers } = useSheetDrag({ image, sheet, disabled, onPosition, onSelect })
  const [scale, setScale] = useState(1)
  const zoomIn = useCallback(() => { setZoom(Math.min(4, zoom + 0.5)) }, [zoom, setZoom])
  const zoomOut = useCallback(() => { setZoom(Math.max(1, zoom - 0.5)) }, [zoom, setZoom])
  const fit = useCallback(() => { setZoom(1) }, [setZoom])
  const target = sheet.targets.find(item => item.id === selected)
  const name = review.inspectionItems?.find(item => item.id === selected)?.name
  const locked = review.inspectionPositions?.[selected]
  const awaitingViewport = needsViewport(sheet, review, selected)
  const reset = useCallback(() => { void onPosition?.(selected, null) }, [selected, onPosition])
  const locate = useCallback((focus: Focus) => {
    const panel = viewport.current
    const width = image.current?.getBoundingClientRect().width
    if (!panel || !width) return
    const ratio = width / sheet.width
    setScale(ratio)
    if (!target) return
    // 选视口前先展示本段图块路径和提示，手动定位仍可查看源圆和气泡。
    if (focus === 'pair' && awaitingViewport) {
      panel.scrollLeft = 0
      panel.scrollTop = Math.min(target.labelTop ?? 0, target.top) * ratio
      return
    }
    const { x, y, r, cx, cy, radius } = target
    const center = (balloon: number, circle: number, size: number) => {
      if (focus === 'circle') return circle
      const start = Math.min(balloon - r, circle - radius)
      const end = Math.max(balloon + r, circle + radius)
      return focus === 'balloon' || (end - start) * ratio > size ? balloon : (start + end) / 2
    }
    panel.scrollLeft = center(x, cx, panel.clientWidth) * ratio - panel.clientWidth / 2
    panel.scrollTop = center(y, cy, panel.clientHeight) * ratio - panel.clientHeight / 2
  }, [sheet.width, target, awaitingViewport])
  const frame = useCallback(() => { locate('pair') }, [locate])
  const showBalloon = useCallback(() => { locate('balloon') }, [locate])
  const showCircle = useCallback(() => { locate('circle') }, [locate])
  useEffect(() => {
    frame()
    if (!image.current || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(frame)
    observer.observe(image.current)
    return () => { observer.disconnect() }
  }, [frame, zoom])
  const pickIssue = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    const id = event.currentTarget.dataset['id']
    if (!id || disabled) return
    if (id === selected) frame()
    onSelect(id)
  }, [disabled, frame, onSelect, selected])
  const title = zh ? '检验气泡图' : 'Inspection balloon drawing'
  const balloon = zh ? '气泡 ' : 'Balloon '
  const issues = sheet.viewportWarning ? [] : sheet.targets.filter(item => item.issue && !needsViewport(sheet, review, item.id))
  return <>
    <div className="halv-restore-toolbar" role="group" aria-label={title + ' · ' + copy.zoom}>
      <RestoreButton disabled={disabled || zoom <= 1} onClick={zoomOut}>{copy.zoomOut}</RestoreButton>
      <RestoreButton disabled={disabled || zoom >= 4} onClick={zoomIn}>{copy.zoomIn}</RestoreButton>
      <RestoreButton disabled={disabled || zoom === 1} onClick={fit}>{copy.fitWidth}</RestoreButton>
      <output className={fields.hint} aria-label={copy.zoom}>{Math.round(zoom * 100)}%</output>
      <RestoreButton disabled={disabled || !target} onClick={showBalloon}>{zh ? '定位气泡' : 'Locate balloon'}</RestoreButton>
      <RestoreButton disabled={disabled || !target} onClick={showCircle}>{zh ? '定位源圆' : 'Locate circle'}</RestoreButton>
    </div>
    {target && <div className="halv-restore-toolbar">
      <span className={fields.label} role="status">{balloon}{target.number} · {name} · {target.id}</span>
      {locked && <span className={fields.hint}>{zh ? '已锁定' : 'Locked'}</span>}
      {!locked && onPosition && !awaitingViewport && <span className={fields.hint}>
        {zh ? '拖动气泡锁定位置，Esc 取消拖动' : 'Drag a balloon to lock its position. Esc cancels.'}
      </span>}
      {locked && onPosition && <RestoreButton disabled={disabled} onClick={reset}>
        {zh ? '恢复自动排布' : 'Restore auto layout'}
      </RestoreButton>}
      {onEdit && <RestoreButton disabled={disabled} onClick={onEdit}>{zh ? '编辑特性' : 'Edit feature'}</RestoreButton>}
    </div>}
    {issues.length > 0 && <div className="halv-restore-toolbar">
      <span className={fields.invalid}>{zh ? '待调整' : 'Needs adjustment'}</span>
      {issues.map(item => item.issue && <Button size="sm" variant="outline" key={item.id} data-id={item.id}
        disabled={disabled} onClick={pickIssue} aria-pressed={selected === item.id}>
        {balloon}{item.number} · {copy.sheetIssues[item.issue]} · {item.id}
      </Button>)}
    </div>}
    <div ref={viewport} className="halv-restore-preview-viewport" role="region" tabIndex={0} aria-label={title}>
      <div className="halv-restore-preview-page" style={{ width: String(zoom * 100) + '%' }}>
        <img ref={image} className="halv-restore-preview-image" src={sheet.url} alt={title} useMap={'#' + mapId}
          width={sheet.width} height={sheet.height} onLoad={frame} onError={onError} />
        <map name={mapId} id={mapId}>
          {sheet.targets.map(({ id, number, x, y, r }) => {
            const label = balloon + String(number) + ' · ' + id
            return <area key={id} data-id={id} shape="circle"
              coords={[x * scale, y * scale, Math.max(1, r * scale)].map(Math.round).join(',')}
              href={'#' + mapId} role="button" alt={label} aria-label={label}
              aria-pressed={id === selected} aria-disabled={disabled} tabIndex={disabled ? -1 : 0}
              draggable={false} {...handlers} onPointerDown={needsViewport(sheet, review, id) ? undefined : handlers.onPointerDown} />
          })}
        </map>
        {preview ? <div className="halv-flange-marker" aria-hidden="true" style={marker(sheet, preview.x, preview.y, preview.r)} />
          : target && <div className="halv-flange-marker" aria-hidden="true" style={marker(sheet, target.x, target.y, target.r)} />}
        {target && <div className="halv-flange-marker" aria-hidden="true" style={marker(sheet, target.cx, target.cy, target.radius)} />}
      </div>
    </div>
  </>
}

function RevisionPreview(props: RevisionProps) {
  const { sessionId, review, zh, disabled, onIssues, onLoading } = props
  const { jobId, revision } = review
  const copy = restoreReviewCopy(zh)
  const { sheet, failed, retry, fail } = useSheetPicture(sessionId, jobId, revision)
  const panel = useRef<HTMLElement>(null)
  const reload = useCallback(() => {
    panel.current?.focus({ preventScroll: true })
    retry()
  }, [retry])
  const items = review.inspectionItems ?? []
  const mismatch = sheet && (sheet.targets.length !== items.length || items.some((item, index) => {
    const number = review.inspectionNumbers?.[item.id] ?? index + 1
    return !sheet.targets.some(target => target.id === item.id && target.number === number)
  }))
  const reported = useRef<Picture | undefined>(undefined)
  useLayoutEffect(() => {
    if (sheet || failed || !onLoading) return
    onLoading(true)
    return () => { onLoading(false) }
  }, [sheet, failed, onLoading])
  // Update export availability before the new drawing and its conflicts become visible.
  useLayoutEffect(() => {
    if (!sheet || mismatch || failed || !onIssues || reported.current === sheet) return
    reported.current = sheet
    const blocked = sheet.viewportWarning ? sheet.targets : sheet.targets.filter(item => item.issue)
    onIssues(revision, blocked.map(item => item.id))
  }, [sheet, mismatch, failed, onIssues, revision])
  return <section ref={panel} tabIndex={-1} className="halv-restore-preview" aria-label={zh ? '检验气泡预览' : 'Inspection balloon preview'}
    aria-busy={!sheet && !failed}>
    {failed || mismatch ? <div className="halv-restore-notice" role="alert">
      <p className={fields.invalid}>{zh ? '气泡预览失败，请刷新核对后重试。' : 'Preview failed. Refresh and retry.'}</p>
      <RestoreButton disabled={disabled} onClick={reload}>{copy.retry}</RestoreButton>
    </div> : sheet ? <>
      {sheet.viewportWarning ? <div className="halv-restore-notice">
        <p className={fields.invalid} role="alert">{zh
          ? sheet.viewportWarning + ' 请核对原图视口，重试通过后可调整气泡并导出。'
          : 'Check the original drawing’s viewports and retry before moving balloons or exporting.'}</p>
        <RestoreButton disabled={disabled} onClick={reload}>{copy.retry}</RestoreButton>
      </div> : <SheetViewports {...props} sheet={sheet} />}
      <SheetImage {...props} sheet={sheet} onError={fail} onPosition={sheet.viewportWarning ? undefined : props.onPosition} />
    </>
      : <div className={fields.head} role="status">
        <StateDot state="ongoing" /><span className={fields.label}>{zh ? '正在读取气泡图' : 'Loading balloon drawing'}</span>
      </div>}
  </section>
}

/** Keep zoom across saves while discarding the previous revision's image and active gesture. */
export function PrecisionSheetPreview(props: Props) {
  const [zoom, setZoom] = useState(1)
  const key = JSON.stringify([props.sessionId, props.review.jobId, props.review.revision])
  return <RevisionPreview key={key} {...props} zoom={zoom} setZoom={setZoom} />
}
