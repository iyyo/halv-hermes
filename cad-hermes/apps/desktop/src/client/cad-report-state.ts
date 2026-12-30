import { useCallback, useRef, useState } from 'react'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type { BalloonPlan } from '../cad-balloon-contract.ts'
import { reportHistory, reportMeta, type ReportMeta } from '../cad-report-contract.ts'
import type { MeasurementScope } from '../cad-measurement-contract.ts'
import type { LocalCadApi } from './cad-attachments.ts'
import type { BalloonDraft } from './cad-balloon-draft.ts'
import { drawingFailure } from './cad-drawing-failure.ts'

type History = { rows: ReportMeta[]; total: number; page: number }
type Format = 'svg' | 'xlsx'
type Context = { api: LocalCadApi; sessionId: string; plan: BalloonPlan; draft: BalloonDraft }

function checkTarget(row: ReportMeta, plan: BalloonPlan) {
  if (row.jobId !== plan.jobId || row.operation !== plan.operation || row.mode !== plan.mode) {
    throw new Error('记录与当前图版或工序不符，请重新载入工序。')
  }
}

/** Keep the creation receipt separate from downloads, so a failed file save never creates another revision. */
export function useReportState({ api, sessionId, plan, draft }: Context) {
  const [history, setHistory] = useState<History>()
  const [result, setResult] = useState<ReportMeta>()
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [saved, setSaved] = useState('')
  const pending = useRef(false)
  const requests = useRef(new Map<string, string>())
  const { jobId, operation, mode, revision } = plan
  const { hasParentPlan } = draft
  const parentItemIds = draft.parent?.itemIds
  const run = useCallback(async (label: string, task: () => Promise<void>) => {
    if (pending.current) return
    pending.current = true
    setBusy(label)
    setSaved('')
    setError('')
    try {
      await task()
    } catch (cause) {
      setError(drawingFailure(cause, '操作失败，请重试。'))
    } finally {
      pending.current = false
      setBusy('')
    }
  }, [])
  const create = useCallback(({ batch, piece }: MeasurementScope) => {
    void run('正在生成检验作业表', async () => {
      const key = JSON.stringify([sessionId, jobId, operation, mode, revision, batch, piece, hasParentPlan, parentItemIds])
      const requestId = requests.current.get(key) ?? randomUUID()
      requests.current.set(key, requestId)
      const response = await api.cadDrawing({
        action: 'report-create', sessionId, jobId, operation, mode, revision, requestId, batch, piece,
        ...hasParentPlan !== undefined && { hasParentPlan },
        ...parentItemIds && { parentItemIds },
      })
      const meta = reportMeta.parse(response)
      checkTarget(meta, plan)
      if (meta.requestId !== requestId || meta.revision !== revision || meta.batch !== batch || meta.piece !== piece) {
        throw new Error('生成回执与所选工件或修订不符，请核对历史记录。')
      }
      requests.current.delete(key)
      setResult(meta)
    })
  }, [api, sessionId, jobId, operation, mode, revision, plan, hasParentPlan, parentItemIds, run])
  const load = useCallback((page: number) => {
    void run('正在读取历史记录', async () => {
      const response = await api.cadDrawing({ action: 'report-history', sessionId, jobId, operation, mode, page })
      const data = reportHistory.parse(response)
      for (const row of data.rows) checkTarget(row, plan)
      setHistory({ ...data, page })
    })
  }, [api, sessionId, jobId, operation, mode, plan, run])
  const download = useCallback((id: string, format: Format) => {
    const name = format === 'xlsx' ? 'Excel 检验表' : 'SVG 气泡图'
    void run('正在下载' + name, async () => {
      const file = await api.cadDrawing({ action: 'report-download', sessionId, jobId, operation, mode, id, format })
      if (!file || typeof file !== 'object' || !('status' in file) || file.status !== 'saved') {
        throw new Error('文件保存失败，请重新下载。')
      }
      setSaved(name + '已保存至下载目录')
    })
  }, [api, sessionId, jobId, operation, mode, run])
  const back = useCallback((reset = false) => {
    setHistory(undefined)
    if (reset || !history) setResult(undefined)
    setError('')
    setSaved('')
  }, [history])
  return { result, history, busy, error, saved, create, load, download, back }
}
