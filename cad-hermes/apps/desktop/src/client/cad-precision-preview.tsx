import type { PrecisionOption } from '../cad-precision-contract.ts'
import { restoreReviewCopy } from './cad-restore-review-copy.ts'
import { RestoreSourcePreview } from './cad-restore-source-preview.tsx'

/** Map a PDF text origin into the normalized overlay used in both review panels. */
export function location(option: Pick<PrecisionOption, 'page' | 'originRatio'>) {
  if (!option.page) return
  const pageId = String(option.page)
  if (!option.originRatio) return { pageId, pageNumber: option.page }
  const x = option.originRatio[0] * 1000
  const y = option.originRatio[1] * 1000
  const bounds: [number, number, number, number] = [
    Math.max(0, x - 15), Math.max(0, y - 20), Math.min(1000, x + 65), Math.min(1000, y + 10),
  ]
  return { pageId, pageNumber: option.page, region: { pageId, bounds } }
}

/** Review overlays use a 1000-unit square regardless of the PDF aspect ratio. */
export function regionLocation(pageNumber: number, ratio?: [number, number, number, number]) {
  if (!ratio) return location({ page: pageNumber })
  const pageId = String(pageNumber)
  const [left, top, right, bottom] = ratio
  const bounds: [number, number, number, number] = [left * 1000, top * 1000, right * 1000, bottom * 1000]
  return { pageId, pageNumber, region: { pageId, bounds } }
}

/** Leave room around small glyphs so the highlight stroke does not cover the text. */
export function textLocation(page: number, bbox: [number, number, number, number]) {
  const [x, y, width, height] = bbox
  const padY = Math.max(0, (0.024 - height) / 2)
  const padX = Math.min(0.005, padY)
  return regionLocation(page, [
    Math.max(0, x - padX), Math.max(0, y - padY),
    Math.min(1, x + width + padX), Math.min(1, y + height + padY),
  ])
}

/** Display an anchored original page through the session-owned precision reader. */
export function PrecisionPreview({ sessionId, jobId, focus, zh, description, initialZoom = 1 }: {
  description?: string | undefined
  initialZoom?: 1 | 2.5
  sessionId: string
  jobId: string
  focus: ReturnType<typeof location>
  zh: boolean
}) {
  const previewCopy = restoreReviewCopy(zh)
  if (!focus) return null
  return <RestoreSourcePreview action="precision-image" sessionId={sessionId} jobId={jobId} initialZoom={initialZoom}
    page={{ id: focus.pageId, pageNumber: focus.pageNumber, width: 1000, height: 1000,
      sourceAttachmentId: 'sha256:' + jobId, kind: 'vector-pdf', coordinateSpace: 'pdf-points' }}
    focusedRegion={focus.region} copy={{ ...previewCopy,
      highlightedRegion: description ? previewCopy.highlightedRegion + ' · ' + description : previewCopy.highlightedRegion,
      previewUnavailable: zh
        ? '无法预览原 PDF。若文件已移动或换版，请重新选择图纸并核对。'
        : 'Cannot preview the original PDF. If it moved or changed, select the drawings again.' }} />
}
