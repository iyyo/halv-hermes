import { useCallback, useEffect, useState } from 'react'
import { sheetPreview } from '../cad-precision-preview-contract.ts'
import { restoreReviewApi } from './cad-restore-review-types.ts'

export type Picture = Omit<ReturnType<typeof sheetPreview.parse>, 'svg'> & { url: string }

/** Keep the isolated SVG URL and its viewport evidence tied to one preview request. */
export function useSheetPicture(sessionId: string, jobId: string, revision: number) {
  const [attempt, setAttempt] = useState(0)
  const [sheet, setSheet] = useState<Picture>()
  const [failed, setFailed] = useState(false)
  const retry = useCallback(() => {
    setSheet(undefined)
    setFailed(false)
    setAttempt(value => value + 1)
  }, [])
  const fail = useCallback(() => { setFailed(true) }, [])
  useEffect(() => {
    let active = true
    let url: string | undefined
    const load = async () => {
      const result = await restoreReviewApi()?.cadDrawing({ action: 'precision-sheet-preview', sessionId, jobId, revision })
      if (!active) return
      const { svg, ...metadata } = sheetPreview.parse(result)
      url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }))
      setSheet({ url, ...metadata })
    }
    // StrictMode may clean up the first effect before the actual mount.
    queueMicrotask(() => {
      if (active) void load().catch(() => { if (active) fail() })
    })
    return () => {
      active = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [sessionId, jobId, revision, attempt, fail])
  return { sheet, failed, retry, fail }
}
