import type { ReadbackDiff } from '../cad-readback-diff.ts'
import { useCallback, useEffect, useRef, useState } from 'react'
import { attachmentNames } from '@deepseek-ai/dsh-client-ui-primitives/src/client/attachment-names.ts'
import type { FlangeRecipe } from '../cad-flange.ts'
import type { StemRecipe } from '../cad-stem-model.ts'

type DrawingEvent = Pick<LocalCadResult, 'jobId' | 'flange' | 'focusGroupId' | 'stem' | 'draftOwner' | 'canRetryPdf' | 'hasAudit'> & {
  sessionId: string
  type: string
  text?: string
  hasPdf?: boolean
  canRedraw?: boolean
  readbackDiff?: ReadbackDiff[]
}
export type LocalCadApi = {
  cadDrawing(request: unknown): Promise<unknown>
  cadDrawingSubscribe?(listener: (event: DrawingEvent) => void): () => void
}
export type LocalCadResult = {
  jobId: string
  summary: string
  hasPdf: boolean
  hasAudit?: boolean
  canRetryPdf?: boolean
  draftOwner?: string
  focusGroupId?: string
  flange?: { recipe: FlangeRecipe; drawingId: string; parentId?: string }
  stem?: { recipe: StemRecipe; drawingId: string; parentId?: string }
}

/** Validate the common fields supplied by both the current job and history entries. */
export function isLocalCadResult(value: unknown): value is LocalCadResult {
  return typeof value === 'object' && value !== null && 'jobId' in value && typeof value.jobId === 'string' &&
    'summary' in value && typeof value.summary === 'string' && 'hasPdf' in value && typeof value.hasPdf === 'boolean'
}

interface Upload { id: string; turn: number; name: string; path: string }
type Drawing = LocalCadResult & { name?: string; turn?: number }
interface Entry { turn?: number | undefined; drawing?: Drawing; upload?: Upload; uploadIndex?: number; displayName?: string }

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
  for (const [turn, originals] of Map.groupBy(uploads, item => item.turn)) {
    const names = attachmentNames(originals.map(item => item.name))
    const results = available.get(turn)
    originals.forEach((upload, uploadIndex) => {
      const entry = results?.[uploadIndex] ?? { turn }
      entry.upload = upload
      entry.uploadIndex = uploadIndex
      entry.displayName = names[uploadIndex] ?? upload.name
      if (!entry.drawing) entries.push(entry)
    })
  }
  return entries.sort((a, b) => (a.turn ?? Number.MAX_SAFE_INTEGER) - (b.turn ?? Number.MAX_SAFE_INTEGER))
}

function idOf(entry: Entry) {
  return entry.drawing?.jobId ?? JSON.stringify([entry.turn, entry.upload?.id, entry.upload?.name, entry.uploadIndex])
}

function isDrawing(item: unknown): item is Drawing {
  return isLocalCadResult(item)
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
  const loading = useRef(false)
  const preview = useRef(0)
  const pending = useRef<((items: Entry[]) => void) | undefined>(undefined)
  const [readingOriginal, setReadingOriginal] = useState(false)
  const clearPending = useCallback(() => {
    pending.current = undefined
    setReadingOriginal(false)
  }, [])
  const showOriginal = useRef(false)
  const refresh = useCallback((completedId?: string) => {
    if (!api || !host) return
    if (completedId) {
      clearPending()
      preview.current++
      showOriginal.current = false
      setSelection(completedId)
    }
    const request = ++revision.current
    loading.current = true
    void api.cadDrawing({ action: 'local-history', sessionId }).then((result) => {
      if (request !== revision.current) return
      const items = readHistory(result)
      loading.current = false
      setEntries(items)
      setError(undefined)
      const resume = pending.current
      clearPending()
      resume?.(items)
    }).catch(() => {
      if (request !== revision.current) return
      loading.current = false
      clearPending()
      setError('附件历史读取失败，请重新打开会话。')
    })
  }, [api, host, sessionId, clearPending])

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
      loading.current = false
      pending.current = undefined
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
    clearPending()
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
  }, [api, host, sessionId, clearPending])

  useEffect(() => {
    if (!host) return
    const clicked = (event: MouseEvent) => {
      const button = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-cad-upload]') : null
      if (!button) return
      const owner = Number(button.closest<HTMLElement>('[data-chat-turn]')?.dataset.chatTurn)
      const { cadName, cadUpload, cadIndex } = button.dataset
      const find = (items: Entry[]) => {
        const matches = items.filter(item => item.turn === owner && item.upload && item.upload.id === cadUpload &&
          (cadName === undefined || item.upload.name === cadName))
        return matches.find(item => item.uploadIndex === Number(cadIndex)) ?? matches[0]
      }
      const entry = find(entries)
      if (entry) void open(entry, true, true)
      else {
        preview.current++
        setError(undefined)
        setReadingOriginal(true)
        pending.current = (items) => {
          const original = find(items)
          if (original) void open(original, true, true)
          else setError('未找到这份原附件，请核对文件后重试。')
        }
        if (!loading.current) refresh()
      }
    }
    const selectedTurn = (event: Event) => {
      if (!(event instanceof CustomEvent)) return
      clearPending()
      const entry = entries.findLast(item => item.turn === event.detail)
      if (entry) void open(entry, showOriginal.current, false)
    }
    host.addEventListener('halv-cad-turn-selected', selectedTurn)
    host.addEventListener('click', clicked)
    return () => {
      host.removeEventListener('halv-cad-turn-selected', selectedTurn)
      host.removeEventListener('click', clicked)
    }
  }, [entries, host, open, refresh, clearPending])

  const step = useCallback((delta: number) => {
    const next = entries[index + delta]
    if (next) void open(next, showOriginal.current, true)
  }, [entries, index, open])
  const show = useCallback((original: boolean) => {
    if (current) void open(current, original, false)
  }, [current, open])
  const awaiting = entries.some(entry => idOf(entry) === selection) ? undefined : selection
  const versions = entries.flatMap(entry => entry.drawing?.flange || entry.drawing?.stem ? [entry.drawing] : [])
  return { current, index, count: entries.length, step, show, refresh, error, awaiting, versions, readingOriginal }
}
