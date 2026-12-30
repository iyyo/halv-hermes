/** Page-level identification for the original drawings. */
import { useCallback, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import type { PrecisionReview } from '../cad-precision-contract.ts'
import { comparePage } from '../cad-precision-pair.ts'
import { location, PrecisionPreview } from './cad-precision-preview.tsx'
import { RestoreSelect } from './cad-restore-review-controls.tsx'
import { sourceFormat } from './cad-precision-source.ts'

/** Keep different versions of identically named attachments distinguishable. */
export function drawingChoices(reviews: PrecisionReview[]) {
  const names = reviews.map(item => item.name)
  return reviews.map(({ jobId: value, name }) => ({
    value, label: names.indexOf(name) === names.lastIndexOf(name) ? name : name + ' · ' + value.slice(0, 8),
  }))
}

const messages = {
  incomplete: ['图号或版次读取不完整，PDF 仅可预览', 'Incomplete title data. Preview only.'],
  match: ['图号、版次相符，请核对视图和特性位置', 'Number and revision match. Verify the view and feature.'],
  missing: ['图号、版次和视图需核对。PDF 选择仅留档，待补齐图号和版次。',
    'Check number, revision and view. PDF selections stay pending until both titles are available.'],
  ambiguous: ['有多个图号或版次，PDF 仅可预览', 'Ambiguous number or revision. Preview only.'],
  mismatch: ['图号或版次不一致，PDF 仅可预览', 'Different number or revision. Preview only.'],
}

function describe(labels: { field: string; value: string; handle?: string }[], zh: boolean) {
  const entries = labels.map((item) => {
    const name = item.field === 'number' ? (zh ? '图号' : 'No.') : (zh ? '版次' : 'Rev.')
    return name + ' ' + item.value + (item.handle ? ' (' + item.handle + ')' : '')
  })
  return [...new Set(entries)].join(' · ') || (zh ? '未识别图号和版次' : 'No number or revision found')
}

type Props = { sessionId: string; review: PrecisionReview; zh: boolean }

function PageSummary({ review, zh, page, hasText = true, showPage = false }: Pick<Props, 'review' | 'zh'> & {
  page: number
  hasText?: boolean | undefined
  showPage?: boolean
}) {
  const titles = review.titleEvidence
  const status = hasText ? comparePage(titles, page) : 'missing'
  const labels = titles?.pdf.filter(label => label.page === page) ?? []
  return <div className="halv-restore-toolbar" role="status">
    <StateDot state={status === 'match' ? 'done' : 'warning'} />
    <span className={fields.label}>
      {showPage && (zh ? `PDF 第 ${page} 页 · ` : `PDF p. ${page} · `)}
      {hasText ? describe(labels, zh)
        : (zh ? '本页未提取到文字，请对照原页核对图签。' : 'No text extracted. Check the title block on this page.')}
    </span>
    {hasText && <span className={fields.hint}>{status === 'missing' && !review.rows.length
      ? (zh ? '图号或版次缺失，请对照原页核对图签。' : 'Missing number or revision. Check the original title block.')
      : messages[status][zh ? 0 : 1]}</span>}
  </div>
}

function PageTitles({ sessionId, review, zh, pages }: Props & { pages: boolean[] | undefined }) {
  const [page, setPage] = useState('1')
  const [open, setOpen] = useState(false)
  const toggle = useCallback(() => { setOpen(previous => !previous) }, [])
  const titles = review.titleEvidence
  const format = sourceFormat(review.name)
  const number = Number(page)
  const choices = pages?.map((_, i) => ({
    label: zh ? `PDF 第 ${i + 1} 页` : `PDF page ${i + 1}`, value: String(i + 1),
  }))
  return <div className={fields.field}>
    <span className={fields.label}>{format} · {describe(titles?.dwg ?? [], zh)}</span>
    {pages && choices && <>
      {review.rows.length > 0 && pages.length > 1
        ? pages.map((hasText, i) => <PageSummary key={i + 1} review={review} zh={zh} page={i + 1} hasText={hasText} showPage />)
        : <PageSummary review={review} zh={zh} page={number} hasText={pages[number - 1]} />}
      <div className="halv-restore-toolbar">
        {pages.length > 1 ? <RestoreSelect label={zh ? 'PDF 页码' : 'PDF page'} value={page}
          choices={choices} onChange={setPage} /> : <span className={fields.label}>{choices[0]?.label}</span>}
        <Button size="sm" aria-expanded={open} onClick={toggle}>
          {open ? (zh ? '收起 PDF' : 'Hide PDF') : (zh ? '对照 PDF' : 'Compare PDF')}
        </Button>
      </div>
      {open && <PrecisionPreview sessionId={sessionId} jobId={review.jobId} zh={zh} focus={location({ page: number })} />}
    </>}
    {review.flangeScale && (pages ? <span className={fields.hint}>{zh
      ? `换算值仅依据 ${format}，供比对使用。` : `Conversions use the ${format} only, for comparison.`}</span>
      : <span className={fields.hint}>{zh
        ? `仅依据 ${format}，待核对原图版次和 PDF。换算值仅供比对。`
        : `Based on the ${format} only. Verify the original drawing revision and PDF. Converted values are for comparison only.`}</span>)}
  </div>
}

/** Older reviews only identify the PDF pages referenced by dimension candidates. */
export function PrecisionTitles({ sessionId, review, zh }: Props) {
  const titles = review.titleEvidence
  const pageText = titles?.pdfPageText ?? review.flangeScale?.pdfPageText
  if (pageText || review.flangeScale) {
    return <PageTitles key={`${review.jobId}:${pageText?.length ?? 0}`} sessionId={sessionId} review={review} zh={zh} pages={pageText} />
  }
  const pages = new Set<number>()
  for (const row of review.rows) {
    for (const option of row.options) if (option.page) pages.add(option.page)
  }
  if (!pages.size && !titles?.dwg.length) return null
  return <div className="halv-restore-field">
    <p className={fields.label}>{sourceFormat(review.name)} · {describe(titles?.dwg ?? [], zh)}</p>
    {[...pages].sort((a, b) => a - b).map(page =>
      <PageSummary key={page} review={review} zh={zh} page={page} showPage />)}
  </div>
}
