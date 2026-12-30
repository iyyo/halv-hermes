import { useCallback, useState } from 'react'
import { z } from 'zod'
import type { InspectionOperation } from './cad-precision-inspection.tsx'
import { restoreReviewApi } from './cad-restore-review-types.ts'

type Format = 'svg' | 'xlsx'
type ExportStatus = { revision: number; result: Format | 'failed' }
const receipt = z.object({ saved: z.boolean() })

/** Keep export feedback and the preview's lock local to the inspected drawing. */
export function useSheetExport(sessionId: string, jobId: string, revision: number,
  run: (operation: InspectionOperation) => Promise<boolean>) {
  const [loading, setLoading] = useState(false)
  const [blockedRevision, setBlockedRevision] = useState<number>()
  const [status, setStatus] = useState<ExportStatus>()
  const clearExport = useCallback(() => { setStatus(undefined) }, [])
  const onLoading = useCallback((pending: boolean) => {
    if (pending) clearExport()
    setLoading(pending)
  }, [clearExport])
  const onIssues = useCallback((version: number, ids: string[]) => {
    setBlockedRevision(ids.length ? version : undefined)
  }, [])
  const blocked = blockedRevision === revision
  const exportSheet = useCallback((format: Format) => {
    if (loading || blocked) return
    clearExport()
    void run(async () => {
      const request = { action: 'precision-sheet-export', sessionId, jobId, revision }
      const result = await restoreReviewApi()?.cadDrawing(format === 'xlsx' ? { ...request, format } : request)
      if (receipt.parse(result).saved) setStatus({ revision, result: format })
      return undefined
    }).then((accepted) => {
      if (!accepted) setStatus({ revision, result: 'failed' })
    })
  }, [loading, blocked, run, sessionId, jobId, revision, clearExport])
  const exportSvg = useCallback(() => { exportSheet('svg') }, [exportSheet])
  const exportExcel = useCallback(() => { exportSheet('xlsx') }, [exportSheet])
  const result = status?.revision === revision ? status.result : undefined
  return { loading, blocked, result, onLoading, onIssues, exportSvg, exportExcel, clearExport }
}
