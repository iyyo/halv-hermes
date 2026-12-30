/** History and append-only measurements for one version, position and workpiece. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import {
  measurementInput, measurementPage, measurementRecord, measurementTarget,
  type MeasurementInput, type MeasurementPage, type MeasurementRecord, type MeasurementSubmission, type MeasurementTarget,
} from '../cad-measurement-contract.ts'
import type { LocalCadApi } from './cad-attachments.ts'
import { drawingFailure } from './cad-drawing-failure.ts'

const pageSize = 10

type Selection = { sessionId: string; target: MeasurementTarget }
type Active = {
  selection: Selection
  pending: symbol | 'save' | undefined
  first: MeasurementPage | undefined
  retry: MeasurementSubmission | undefined
}
type View = {
  selection: Selection
  page: MeasurementPage | undefined
  loading: boolean
  saving: boolean
  error: string | undefined
}

function sameTarget(a: MeasurementTarget, b: MeasurementTarget) {
  return a.jobId === b.jobId && a.itemId === b.itemId && a.positionId === b.positionId &&
    a.scope.operation === b.scope.operation && a.scope.batch === b.scope.batch && a.scope.piece === b.scope.piece
}

// Both inputs have passed the same strict schema, including the original decimal string.
function sameInput(a: MeasurementInput, b: MeasurementInput) {
  return JSON.stringify(a) === JSON.stringify(b)
}

async function history(api: LocalCadApi, { sessionId, target }: Selection, page: number) {
  const response = await api.cadDrawing({ action: 'measurement-history', sessionId, ...target, page })
  const result = measurementPage.safeParse(response)
  if (!result.success || result.data.page !== page || !sameTarget(result.data, target) ||
      result.data.rows.some(row => !sameTarget(row, target))) {
    throw new Error('实测历史与当前测点、工件或页码不匹配，请刷新。')
  }
  const { total, rows } = result.data
  const remaining = Math.max(0, total - (page - 1) * pageSize)
  if (rows.length !== Math.min(pageSize, remaining) || new Set(rows.map(row => row.id)).size !== rows.length) {
    throw new Error('实测记录数量异常，请刷新历史记录。')
  }
  return result.data
}

function receipt(response: unknown, submission: MeasurementSubmission, first: MeasurementPage) {
  const result = measurementRecord.safeParse(response)
  if (!result.success || !sameTarget(result.data, submission) || result.data.requestId !== submission.requestId ||
      result.data.previousId !== submission.previousId || !sameInput(result.data.input, submission.input) ||
      first.rows.some(row => row.id === result.data.id)) {
    throw new Error('实测回执与本次提交不匹配，请刷新历史记录核对。')
  }
  return result.data
}

/**
 * @param api Desktop drawing IPC.
 * @param sessionId Conversation owning the drawing.
 * @param target Exact inspection position and workpiece, or undefined until selected.
 * @returns Current page, request status, page loader and a save action returning only a matching receipt.
 */
export function useMeasurementState(api: LocalCadApi, sessionId: string, target: MeasurementTarget | undefined) {
  const { jobId, itemId, positionId, scope } = target ?? {}
  const operation = scope?.operation.trim()
  const batch = scope?.batch.trim()
  const piece = scope?.piece.trim()
  const selection = useMemo(() => {
    if (!jobId) return undefined
    const point = measurementTarget.safeParse({ jobId, itemId, positionId, scope: { operation, batch, piece } })
    if (point.success) return { sessionId, target: point.data }
    return undefined
  }, [sessionId, jobId, itemId, positionId, operation, batch, piece])
  const [view, setView] = useState<View>()
  const active = useRef<Active | undefined>(undefined)
  const channel = useRef(api)
  useEffect(() => { channel.current = api }, [api])

  const load = useCallback((page: number) => {
    const current = active.current
    if (!selection || !current || current.selection !== selection || current.pending === 'save') return
    const token = Symbol()
    current.pending = token
    setView(last => ({
      selection, page: last?.selection === selection ? last.page : undefined,
      loading: true, saving: false, error: undefined,
    }))
    void history(channel.current, selection, page).then((result) => {
      if (active.current !== current || current.pending !== token) return
      current.pending = undefined
      if (page === 1) current.first = result
      setView({ selection, page: result, loading: false, saving: false, error: undefined })
    }).catch((cause: unknown) => {
      if (active.current !== current || current.pending !== token) return
      current.pending = undefined
      const error = drawingFailure(cause, '实测历史读取失败，请刷新。')
      setView(last => last && { ...last, loading: false, error })
    })
  }, [selection])

  useEffect(() => {
    if (!selection) return
    active.current = { selection, pending: undefined, first: undefined, retry: undefined }
    load(1)
    return () => { active.current = undefined }
  }, [selection, load])

  const save = useCallback(async (input: MeasurementInput): Promise<MeasurementRecord | undefined> => {
    const current = active.current
    if (!selection || !current || current.selection !== selection || !current.first || current.pending === 'save') return undefined
    const first = current.first
    const parsed = measurementInput.safeParse(input)
    if (!parsed.success) {
      current.retry = undefined
      setView(last => last && { ...last, error: '请核对量具信息和实测读数。' })
      return undefined
    }
    // A successful append supersedes any older in-flight history page.
    current.pending = 'save'
    setView(last => last && { ...last, loading: false, saving: true, error: undefined })
    try {
      const previousId = first.rows[0]?.id ?? null
      const retry = current.retry
      const submission = retry && retry.previousId === previousId && sameInput(retry.input, parsed.data)
        ? retry : { ...selection.target, requestId: randomUUID(), previousId, input: parsed.data }
      current.retry = submission
      const response = await channel.current.cadDrawing({ action: 'measurement-save', sessionId: selection.sessionId, ...submission })
      if (active.current !== current) return undefined
      const record = receipt(response, submission, first)
      const page = { ...first, total: first.total + 1, rows: [record, ...first.rows].slice(0, pageSize) }
      current.first = page
      current.retry = undefined
      setView({ selection, page, loading: false, saving: false, error: undefined })
      return record
    } catch (cause) {
      if (active.current === current) {
        const error = drawingFailure(cause, '实测保存失败，请刷新核对或重试。')
        setView(last => last && { ...last, saving: false, error })
      }
      return undefined
    } finally {
      current.pending = undefined
    }
  }, [selection])

  const visible = view?.selection === selection ? view : undefined
  return {
    page: visible?.page, loading: visible?.loading ?? Boolean(selection), saving: visible?.saving ?? false,
    error: visible?.error, load, save,
  }
}
