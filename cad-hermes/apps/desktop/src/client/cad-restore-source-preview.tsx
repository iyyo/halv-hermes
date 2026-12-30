/** Read-only original-page image with recognition-region location and zoom. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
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
} & ({
  page: Page
  focusedRegion?: Region | undefined
  action?: 'precision-image' | 'restore-source-image'
} | {
  page: Pick<Page, 'id'>
  focusedRegion?: never
  action: 'precision-view-image'
})

function SourcePage({ sessionId, jobId, page, copy, focusedRegion, action = 'restore-source-image' }: Props) {
  const [image, setImage] = useState<SourceImage>()
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(true)
  const [version, setVersion] = useState(0)
  const [zoom, setZoom] = useState(1)
  const retry = useCallback(() => { setVersion(value => value + 1) }, [])
  const viewport = useRef<HTMLDivElement>(null)
  const anchor = useRef<{ x: number; y: number } | null>(null)
  const changeZoom = useCallback((next: number) => {
    const panel = viewport.current
    if (action === 'precision-image' && panel && panel.scrollWidth && panel.scrollHeight) {
      anchor.current = {
        x: (panel.scrollLeft + panel.clientWidth / 2) / panel.scrollWidth,
        y: (panel.scrollTop + panel.clientHeight / 2) / panel.scrollHeight,
      }
    }
    setZoom(next)
  }, [action])
  const zoomIn = useCallback(() => { changeZoom(Math.min(4, zoom + .5)) }, [changeZoom, zoom])
  const zoomOut = useCallback(() => { changeZoom(Math.max(1, zoom - .5)) }, [changeZoom, zoom])
  const fitWidth = useCallback(() => { changeZoom(1) }, [changeZoom])
  const marker = useRef<SVGSVGElement>(null)
  const preview = useRef<HTMLElement>(null)
  useEffect(() => {
    let active = true
    setLoading(true)
    setFailed(false)
    setImage(undefined)
    const api = restoreReviewApi()
    const request = api ? api.cadDrawing({ action, sessionId, jobId, pageId: page.id }) :
      Promise.reject(new Error('restore_unavailable'))
    void request.then(value => sourceImageSchema.parse(value)).then((value) => {
      if (active) setImage(value)
    }).catch(() => { if (active) { setImage(undefined); setFailed(true) } })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [sessionId, jobId, page.id, version, action])
  const region = focusedRegion?.pageId === page.id ? focusedRegion : undefined
  const centerPage = action === 'precision-image' && !region
  useLayoutEffect(() => {
    const panel = viewport.current
    const point = anchor.current
    anchor.current = null
    if (!panel || (!point && !centerPage)) return
    panel.scrollLeft = (point?.x ?? .5) * panel.scrollWidth - panel.clientWidth / 2
    panel.scrollTop = (point?.y ?? .5) * panel.scrollHeight - panel.clientHeight / 2
  }, [image, zoom, centerPage])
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
    {failed && <div className="halv-restore-notice" role="status">
      <p className={fields.invalid}>{copy.previewUnavailable}</p>
      <RestoreButton onClick={retry}>{copy.retry}</RestoreButton>
    </div>}
    {image && !failed && <>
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
            onError={() => { setFailed(true) }} />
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
