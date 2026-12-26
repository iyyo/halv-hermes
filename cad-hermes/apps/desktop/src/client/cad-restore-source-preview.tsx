/** Read-only original-page image with recognition-region location and zoom. */
import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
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
type Props = { sessionId: string; jobId: string; page: Page; copy: RestoreReviewCopy; focusedRegion?: Region | undefined }

function SourcePage({ sessionId, jobId, page, copy, focusedRegion }: Props) {
  const [image, setImage] = useState<SourceImage>()
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(true)
  const [version, setVersion] = useState(0)
  const [zoom, setZoom] = useState(1)
  const marker = useRef<HTMLDivElement>(null)
  const preview = useRef<HTMLElement>(null)
  useEffect(() => {
    let active = true
    setLoading(true)
    setFailed(false)
    setImage(undefined)
    const api = restoreReviewApi()
    const request = api ? api.cadDrawing({ action: 'restore-source-image', sessionId, jobId, pageId: page.id }) :
      Promise.reject(new Error('restore_unavailable'))
    void request.then(value => sourceImageSchema.parse(value)).then(value => {
      if (active) setImage(value)
    }).catch(() => { if (active) { setImage(undefined); setFailed(true) } })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [sessionId, jobId, page.id, version])
  const region = focusedRegion?.pageId === page.id ? focusedRegion : undefined
  useEffect(() => {
    if (region && image) {
      preview.current?.scrollIntoView?.({ block: 'nearest' })
      const position: ScrollIntoViewOptions & { container: 'nearest' } = { block: 'nearest', inline: 'nearest', container: 'nearest' }
      marker.current?.scrollIntoView?.(position)
    }
  }, [region, image])
  return <section ref={preview} className="halv-restore-preview" aria-label={copy.preview} aria-busy={loading}>
    {loading && <p role="status">{copy.previewLoading}</p>}
    {failed && <div className="halv-restore-notice" role="status"><p>{copy.previewUnavailable}</p>
      <RestoreButton onClick={() => setVersion(value => value + 1)}>{copy.retry}</RestoreButton>
    </div>}
    {image && !failed && <>
      <div className="halv-restore-toolbar">
        <RestoreButton disabled={zoom <= 1} onClick={() => setZoom(value => Math.max(1, value - .5))}>{copy.zoomOut}</RestoreButton>
        <RestoreButton disabled={zoom >= 4} onClick={() => setZoom(value => Math.min(4, value + .5))}>{copy.zoomIn}</RestoreButton>
        <RestoreButton disabled={zoom === 1} onClick={() => setZoom(1)}>{copy.fitWidth}</RestoreButton>
        <output aria-label={copy.zoom}>{Math.round(zoom * 100)}%</output>
      </div>
      <div className="halv-restore-preview-viewport">
        <div className="halv-restore-preview-page" style={{ width: `${zoom * 100}%` }}>
          <img className="halv-restore-preview-image" src={`data:${image.mediaType};base64,${image.data}`} width={image.width} height={image.height}
            alt={`${copy.preview} · ${copy.pagePrefix} ${page.pageNumber} ${copy.pageSuffix}`} onError={() => setFailed(true)} />
          {region && <div ref={marker} className="halv-restore-preview-region" role="img" aria-label={copy.highlightedRegion} style={{
            left: `${region.bounds[0] / page.width * 100}%`, top: `${region.bounds[1] / page.height * 100}%`,
            width: `${(region.bounds[2] - region.bounds[0]) / page.width * 100}%`,
            height: `${(region.bounds[3] - region.bounds[1]) / page.height * 100}%`,
          }} />}
        </div>
      </div>
    </>}
  </section>
}

/** Render only the requested task's source image and reset zoom on source changes. */
export function RestoreSourcePreview(props: Props) {
  return <SourcePage key={`${props.sessionId}:${props.jobId}:${props.page.id}`} {...props} />
}
