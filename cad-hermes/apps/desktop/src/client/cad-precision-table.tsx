import { useCallback, useMemo, useState, type MouseEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import type { PrecisionReview } from '../cad-precision-contract.ts'
import { location, PrecisionPreview, textLocation } from './cad-precision-preview.tsx'
import { CadDisclosure } from './cad-restore-review-controls.tsx'
import { restoreReviewCopy } from './cad-restore-review-copy.ts'

type Props = { sessionId: string; review: PrecisionReview; zh: boolean }
type Table = NonNullable<PrecisionReview['tableEvidence']>

/** Show the printed values independently of any hole pattern found in the drawing. */
export function PrecisionTable({ sessionId, review, zh }: Props) {
  if (review.tableAmbiguous) return <span className={fields.hint} role="status">
    {zh ? 'PDF 中有多张尺寸表，请选取对应图页重新读图。'
      : 'The PDF contains multiple dimension tables. Select the corresponding page and read the drawing again.'}
  </span>
  const table = review.tableEvidence
  if (!table) return null
  return <TableValues sessionId={sessionId} jobId={review.jobId} table={table} zh={zh} />
}

function TableValues({ sessionId, jobId, table, zh }: {
  sessionId: string
  jobId: string
  table: Table
  zh: boolean
}) {
  const [selected, setSelected] = useState<string>()
  const toggle = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    const name = event.currentTarget.value
    setSelected(current => current === name ? undefined : name)
  }, [])
  const { page } = table
  const cells = [...table.fields, { name: 'Z-d', ...table.holePattern }]
  const active = cells.find(cell => cell.name === selected)
  const originRatio = active?.originRatio
  const bboxRatio = active?.bboxRatio
  const focus = useMemo(() => {
    if (!bboxRatio) return originRatio ? location({ page, originRatio }) : undefined
    return textLocation(page, bboxRatio)
  }, [page, bboxRatio, originRatio])

  const title = zh ? `PDF 尺寸表 · 第 ${page} 页` : `PDF dimension table · Page ${page}`
  const { locate } = restoreReviewCopy(zh)
  return <CadDisclosure title={title} bodyClassName="halv-restore-body">
    <div className="halv-restore-toolbar" role="group" aria-label={title}>
      {cells.map(({ name, text, originRatio, bboxRatio }) => {
        const label = `${name} ${text}`
        if (!bboxRatio && !originRatio) return <span key={name} className={fields.label}>{label}</span>
        const pressed = name === selected
        return <Button key={name} size="sm" variant={pressed ? 'primary' : 'outline'}
          value={name} aria-label={locate + ' · ' + label} aria-pressed={pressed} onClick={toggle}>{label}</Button>
      })}
    </div>
    <span className={fields.hint}>{zh ? `单位 ${table.units} · 请另行核对图面孔组。`
      : `Units ${table.units} · Verify the hole pattern separately on the drawing.`}</span>
    {active && focus && <PrecisionPreview sessionId={sessionId} jobId={jobId} zh={zh}
      focus={focus} description={`${active.name} ${active.text}`} initialZoom={2.5} />}
  </CadDisclosure>
}
