/** Session-scoped polling and native diagnostics for saved flange tasks. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { drawingIsTerminal, type DrawingSnapshot } from '../cad-drawing-events.ts'
import type { CadNativeStatus } from '../cad-native-status.ts'
import type { LocalCadApi } from './cad-attachments.ts'
import { useCadWorkbench } from './cad-workbench.tsx'

export type DrawingView = {
  snapshot: DrawingSnapshot
  cadReady: boolean
  phase: DrawingSnapshot['phase']
  legacyDraft?: boolean
  saveAvailable?: boolean
}
type Status = { cadReady: boolean; native?: CadNativeStatus }

export function useDrawingHistory(api: LocalCadApi, sessionId: string) {
  const activate = useCadWorkbench()?.activate
  const [views, setViews] = useState<DrawingView[]>()
  const [ready, setReady] = useState(false)
  const [native, setNative] = useState<CadNativeStatus>()
  const [checkingNative, setCheckingNative] = useState(false)
  const [historyFailure, setHistoryFailure] = useState<string>()
  const scan = useRef<Promise<unknown> | undefined>(undefined)
  const nativeVersion = useRef(0)

  useEffect(() => {
    let stopped = false
    const active = () => !stopped
    let timer: ReturnType<typeof setTimeout> | undefined
    let running = false
    let queued = false
    const refresh = async () => {
      if (!active()) return
      if (running) { queued = true; return }
      clearTimeout(timer)
      running = true
      try {
        const list = await api.cadDrawing({ action: 'list', sessionId }) as DrawingView[] | undefined
        if (!active()) return
        if (!list?.length) {
          setViews([])
          setHistoryFailure(undefined)
          return
        }
        activate?.()
        const version = nativeVersion.current
        const status = await api.cadDrawing({ action: 'status', sessionId }) as Status | undefined
        if (!active()) return
        setReady(status?.cadReady === true)
        if (!scan.current && version === nativeVersion.current) setNative(status?.native)
        setViews(list)
        setHistoryFailure(undefined)
        if (list.some(view => !drawingIsTerminal(view.phase))) timer = setTimeout(() => { void refresh() }, 2000)
      } catch (error) {
        if (active()) {
          setViews(undefined)
          const message = error instanceof Error ? error.message : String(error)
          setHistoryFailure(message.includes('cad_management_unavailable') ? undefined : message)
        }
      } finally {
        running = false
        if (active() && queued) { queued = false; void refresh() }
      }
    }
    void refresh()
    const unsubscribe = api.cadDrawingSubscribe?.((event) => {
      if (event.type.startsWith('local-') || event.type === 'restore-updated' || event.type.startsWith('precision-')) return
      if (event.sessionId === sessionId || event.type === 'native-status') void refresh()
    })
    return () => {
      stopped = true
      scan.current = undefined
      clearTimeout(timer)
      unsubscribe?.()
    }
  }, [api, sessionId, activate])

  const connect = useCallback(() => {
    if (scan.current) return
    const request = api.cadDrawing({ action: 'refresh-native', sessionId })
    scan.current = request
    setCheckingNative(true)
    void request.then((result) => {
      if (scan.current === request) setNative(result as CadNativeStatus)
    }, () => {
      if (scan.current === request) setNative({ state: 'scan_failed', candidates: [] })
    }).finally(() => {
      if (scan.current !== request) return
      nativeVersion.current++
      scan.current = undefined
      setCheckingNative(false)
    })
  }, [api, sessionId])

  return { views, ready, native, checkingNative, historyFailure, connect }
}
