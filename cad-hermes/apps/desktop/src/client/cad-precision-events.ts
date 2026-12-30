import { useEffect, useState } from 'react'
import { restoreReviewApi } from './cad-restore-review-types.ts'

/** The reader can finish after switching sessions or starting a later upload. */
export function usePrecisionEvents(sessionId: string, select: (jobId: string) => void, refresh: () => void) {
  const [reading, setReading] = useState<string>()
  const [zh, setZh] = useState(() => document.documentElement.lang.startsWith('zh'))
  useEffect(() => {
    const observer = new MutationObserver(() => { setZh(document.documentElement.lang.startsWith('zh')) })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
    return () => { observer.disconnect() }
  }, [])
  useEffect(() => restoreReviewApi()?.cadDrawingSubscribe?.((event) => {
    if (event.sessionId !== sessionId) return
    if (event.type === 'precision-reading' && event.jobId) {
      if (event.opened) setReading(event.jobId)
      else setReading(current => current === event.jobId ? undefined : current)
    }
    if (event.type !== 'precision-updated') return
    if (event.opened && event.jobId) select(event.jobId)
    refresh()
  }), [sessionId, select, refresh])
  return { zh, reading }
}
