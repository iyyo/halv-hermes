import { useCallback } from 'react'
import { Dialog } from '@animate-ui/react/primitives/base-ui/dialog'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { sameReading, sourceNumber, type SourceMark, type SourcePage } from '../cad-source-balloon-contract.ts'
import { ReadingComparison } from './cad-source-reading-comparison.tsx'

type Props = {
  sheet: SourcePage
  selected: number
  select: (index: number) => void
  edit: (marks: SourceMark[]) => void
}

type PairProps = Props & {
  current: SourceMark
  other: SourceMark
  index: number
  linked: boolean
}

function ReadingPair({ sheet, current, other, index, linked, selected, edit, select }: PairProps) {
  const { marks } = sheet
  const primary = sourceNumber(current, selected)
  const number = sourceNumber(other, index)
  const action = linked ? `拆分 ${number}` : `将 ${number} 并入 ${primary}`
  const locate = useCallback(() => { select(index) }, [index, select])
  const apply = useCallback(() => {
    if (linked) {
      const remaining = current.references?.filter(ref => ref !== other)
      const retained = { ...current, references: remaining?.length ? remaining : undefined }
      const next = marks.map(mark => mark === current ? retained : mark)
      next.push(other)
      next.sort((left, right) => (left.serial ?? 0) - (right.serial ?? 0))
      edit(next)
      select(next.indexOf(other))
      return
    }
    if (other.inspection || other.references?.length) return
    const { x, y, text, original, checked, center } = other
    const reference = { x, y, text, original, checked, center, serial: other.serial ?? index + 1 }
    const references = [...(current.references ?? []), reference]
    const retained = { ...current, checked: Boolean(current.inspection), references }
    const next = marks.filter(mark => mark !== other).map(mark => mark === current ? retained : mark)
    edit(next)
    select(next.indexOf(retained))
  }, [current, other, index, linked, marks, edit, select])
  return <div className="halv-restore-toolbar">
    {linked ? <span className={fields.hint}>已合并 {number}　{other.text}</span> :
      <Button size="sm" variant="outline" onClick={locate}>定位 {number} · {other.text}</Button>}
    <Dialog.Root>
      <Dialog.Trigger render={<Button size="sm" variant="outline" />} aria-label={`对照原图 ${primary} 和 ${number}`}>
        对照
      </Dialog.Trigger>
      <Dialog.Portal>
        <ReadingComparison sheet={sheet} current={current} primary={primary} other={other} number={number}
          linked={linked} action={action} apply={apply} />
      </Dialog.Portal>
    </Dialog.Root>
    {other.inspection ? <span className={fields.hint}>{number} 已关联测点</span> :
      <Button size="sm" onClick={apply}>{action}</Button>}
  </div>
}

/** Equal readings may describe distinct features. Only link them after a manual review. */
export function ReadingLinks(props: Props) {
  const { sheet, selected } = props
  const current = sheet.marks[selected]
  if (!current) return null
  const candidates = sheet.marks.flatMap((other, index) => {
    if (other === current || other.references?.length || !sameReading(other.text, current.text)) return []
    return [{ other, index, linked: false }]
  })
  const references = (current.references ?? []).map(other => ({ other, index: other.serial - 1, linked: true }))
  if (!references.length && !candidates.length) return null
  return <>
    {candidates.length > 0 && <p className={fields.hint}>读数相同，核实为同一特性后可合并。</p>}
    <div className="halv-restore-preview-viewport">
      {[...references, ...candidates].map(pair => <ReadingPair key={sourceNumber(pair.other, pair.index)}
        {...props} {...pair} current={current} />)}
    </div>
  </>
}
