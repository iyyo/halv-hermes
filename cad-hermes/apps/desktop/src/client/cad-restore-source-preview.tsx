/** Read-only original-page image with recognition-region location and zoom. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { drawingFailure } from './cad-drawing-failure.ts'
import { RestoreButton } from './cad-restore-review-controls.tsx'
import type { RestoreReviewCopy } from './cad-restore-review-copy.ts'
import { restoreReviewApi, type RestoreDraft } from './cad-restore-review-types.ts'

type Page = RestoreDraft['recognition']['pages'][number]
type Region = RestoreDraft['recognition']['dimensions'][number]['sourceRegion']
const sourceImageSchema = z.object({
  data: z.string().min(1).regex(/^[A-Za-z0-9+/]+={0,2}$/u),
  mediaType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
  width: z.int().positive(), height: z.int().positive(),
})
type SourceImage = z.infer<typeof sourceImageSchema>
type Props = {
  sessionId: string
  jobId: string
  copy: RestoreReviewCopy
  initialZoom?: 1 | 2.5
} & ({
  page: Page
  focusedRegion?: Region | undefined
  action?: 'precision-image' | 'restore-source-image'
} | {
  page: Page
  focusedRegion: Region
  action: 'audit-image'
  loadImage: () => Promise<unknown>
} | {
  page: Pick<Page, 'id'>
  focusedRegion?: never
  action: 'precision-view-image'
})

function zoomAnchor(panel: HTMLDivElement, page: Props['page'], region: Region | undefined) {
  const { scrollLeft, scrollTop, clientWidth, clientHeight, scrollWidth, scrollHeight } = panel
  if (region && 'width' in page) {
    const [left, top, right, bottom] = region.bounds
    const x = (left + right) / (2 * page.width)
    const y = (top + bottom) / (2 * page.height)
    const offsetX = x * scrollWidth - scrollLeft
    const offsetY = y * scrollHeight - scrollTop
    // Once the user pans past the marker center, keep their current view on both axes.
    if (offsetX >= 0 && offsetX <= clientWidth && offsetY >= 0 && offsetY <= clientHeight) return { x, y }
  }
  return { x: (scrollLeft + clientWidth / 2) / scrollWidth, y: (scrollTop + clientHeight / 2) / scrollHeight }
}

function SourcePage(props: Props) {
  const { sessionId, jobId, page, copy, focusedRegion, initialZoom = 1, action = 'restore-source-image' } = props
  const loadImage = props.action === 'audit-image' ? props.loadImage : undefined
  const [image, setImage] = useState<SourceImage>()
  const [failure, setFailure] = useState<string>()
  const [loading, setLoading] = useState(true)
  const [version, setVersion] = useState(0)
  const [zoom, setZoom] = useState<number>(initialZoom)
  const retry = useCallback(() => { setVersion(value => value + 1) }, [])
  const viewport = useRef<HTMLDivElement>(null)
  const region = focusedRegion?.pageId === page.id ? focusedRegion : undefined
  const anchor = useRef<{ x: number; y: number } | null>(null)
  const focusX = initialZoom > 1 && region && 'width' in page
    ? (region.bounds[0] + region.bounds[2]) / (2 * page.width) : undefined
  const focusY = initialZoom > 1 && region && 'height' in page
    ? (region.bounds[1] + region.bounds[3]) / (2 * page.height) : undefined
  const changeZoom = useCallback((next: number) => {
    const panel = viewport.current
    if ((action === 'precision-image' || action === 'audit-image') && panel && panel.scrollWidth && panel.scrollHeight) {
      anchor.current = zoomAnchor(panel, page, region)
    }
    setZoom(next)
  }, [action, page, region])
  const zoomIn = useCallback(() => { changeZoom(Math.min(4, zoom + .5)) }, [changeZoom, zoom])
  const zoomOut = useCallback(() => { changeZoom(Math.max(1, zoom - .5)) }, [changeZoom, zoom])
  const fitWidth = useCallback(() => { changeZoom(1) }, [changeZoom])
  const marker = useRef<SVGSVGElement>(null)
  const preview = useRef<HTMLElement>(null)
  useEffect(() => {
    let active = true
    setLoading(true)
    setFailure(undefined)
    setImage(undefined)
    async function readImage() {
      if (loadImage) return loadImage()
      const api = restoreReviewApi()
      if (!api) throw new Error('restore_unavailable')
      return api.cadDrawing({ action, sessionId, jobId, pageId: page.id })
    }
    void readImage().then(value => sourceImageSchema.parse(value)).then((value) => {
      if (active) setImage(value)
    }).catch((cause: unknown) => {
      if (active) setFailure(loadImage ? drawingFailure(cause, copy.previewUnavailable) : copy.previewUnavailable)
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [sessionId, jobId, page.id, version, action, loadImage, copy.previewUnavailable])
  const centerPage = action === 'precision-image' && !region
  // A new target on the same PDF page reuses both the rendered image and user zoom.
  useLayoutEffect(() => {
    const panel = viewport.current
    if (!panel) return
    const point = anchor.current
    anchor.current = null
    if (!point && !centerPage && focusX === undefined) return
    panel.scrollLeft = (point?.x ?? focusX ?? .5) * panel.scrollWidth - panel.clientWidth / 2
    panel.scrollTop = (point?.y ?? focusY ?? .5) * panel.scrollHeight - panel.clientHeight / 2
  }, [image, zoom, centerPage, focusX, focusY])
  useEffect(() => {
    if (region && image && typeof Element.prototype.scrollIntoView === 'function') {
      preview.current?.scrollIntoView({ block: 'nearest' })
      const position: ScrollIntoViewOptions & { container: 'nearest' } = { block: 'nearest', inline: 'nearest', container: 'nearest' }
      marker.current?.scrollIntoView(position)
    }
  }, [region, image])
  return <section ref={preview} className="halv-restore-preview" aria-label={copy.preview} aria-busy={loading}>
    {loading && <div className={fields.head} role="status">
      <StateDot state="ongoing" /><span className={fields.label}>{copy.previewLoading}</span>
    </div>}
    {failure && <div className="halv-restore-notice" role="status">
      <p className={fields.invalid}>{failure}</p>
      <RestoreButton onClick={retry}>{copy.retry}</RestoreButton>
    </div>}
    {image && !failure && <>
      <div className="halv-restore-toolbar" role="group" aria-label={[copy.preview, copy.zoom].join(' · ')}>
        <RestoreButton disabled={zoom <= 1} onClick={zoomOut}>{copy.zoomOut}</RestoreButton>
        <RestoreButton disabled={zoom >= 4} onClick={zoomIn}>{copy.zoomIn}</RestoreButton>
        <RestoreButton disabled={zoom === 1} onClick={fitWidth}>{copy.fitWidth}</RestoreButton>
        <output className={fields.hint} aria-label={copy.zoom}>{Math.round(zoom * 100)}%</output>
      </div>
      <div ref={viewport} className="halv-restore-preview-viewport" tabIndex={0} role="region"
        aria-label={region ? copy.highlightedRegion : copy.preview}>
        <div className="halv-restore-preview-page" style={{ width: `${zoom * 100}%` }}>
          <img className="halv-restore-preview-image" src={`data:${image.mediaType};base64,${image.data}`} width={image.width} height={image.height}
            alt={'pageNumber' in page ? `${copy.preview} · ${copy.pagePrefix} ${page.pageNumber} ${copy.pageSuffix}` : copy.preview}
            onError={() => { setFailure(copy.previewUnavailable) }} />
          {region && 'width' in page && <svg ref={marker} className="halv-restore-preview-region" role="img" aria-label={copy.highlightedRegion} style={{
            left: `${region.bounds[0] / page.width * 100}%`, top: `${region.bounds[1] / page.height * 100}%`,
            width: `${(region.bounds[2] - region.bounds[0]) / page.width * 100}%`,
            height: `${(region.bounds[3] - region.bounds[1]) / page.height * 100}%`,
          }}>
            <rect width="100%" height="100%" stroke="var(--dsw-alias-state-business-primary)" strokeWidth={6}
              fill="var(--dsw-alias-state-business-primary)" fillOpacity={0.16} />
          </svg>}
        </div>
      </div>
    </>}
  </section>
}

/** Render only the requested task's source image and reset zoom on source changes. */
export function RestoreSourcePreview(props: Props) {
  return <SourcePage key={`${props.sessionId}:${props.jobId}:${props.page.id}`} {...props} />
}
