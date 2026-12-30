/** 生成作业表前，按本版气泡草稿核对编号和测点。 */
import { Fragment, memo, useCallback, useState, type MouseEventHandler } from 'react'
import { Dialog } from '@animate-ui/react/primitives/base-ui/dialog'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { Tag, type TagTone } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Tag.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import type { BalloonCandidate, BalloonLine } from '../cad-balloon-contract.ts'

const pageSize = 8
const copy = {
  added: '新增', recheck: '待复验', retired: '已停用', excluded: '不计入本表',
  previous: '上一页', next: '下一页', locate: '定位', balloon: '气泡',
  summary: '本次导出', hint: '按最新实测留档，复核结论另行确认。',
  counts: (balloons: number, points: number) => `${balloons} 个气泡 · ${points} 个测点`,
}

function counts(rows: BalloonCandidate[]) {
  return copy.counts(rows.length, rows.reduce((total, row) => total + row.positions.length, 0))
}

function numberOf(row: Pick<BalloonLine, 'number'>) {
  return String(row.number).padStart(2, '0')
}

type Controls = {
  disabled: boolean
  onSelect?: MouseEventHandler<HTMLButtonElement> | undefined
}

type GroupProps = Controls & {
  label: string
  tone: TagTone
  rows: Pick<BalloonLine, 'key' | 'number'>[]
  summary: string
}

function RevisionGroup({ label, tone, rows, summary, disabled, onSelect }: GroupProps) {
  const [page, setPage] = useState(0)
  const pages = Math.ceil(rows.length / pageSize)
  const previous = useCallback(() => { setPage(value => value - 1) }, [])
  const next = useCallback(() => { setPage(value => value + 1) }, [])
  const visible = rows.slice(page * pageSize, (page + 1) * pageSize)
  return <section aria-label={label + copy.balloon}>
    <div className={fields.head}>
      <Tag tone={tone}>{label}</Tag>
      <span className={fields.label}>{summary}</span>
      {pages > 1 && <>
        <Button size="sm" aria-label={label + copy.previous} disabled={disabled || !page}
          onClick={previous}>{copy.previous}</Button>
        <span className={fields.hint} aria-live="polite">{page + 1} / {pages}</span>
        <Button size="sm" aria-label={label + copy.next} disabled={disabled || page + 1 >= pages}
          onClick={next}>{copy.next}</Button>
      </>}
    </div>
    {onSelect ? visible.map(row => <Fragment key={row.key}>
      <Dialog.Close render={<Button size="sm" variant="outline" />} disabled={disabled} value={row.key}
        aria-label={copy.locate + label + copy.balloon + ' ' + numberOf(row)} onClick={onSelect}>
        {numberOf(row)}
      </Dialog.Close>{' '}
    </Fragment>) : <span className={fields.label}>{visible.map(numberOf).join('、')}</span>}
  </section>
}

type Props = Controls & { candidates: BalloonCandidate[]; retired: BalloonLine[] }

/** @param props 仅当前表单使用的活动气泡、停用号及回图操作。 */
export const ReportRevision = memo(function ReportRevision({ candidates, retired, disabled, onSelect }: Props) {
  const added = candidates.filter(row => row.change === 'new')
  const recheck = candidates.filter(row => row.change === 'recheck')
  return <div className={fields.field}>
    <span className={fields.label}>{copy.summary} · {counts(candidates)}</span>
    {added.length > 0 && <RevisionGroup label={copy.added} tone="info" rows={added}
      summary={counts(added)} disabled={disabled} onSelect={onSelect} />}
    {recheck.length > 0 && <RevisionGroup label={copy.recheck} tone="warning" rows={recheck}
      summary={counts(recheck)} disabled={disabled} onSelect={onSelect} />}
    {retired.length > 0 && <RevisionGroup label={copy.retired} tone="neutral" rows={retired}
      summary={`${retired.length} 个气泡 · ${copy.excluded}`} disabled={disabled} />}
    <p className={fields.hint}>{copy.hint}</p>
  </div>
})
