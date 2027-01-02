import { useCallback, useEffect, useState } from 'react'
import { sourcePage, type SourcePage, type SourceUpload } from '../cad-source-balloon-contract.ts'
import type { LocalCadApi } from './cad-attachments.ts'
import { drawingFailure } from './cad-drawing-failure.ts'
import type { Placement } from './cad-source-balloon-editor.tsx'
import { positionGroupForMark, type PositionGroup } from './cad-source-location-state.ts'

type Opened = { api: LocalCadApi; file: SourceUpload; focus: PositionGroup | undefined }

/** Require one original frame, one group and the complete hole sequence from precision review. */
export function focusedPosition(sheet: SourcePage, focus: PositionGroup) {
  const groups = sheet.positionGroups
  if (sheet.page !== 1 || groups?.filter(item => item.group === focus.group).length !== 1) return
  const matches = sheet.marks.filter(mark => mark.x === focus.x && mark.y === focus.y &&
    (mark.original === focus.text || mark.text === focus.text))
  const [mark] = matches
  if (!mark || matches.length !== 1) return
  const group = positionGroupForMark(mark, groups)
  if (group?.group !== focus.group || group.holes.length !== focus.holes.length) return
  if (!group.holes.every(({ x, y }, index) => x === focus.holes[index]?.x && y === focus.holes[index].y)) return
  return sheet.marks.indexOf(mark)
}

/** Snapshot the review at open time. Parent refreshes must not reload a working draft. */
export function useSourceBalloonPage(api: LocalCadApi, sessionId: string, upload?: SourceUpload, focusGroup?: PositionGroup) {
  const [opened, setOpened] = useState<Opened>()
  const [page, setPage] = useState(1)
  const [retry, setRetry] = useState(0)
  const [sheet, setSheet] = useState<SourcePage>()
  const [selected, setSelected] = useState(0)
  const [details, setDetails] = useState(false)
  const [placing, setPlacing] = useState<Placement>()
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [focusResult, setFocusResult] = useState<'matched' | 'unmatched'>()

  const openSource = useCallback((file: SourceUpload) => {
    const current = upload && file.id === upload.id && file.name === upload.name && file.precisionJobId === upload.precisionJobId
    setOpened({ api, file, focus: current ? focusGroup : undefined })
    setPage(1)
    setDetails(false)
  }, [api, upload, focusGroup])
  const leavePage = useCallback((next: 'close' | number) => {
    setSheet(undefined)
    if (next === 'close') setOpened(undefined)
    else setPage(next)
  }, [])
  const reload = useCallback(() => { setRetry(value => value + 1) }, [])

  useEffect(() => {
    if (!opened) return
    let active = true
    setSheet(undefined)
    setError(undefined)
    setNotice(undefined)
    setFocusResult(undefined)
    setSelected(0)
    setPlacing(undefined)
    const { file, focus } = opened
    void opened.api.cadDrawing({ action: 'source-balloon-read', sessionId, ...file, page }).then((value) => {
      if (!active) return
      const loaded = sourcePage.parse(value)
      if (loaded.page !== page || loaded.page > loaded.pages) throw new Error('原图页码不符。')
      if (focus && page === 1) {
        const index = focusedPosition(loaded, focus)
        setFocusResult(index === undefined ? 'unmatched' : 'matched')
        if (index !== undefined) {
          setSelected(index)
          setDetails(true)
        }
      }
      setSheet(loaded)
    }).catch((cause: unknown) => {
      if (active) setError(drawingFailure(cause, '读取原图失败，请重试。'))
    })
    return () => { active = false }
  }, [opened, page, retry, sessionId])

  const warning = focusResult === 'unmatched' && opened?.focus
    ? `未能唯一匹配 ${opened.focus.group} 位置度，请对照原图人工复核。` : undefined
  return {
    source: opened?.file, openSource, leavePage, page, reload, sheet, setSheet, selected, setSelected,
    details, setDetails, placing, setPlacing, error, setError, notice, setNotice, warning, focused: focusResult === 'matched',
  }
}
