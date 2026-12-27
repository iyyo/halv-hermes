import { useCallback, useEffect, useRef, useState } from 'react'
import type { LocalCadApi, LocalCadResult } from './cad-local-progress.tsx'

interface Upload { id: string; turn: number; name: string; path: string }
type Drawing = LocalCadResult & { name?: string; turn?: number }
interface Entry { turn?: number | undefined; drawing?: Drawing; upload?: Upload }

/** Pair original and generated files only within one turn, retaining additional attachments. */
export function attachmentEntries(drawings: Drawing[], uploads: Upload[]): Entry[] {
  const entries: Entry[] = drawings.map(drawing => ({ turn: drawing.turn, drawing }))
  const available = new Map<number, Entry[]>()
  for (const entry of entries) {
    if (entry.turn === undefined) continue
    const group = available.get(entry.turn) ?? []
    group.push(entry)
    available.set(entry.turn, group)
  }
  for (const upload of uploads) {
    const match = available.get(upload.turn)?.shift()
    if (match) match.upload = upload
    else entries.push({ turn: upload.turn, upload })
  }
  return entries.sort((a, b) => (a.turn ?? Number.MAX_SAFE_INTEGER) - (b.turn ?? Number.MAX_SAFE_INTEGER))
}

function idOf(entry: Entry) {
  return entry.drawing?.jobId ?? String(entry.turn) + ':' + String(entry.upload?.id)
}

function isDrawing(item: unknown): item is Drawing {
  return !!item && typeof item === 'object' && 'jobId' in item && typeof item.jobId === 'string'
    && 'summary' in item && typeof item.summary === 'string' && 'hasPdf' in item && typeof item.hasPdf === 'boolean'
    && (!('turn' in item) || item.turn === undefined || Number.isSafeInteger(item.turn))
    && (!('name' in item) || typeof item.name === 'string')
}

function isUpload(item: unknown): item is Upload {
  return !!item && typeof item === 'object' && 'id' in item && typeof item.id === 'string'
    && 'name' in item && typeof item.name === 'string' && 'turn' in item && Number.isSafeInteger(item.turn)
    && 'path' in item && typeof item.path === 'string'
}

function readHistory(value: unknown) {
  if (!value || typeof value !== 'object' || !('drawings' in value) || !Array.isArray(value.drawings) || !value.drawings.every(isDrawing)
    || !('uploads' in value) || !Array.isArray(value.uploads) || !value.uploads.every(isUpload)) throw new Error('附件历史读取失败。')
  return attachmentEntries(value.drawings, value.uploads)
}

/** The composer can mount before the chat plugin has attached its turn metadata. */
export function useChatHost(conversation?: HTMLElement) {
  const [ready, setReady] = useState(() => !!conversation?.querySelector('[data-cad-chat]'))
  useEffect(() => {
    if (!conversation || ready) return
    const check = () => {
      if (conversation.querySelector('[data-cad-chat]')) setReady(true)
    }
    const observer = new MutationObserver(check)
    observer.observe(conversation, { childList: true, subtree: true })
    check()
    return () => { observer.disconnect() }
  }, [conversation, ready])
  return ready ? conversation : undefined
}

