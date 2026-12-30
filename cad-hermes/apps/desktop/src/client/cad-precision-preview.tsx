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

/** Display an anchored original page through the session-owned precision reader. */
export function PrecisionPreview({ sessionId, jobId, focus, zh, description }: {
  description?: string | undefined
  sessionId: string
  jobId: string
  focus: ReturnType<typeof location>
  zh: boolean
}) {
  const previewCopy = restoreReviewCopy(zh)
  if (!focus) return null
  return <RestoreSourcePreview action="precision-image" sessionId={sessionId} jobId={jobId}
    page={{ id: focus.pageId, pageNumber: focus.pageNumber, width: 1000, height: 1000,
      sourceAttachmentId: 'sha256:' + jobId, kind: 'vector-pdf', coordinateSpace: 'pdf-points' }}
    focusedRegion={focus.region} copy={{ ...previewCopy,
      highlightedRegion: description ? previewCopy.highlightedRegion + ' · ' + description : previewCopy.highlightedRegion,
      previewUnavailable: zh
        ? '无法预览原 PDF。若文件已移动或换版，请重新选择图纸并核对。'
        : 'Cannot preview the original PDF. If it moved or changed, select the drawings again.' }} />
}
