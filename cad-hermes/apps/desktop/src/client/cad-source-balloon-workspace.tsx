import { useCallback, useMemo, useRef, useState, type RefObject } from 'react'
import { Dialog } from '@animate-ui/react/primitives/base-ui/dialog'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import modal from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.module.css'
import { issuedNumber, sourceLayout, sourceMarks, type SourceMark,
  type SourcePoint, type SourceUpload } from '../cad-source-balloon-contract.ts'
import type { LocalCadApi } from './cad-attachments.ts'
import { drawingFailure } from './cad-drawing-failure.ts'
import { CadInspectionBrand } from './cad-inspection-brand.tsx'
import { SourceBalloonCanvas } from './cad-source-balloon-canvas.tsx'
import { deliverSourcePage, sourceReview, type Delivery } from './cad-source-balloon-delivery.ts'
import { SourceBalloonFeedback, SourceBalloonLoading } from './cad-source-balloon-feedback.tsx'
import { SourceBalloonEditor } from './cad-source-balloon-editor.tsx'
import { useSourceBalloonPage } from './cad-source-balloon-page.ts'
import { SourceBalloonTrigger, type SourceChoice } from './cad-source-balloon-trigger.tsx'
import type { PositionGroup } from './cad-source-location-state.ts'

type Props = {
  api: LocalCadApi
  sessionId: string
  upload: SourceUpload | undefined
  choices: SourceChoice[]
  hasModel?: boolean
  focusGroup?: PositionGroup | undefined
  fallbackFocus?: RefObject<HTMLElement | null>
}

/** Keep an open original and its pending reads scoped to one conversation. */
export function SourceBalloonWorkspace(props: Props) {
  return <SourceBalloonSession key={props.sessionId} {...props} />
}