/** Keep the dock synchronized with history paging and manual transcript scrolling. */
export function useCadAttachments(api: LocalCadApi | undefined, sessionId: string, host: HTMLElement | undefined) {
  const [entries, setEntries] = useState<Entry[]>([])
  const [selection, setSelection] = useState<string>()
  const [error, setError] = useState<string>()
  const [turn, setTurn] = useState<number>()
  const [latest, setLatest] = useState<number>()
  const revision = useRef(0)
  const preview = useRef(0)
  const showOriginal = useRef(false)
  const refresh = useCallback(() => {
    if (!api || !host) return
    const request = ++revision.current
    void api.cadDrawing({ action: 'local-history', sessionId }).then((result) => {
      if (request !== revision.current) return
      setEntries(readHistory(result))
      setError(undefined)
    }).catch(() => {
      if (request === revision.current) setError('附件历史读取失败，请重新打开会话。')
    })
  }, [api, host, sessionId])

  useEffect(() => {
    if (!host) return
    let previous: string | undefined
    const sync = () => {
      const chat = host.querySelector<HTMLElement>('[data-cad-chat]')
      const key = String(chat?.dataset.cadLatest) + '/' + String(chat?.hasAttribute('data-cad-running'))
      if (key !== previous) {
        previous = key
        refresh()
      }
      const active = Number(chat?.dataset.cadTurn)
      setTurn(Number.isSafeInteger(active) ? active : undefined)
      setLatest(Number(chat?.dataset.cadLatest))
    }
    const observer = new MutationObserver(sync)
    observer.observe(host, { subtree: true, attributes: true, attributeFilter: ['data-cad-turn', 'data-cad-latest', 'data-cad-running'] })
    sync()
    return () => {
      observer.disconnect()
      revision.current++
      preview.current++
    }
  }, [host, refresh])

  const selected = entries.findIndex(entry => idOf(entry) === selection && (entry.turn === undefined || entry.turn === turn))
  const atTurn = entries.findLastIndex(entry => turn !== undefined && entry.turn !== undefined && entry.turn <= turn)
  let index = turn === undefined ? entries.length - 1 : 0
  if (atTurn >= 0) index = atTurn
  if (entries.at(-1)?.turn === undefined && turn === latest) index = entries.length - 1
  if (selected >= 0) index = selected
  const current = entries[index]

  const open = useCallback(async (entry: Entry, original: boolean, jump: boolean) => {
    if (!host || !api) return
    const token = ++preview.current
    setSelection(idOf(entry))
    setError(undefined)
    if (jump && entry.turn !== undefined) host.dispatchEvent(new CustomEvent('halv-cad-turn-jump', { detail: entry.turn }))
    const upload = entry.upload && (original || !entry.drawing?.hasPdf) ? entry.upload : undefined
    showOriginal.current = original
    try {
      if (!upload && !entry.drawing?.hasPdf) return
      const path = upload?.path ?? await api.cadDrawing({ action: 'local-open', sessionId, jobId: entry.drawing?.jobId, format: 'pdf' })
      if (token !== preview.current || !host.isConnected) return
      if (typeof path !== 'string' || !path) throw new Error()
      const event = new CustomEvent(upload ? 'halv-cad-preview-upload' : 'halv-cad-preview-pdf', {
        bubbles: true, cancelable: true, detail: { sessionId, path },
      })
      if (host.dispatchEvent(event)) setError('预览面板暂不可用，请稍后重试。')
    } catch {
      if (token === preview.current) setError('无法预览附件，请检查文件是否已移动或损坏。')
    }
  }, [api, host, sessionId])

  useEffect(() => {
    if (!host) return
    const clicked = (event: MouseEvent) => {
      const button = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-cad-upload]') : null
      if (!button) return
      const owner = Number(button.closest<HTMLElement>('[data-chat-turn]')?.dataset.chatTurn)
      const entry = entries.find(item => item.turn === owner && item.upload?.id === button.dataset.cadUpload)
      if (entry) void open(entry, true, true)
      else {
        refresh()
        setError('正在读取原附件，请稍后重试。')
      }
    }
    const selectedTurn = (event: Event) => {
      if (!(event instanceof CustomEvent)) return
      const entry = entries.findLast(item => item.turn === event.detail)
      if (entry) void open(entry, showOriginal.current, false)
    }
    host.addEventListener('halv-cad-turn-selected', selectedTurn)
    host.addEventListener('click', clicked)
    return () => {
      host.removeEventListener('halv-cad-turn-selected', selectedTurn)
      host.removeEventListener('click', clicked)
    }
  }, [entries, host, open, refresh])

  const step = useCallback((delta: number) => {
    const next = entries[index + delta]
    if (next) void open(next, showOriginal.current, true)
  }, [entries, index, open])
  const show = useCallback((original: boolean) => {
    if (current) void open(current, original, false)
  }, [current, open])
  return { current, index, count: entries.length, step, show, refresh, error }
}
