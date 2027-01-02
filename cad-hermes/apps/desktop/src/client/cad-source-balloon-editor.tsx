import { useCallback, useId, useLayoutEffect, useRef, type ChangeEvent, type MouseEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Tag.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import menu from '@deepseek-ai/dsh-client-ui-primitives/src/client/Menu.module.css'
import { issuedNumber, sourceNumber, type SourceMark, type SourcePage } from '../cad-source-balloon-contract.ts'
import { sourcePointCount, type SourceInspection } from '../cad-source-inspection.ts'
import { SourceInspectionDialog } from './cad-source-inspection-dialog.tsx'
import { SourceLocationDialog } from './cad-source-location-dialog.tsx'
import { positionGroupForMark } from './cad-source-location-state.ts'
import { ReadingLinks } from './cad-source-reading-links.tsx'
import { SourceAssemblyDialog } from './cad-source-assembly.tsx'

export type Placement = 'add' | 'move' | undefined
type Props = {
  sheet: SourcePage
  methodLabel: string
  conflicts: readonly number[]
  selected: number
  select: (index: number) => void
  edit: (marks: SourceMark[]) => void
  placing: Placement
  start: (mode: Placement) => void
}

function OverrideList({ sheet, select }: Pick<Props, 'sheet' | 'select'>) {
  const locate = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    select(Number(event.currentTarget.value))
  }, [select])
  if (!sheet.overrides?.length) return null
  return <div className="halv-restore-preview-viewport">
    {sheet.overrides.map(({ handle, x, y, shown, expected }) => {
      const match = (row: SourceMark) => row.x === x && row.y === y
      const index = sheet.marks.findIndex(row => match(row) || row.references?.some(match))
      const mark = sheet.marks[index]
      return <div key={`${handle}-${x}-${y}`} className="halv-restore-toolbar">
        <span className={fields.invalid}>{handle} · 标注 {shown}，几何 {expected}</span>
        {mark && <Button size="sm" variant="outline" value={index} onClick={locate}>
          定位气泡 {sourceNumber(mark, index)}
        </Button>}
      </div>
    })}
  </div>
}

