import type { ReadbackDiff } from '../cad-readback-diff.ts'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { attachmentNames } from '@deepseek-ai/dsh-client-ui-primitives/src/client/attachment-names.ts'
import type { FlangeRecipe } from '../cad-flange.ts'
import { sourceFileName } from '../cad-source-balloon-contract.ts'
import type { StemRecipe } from '../cad-stem-model.ts'
import { useCadWorkbench } from './cad-workbench-context.ts'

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

interface Upload {
  id: string
  turn: number
  name: string
  path: string
  imageSource?: 'original' | 'preview'
}

/** Identify photos by their upload names even when the stored object has no extension. */
export const sourcePhotoName = /\.(?:png|jpe?g)$/iu

export function balloonUpload(upload?: Upload) {
  if (!upload || upload.imageSource === 'preview') return
  if (/^sha256:[a-f0-9]{64}$/iu.test(upload.id) && sourceFileName.test(upload.name)) {
    return { id: upload.id, name: upload.name }
  }
}

// Legacy photos can be selected to request the original, but cannot supply a drawing digest.
function selectableSource(upload?: Upload) {
  return upload?.imageSource === 'preview' ? sourcePhotoName.test(upload.name) : Boolean(balloonUpload(upload))
}
type Drawing = LocalCadResult & { name?: string; turn?: number }
interface Entry { turn?: number | undefined; drawing?: Drawing; upload?: Upload; uploadIndex?: number; displayName?: string }

// Photos can be ordinary chat attachments. Only drawing files imply a workbench.
function opensWorkbench({ drawing, upload }: Entry) {
  if (drawing) return true
  const original = balloonUpload(upload)
  return !!original && !sourcePhotoName.test(original.name)
}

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

function attachmentSelection(button: HTMLElement) {
  const turn = Number(button.closest<HTMLElement>('[data-chat-turn]')?.dataset.chatTurn)
  if (!Number.isSafeInteger(turn)) return
  const { cadName, cadUpload, cadIndex } = button.dataset
  if (cadUpload !== undefined) {
    return (items: Entry[]) => {
      const matches = items.filter(item => item.turn === turn && item.upload?.id === cadUpload &&
        (cadName === undefined || item.upload.name === cadName))
      return matches.find(item => item.uploadIndex === Number(cadIndex)) ?? matches[0]
    }
  }
  // The user gallery supplies only a filename and position. History owns the original digest.
  const row = button.closest('[data-chat-flow-kind="user"] [data-message-attachments]')
  const name = button.querySelector('img')?.alt
  if (!row || !name || !sourcePhotoName.test(name)) return
  const count = row.children.length
  const index = Array.from(row.children).findIndex(child => child.contains(button))
  return (items: Entry[]) => {
    const uploads = items.filter(item => item.turn === turn && item.upload)
    // A missing history attachment could shift a second photo with the same name into this position.
    if (uploads.length !== count) return
    const entry = uploads[index]
    if (entry?.upload?.name === name && selectableSource(entry.upload)) return entry
  }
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
    && (!('imageSource' in item) || item.imageSource === undefined
      || item.imageSource === 'original' || item.imageSource === 'preview')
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
  const activate = useCadWorkbench()?.activate
  const [entries, setEntries] = useState<Entry[]>([])
  const [selection, setSelection] = useState<string>()
  const [error, setError] = useState<string>()
  const [turn, setTurn] = useState<number>()
  const [latest, setLatest] = useState<number>()
  const revision = useRef(0)
  const loading = useRef(false)
  const preview = useRef(0)
  const lastOpened = useRef<string | undefined>(undefined)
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
      if (items.some(opensWorkbench)) activate?.()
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
  }, [api, host, sessionId, clearPending, activate])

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

  const open = useCallback(async (entry: Entry, { original, jump, lightbox }: {
    original: boolean
    jump?: boolean
    lightbox?: boolean
  }) => {
    if (!host || !api) return
    const token = ++preview.current
    clearPending()
    const id = idOf(entry)
    lastOpened.current = id
    setSelection(id)
    setError(undefined)
    if (jump && entry.turn !== undefined) host.dispatchEvent(new CustomEvent('halv-cad-turn-jump', { detail: entry.turn }))
    showOriginal.current = original
    const upload = original || !entry.drawing?.hasPdf ? entry.upload : undefined
    if (lightbox || upload?.imageSource === 'preview') return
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
      const button = event.target instanceof Element
        ? event.target.closest<HTMLElement>('[data-cad-upload], [data-message-attachments] button') : null
      if (!button) return
      const find = attachmentSelection(button)
      if (!find) return
      const options = { original: true, jump: true, lightbox: button.dataset.cadUpload === undefined }
      const entry = find(entries)
      if (entry) void open(entry, options)
      else {
        preview.current++
        setError(undefined)
        setReadingOriginal(true)
        pending.current = (items) => {
          const original = find(items)
          if (original) void open(original, options)
          else setError('未找到这份原附件，请核对文件后重试。')
        }
        if (!loading.current) refresh()
      }
    }
    const selectedTurn = (event: Event) => {
      if (!(event instanceof CustomEvent)) return
      clearPending()
      const entry = entries.findLast(item => item.turn === event.detail)
      if (entry) void open(entry, { original: showOriginal.current })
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
    if (next) void open(next, { original: showOriginal.current, jump: true })
  }, [entries, index, open])
  const show = useCallback((original: boolean, onlyIfUnopened = false) => {
    if (current && (!onlyIfUnopened || idOf(current) !== lastOpened.current)) void open(current, { original })
  }, [current, open])
  const awaiting = entries.some(entry => idOf(entry) === selection) ? undefined : selection
  const versions = entries.flatMap(entry => entry.drawing?.flange || entry.drawing?.stem ? [entry.drawing] : [])
  const originals = useMemo(() => entries.flatMap((entry) => {
    const upload = balloonUpload(entry.upload)
    if (!upload) return []
    const label = '第 ' + String(entry.turn) + ' 轮 · ' + (entry.displayName ?? upload.name)
    return [{ label, upload }]
  }), [entries])
  return { current, index, count: entries.length, step, show, refresh, error, awaiting, versions, readingOriginal, originals }
}