function SourceBalloonSession({ api, sessionId, upload, choices, hasModel = false, focusGroup, fallbackFocus }: Props) {
  const {
    source, openSource, leavePage, page, reload, sheet, setSheet, selected, setSelected,
    details, setDetails, placing, setPlacing, error, setError, notice, setNotice, warning, focused,
  } = useSourceBalloonPage(api, sessionId, upload, focusGroup)
  const [dirty, setDirty] = useState(false)
  const [pending, setPending] = useState<'close' | number>()
  const [saving, setSaving] = useState<Delivery>()
  const busy = useRef(false)
  const layout = useMemo(() => sheet && sourceLayout(sheet), [sheet])
  const invalid = sheet && !sourceMarks.safeParse(sheet.marks).success
  const locked = Boolean(saving) || pending !== undefined
  const conflicts = layout?.conflicts ?? []
  const target = conflicts[conflicts.indexOf(selected) + 1] ?? conflicts[0]
  const blocked = locked || invalid || !sheet?.marks.length || Boolean(conflicts.length || sheet.overrides?.length)
  const leave = useCallback((next: 'close' | number) => {
    setDirty(false)
    setPending(undefined)
    leavePage(next)
  }, [leavePage])
  const change = useCallback((open: boolean, event: Dialog.Root.ChangeEventDetails) => {
    if (open) {
      if (upload) openSource(upload)
    } else if (dirty || busy.current || pending !== undefined) {
      event.cancel()
      if (!busy.current) setPending(pending === undefined ? 'close' : undefined)
    } else leave('close')
  }, [dirty, leave, pending, upload, openSource])
  const select = useCallback((index: number) => {
    setSelected(index)
    setPlacing(undefined)
  }, [])
  const edit = useCallback((marks: SourceMark[]) => {
    if (!sheet || locked) return
    const last = issuedNumber(sheet.marks, sheet.lastNumber)
    const current = issuedNumber(marks)
    const suggestions = current > last ? undefined : sheet.suggestions
    setSheet({ ...sheet, marks, suggestions, lastNumber: last > current ? last : undefined })
    setDirty(true)
    setError(undefined)
    setNotice(undefined)
  }, [locked, sheet])
  const move = useCallback((index: number, point: SourcePoint) => {
    if (!sheet || locked) return
    edit(sheet.marks.map((row, i) => i === index ? { ...row, center: point } : row))
    select(index)
  }, [sheet, locked, edit, select])
  const locate = useCallback(() => {
    if (target === undefined) return
    select(target)
    setDetails(true)
  }, [target, select])
  const place = useCallback((point: SourcePoint) => {
    if (!sheet || locked) return
    if (placing === 'add') {
      const serial = issuedNumber(sheet.marks, sheet.lastNumber) + 1
      edit([...sheet.marks, { ...point, serial, text: '', original: null, checked: false }])
      select(sheet.marks.length)
      setDetails(true)
    } else if (placing === 'move') {
      move(selected, point)
    }
  }, [sheet, locked, edit, placing, select, selected, move])
  const save = useCallback(async (action: Delivery) => {
    if (!source || !sheet || invalid || locked || busy.current) return
    busy.current = true
    setSaving(action)
    setError(undefined)
    setNotice(undefined)
    try {
      const message = await deliverSourcePage(api, source, sessionId, sheet, dirty, action, (saved) => {
        setSheet(saved)
        setDirty(false)
      })
      setNotice(message)
    } catch (cause) {
      setError(drawingFailure(cause, action === 'save' ? '气泡草稿保存失败，请重试。' : '导出失败，请重试。'))
    } finally {
      busy.current = false
      setSaving(undefined)
    }
  }, [api, dirty, invalid, locked, sessionId, sheet, source])
  const commit = useCallback(() => { void save('save') }, [save])
  const download = useCallback(() => { void save('svg') }, [save])
  const excel = useCallback(() => { void save('xlsx') }, [save])
  const toggle = useCallback(() => { setDetails(value => !value) }, [])
  const discard = useCallback(() => { if (pending !== undefined) leave(pending) }, [leave, pending])
  const cancel = useCallback(() => { setPending(undefined) }, [])
  const previous = useCallback(() => { if (dirty) setPending(page - 1); else leave(page - 1) }, [dirty, leave, page])
  const next = useCallback(() => { if (dirty) setPending(page + 1); else leave(page + 1) }, [dirty, leave, page])
  if (!source && !upload && !choices.length) return null
  const loading = !sheet && !error
  const review = sourceReview(sheet, source?.name)
  return <Dialog.Root open={Boolean(source)} onOpenChange={change}>
    <SourceBalloonTrigger choices={choices} hasModel={hasModel} open={openSource} />
    <Dialog.Portal>
      <Dialog.Popup className={`${modal.dialog} halv-flange-workspace`} data-details={details} data-selecting="false"
        data-source-pending={!sheet ? '' : undefined}
        finalFocus={upload ? undefined : fallbackFocus}>
        <header className={modal.header}>
          <CadInspectionBrand />
          <Dialog.Close disabled={Boolean(saving)} render={<Button size="sm" />}>返回图纸</Dialog.Close>
          <Dialog.Title className={modal.title}>原图气泡草稿</Dialog.Title>
          <Dialog.Description className={fields.hint}>{source?.name}</Dialog.Description>
          {sheet && warning && <span role="alert" className={fields.invalid}>{warning}</span>}
          {sheet && <span className="halv-flange-toggle">
            <Button size="sm" variant="outline" aria-expanded={details} onClick={toggle}>
              {details ? '收起清单' : '尺寸清单'}
            </Button>
          </span>}
          {sheet && <>
            <Button size="sm" variant="outline" disabled={locked || invalid || (!dirty && (sheet.revision > 0 || !sheet.marks.length))}
              onClick={commit}>保存草稿</Button>
            <Button size="sm" variant="outline" disabled={blocked} onClick={excel}>导出检验表</Button>
            <Button size="sm" variant="primary" disabled={blocked} onClick={download}>导出气泡图</Button>
          </>}
        </header>
        {!sheet && <>
          {loading ? <SourceBalloonLoading /> : <div className="halv-flange-stage" />}
          <aside className="halv-source-pending" aria-label="尺寸清单">
            <strong>尺寸清单</strong>
            {error && <SourceBalloonFeedback saving={undefined} error={error}
              page={source?.name.toLowerCase().endsWith('.pdf') ? page : undefined} retry={reload} />}
          </aside>
        </>}
        {sheet && layout && <SourceBalloonCanvas key={page} layout={layout} image={sheet.image}
          initialZoom={focused ? 'selection' : 1}
          selected={selected} select={select} placing={Boolean(placing)} place={place}
          move={move} disabled={locked} />}
        {sheet && <aside inert={locked}>
          <SourceBalloonEditor sheet={sheet} methodLabel={review.label} selected={selected} select={select}
            conflicts={conflicts} edit={edit} placing={placing} start={setPlacing} />
        </aside>}
        {!loading && sheet && <footer className="halv-flange-footer">
          <div className={modal.header}>
            {pending !== undefined ? <>
              <span className={fields.label} role="alert">当前页有未保存的修改。</span>
              <Button size="sm" variant="outline" onClick={discard}>
                {pending === 'close' ? '放弃并关闭' : '放弃并翻页'}
              </Button>
              <Button size="sm" variant="primary" onClick={cancel}>继续编辑</Button>
            </> : <>
              {sheet && sheet.pages > 1 && <>
                <Button size="sm" disabled={locked || page === 1} onClick={previous}>上一页</Button>
                <span className={fields.hint}>{page} / {sheet.pages}</span>
                <Button size="sm" disabled={locked || page === sheet.pages} onClick={next}>下一页</Button>
              </>}
              {saving || error ? <SourceBalloonFeedback saving={saving} error={error} page={undefined} retry={undefined}
              /> : sheet.overrides?.length && !placing && !invalid ? <>
                <span role="alert" className={fields.invalid}>手改尺寸冲突 {sheet.overrides.length} 处，请修正原图后再导出。</span>
                {!details && <span className="halv-flange-toggle"><Button size="sm" onClick={toggle}>查看差异</Button></span>}
                {notice && <span role="status" className={fields.hint}>{notice}</span>}
              </> : target !== undefined && !placing && !invalid ? <>
                <span role="status" className={fields.invalid}>{conflicts.length} 个气泡存在遮挡、重叠或越界，请调整位置。</span>
                <Button size="sm" variant="outline" onClick={locate}>定位气泡 {layout?.rows[target]?.number}</Button>
              </> : <span role="status" className={fields.hint}>
                {placing ? (placing === 'add' ? '点选原图上的尺寸位置' : '点选编号的新位置') :
                  invalid ? '请填写尺寸读数' : notice ?? (dirty ? '有未保存的修改' : review.hint)}
              </span>}
              {sheet?.method === 'scan' && !sheet.scan && !locked && !dirty && !placing &&
                <Button size="sm" onClick={reload}>重新识别</Button>}
            </>}
          </div>
        </footer>}
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}