export function SourceBalloonEditor({ sheet, methodLabel, conflicts, selected, select, edit, start, placing }: Props) {
  const { marks, method, incomplete } = sheet
  const current = marks[selected]
  const position = current && positionGroupForMark(current, sheet.positionGroups)
  const grouped = Boolean(current?.references?.length)
  const bound = Boolean(current?.inspection)
  const points = sourcePointCount(marks)
  const readingId = useId()
  const count = marks.reduce((sum, mark) => sum + 1 + (mark.references?.length ?? 0), 0)
  const list = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    if (marks[selected]?.text === '') input.current?.focus()
    const viewport = list.current
    const active = viewport?.querySelector('[aria-pressed="true"]')
    const panel = viewport?.closest('aside')
    if (!viewport || !panel || typeof active?.scrollIntoView !== 'function') return
    const reveal = () => {
      if (!panel.clientHeight) return
      const clipped = active.getBoundingClientRect().bottom - panel.getBoundingClientRect().bottom
      if (clipped > 0) viewport.scrollTop += Math.ceil(clipped)
      active.scrollIntoView({ block: 'nearest' })
      input.current?.closest('.halv-restore-field')?.scrollIntoView({ block: 'nearest' })
    }
    reveal()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(reveal)
    observer.observe(panel)
    return () => { observer.disconnect() }
  }, [selected, marks.length])
  const change = useCallback((values: Partial<SourceMark>) => {
    edit(marks.map((mark, index) => index === selected ? { ...mark, ...values } : mark))
  }, [edit, marks, selected])
  const inspect = useCallback((inspection: SourceInspection | undefined) => {
    change({ inspection, checked: true })
    start(undefined)
  }, [change, start])
  const remove = useCallback(() => {
    edit(marks.filter((_, index) => index !== selected))
    select(Math.max(0, Math.min(selected, marks.length - 2)))
  }, [edit, marks, selected, select])
  const toggleAdd = useCallback(() => { start(placing === 'add' ? undefined : 'add') }, [placing, start])
  const recover = useCallback(() => {
    if (sheet.suggestions?.length) edit([...marks, ...sheet.suggestions])
  }, [edit, marks, sheet.suggestions])
  const toggleMove = useCallback(() => { start(placing === 'move' ? undefined : 'move') }, [placing, start])
  const unlock = useCallback(() => {
    change({ center: undefined })
    start(undefined)
  }, [change, start])
  const check = useCallback(() => { if (current) change({ checked: !current.checked }) }, [change, current])
  const update = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    change({ text: event.currentTarget.value, checked: false })
  }, [change])
  const choose = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    select(Number(event.currentTarget.dataset.index))
  }, [select])
  return <div className="halv-restore-body">
    <div className={fields.head}>
      <span className={fields.label}>尺寸清单 · {marks.length}</span>
      <Button size="sm" variant="outline" disabled={count >= 200 || issuedNumber(marks, sheet.lastNumber) >= 9999}
        onClick={toggleAdd}>{placing === 'add' ? '取消补标' : '手动补标'}</Button>
    </div>
    <div className="halv-restore-toolbar">
      <span className={fields.hint}>{methodLabel} · 已核对 {marks.filter(item => item.checked).length} 项
        {points > 0 && ` · ${points} 个测点`}</span>
      <SourceAssemblyDialog sheet={sheet} />
    </div>
    {incomplete && <p className={fields.invalid}>仅提取到部分尺寸，请对照原图补标。</p>}
    {Boolean(sheet.suggestions?.length) && <Button size="sm" variant="outline" disabled={Boolean(placing)} onClick={recover}>
      补入 {sheet.suggestions?.length} 项识别尺寸
    </Button>}
    <OverrideList sheet={sheet} select={select} />
    {current ? <>
      <div className="halv-restore-field">
        <div className={fields.head}>
          <label htmlFor={readingId} className={fields.label}>气泡 {sourceNumber(current, selected)} · 尺寸读数</label>
          <SourceInspectionDialog key={sourceNumber(current, selected)} mark={current} page={sheet.page} position={position}
            number={sourceNumber(current, selected)} otherPoints={points - (current.inspection?.count ?? 0)} onApply={inspect} />
        </div>
        <Input id={readingId} ref={input} readOnly={grouped || bound} maxLength={160} value={current.text} placeholder="填写尺寸名称与原图读数"
          onChange={update} />
      </div>
      {current.original && current.original !== current.text && <p className={fields.hint}>
        {method === 'scan' ? '识别读数' : '原读数'}　{current.original}</p>}
      <div className="halv-restore-toolbar">
        <Button size="sm" variant={current.checked ? 'outline' : 'primary'} disabled={bound || !current.text.trim()}
          onClick={check}>{current.checked ? '撤销核对' : '核对读数'}</Button>
        <Button size="sm" variant="outline" onClick={toggleMove}>
          {placing === 'move' ? '取消移动' : '移动编号'}
        </Button>
        <Button size="sm" disabled={grouped || bound} onClick={remove}>移除</Button>
        {current.center && <Button size="sm" onClick={unlock}>恢复自动位置</Button>}
      </div>
      {current.inspection ? <div className="halv-restore-preview">
        <div className={fields.head}>
          <span className={fields.label}>{current.inspection.name} · {current.inspection.unit}</span>
          <SourceLocationDialog key={sourceNumber(current, selected)} sheet={sheet} position={position}
            number={sourceNumber(current, selected)} text={current.text} plan={current.inspection} onApply={inspect} />
        </div>
        <span className={fields.hint}>编辑读数或移除前，请先在测点中解除关联。</span>
      </div> :
        grouped && <p className={fields.hint}>拆分关联标注后可修改读数或移除。</p>}
      <ReadingLinks sheet={sheet} selected={selected} select={select} edit={edit} />
      <div className="halv-restore-preview-viewport" ref={list}>
        {marks.map((row, index) => <Button key={sourceNumber(row, index)} aria-pressed={index === selected}
          className={index === selected ? `${menu.item} ${menu.selectedFill}` : menu.item} data-index={index} onClick={choose}>
          <span className={menu.itemLabel}>{sourceNumber(row, index)}　{row.text || '待填写'}</span>
          {conflicts.includes(index) && <Tag tone="warning">位置冲突</Tag>}
          <Tag tone={row.checked ? 'neutral' : 'warning'}>
            {row.inspection ? `${row.inspection.count} 个测点` : row.checked ? '已核对' : '待核对'}
          </Tag>
        </Button>)}
      </div>
    </> : <p className={fields.hint}>本页暂无可标注尺寸。选择「手动补标」，再点选图上的尺寸位置。</p>}
  </div>
}
