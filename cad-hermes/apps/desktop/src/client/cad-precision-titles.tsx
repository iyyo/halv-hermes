/** Page-level identification for the original drawings. */
import { useCallback, useMemo, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import type { PrecisionReview } from '../cad-precision-contract.ts'
import { comparePage } from '../cad-precision-pair.ts'
import { PrecisionPreview, regionLocation } from './cad-precision-preview.tsx'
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

function textlessPage(review: PrecisionReview, page: number, zh: boolean) {
  const hasOutline = review.rows.some(row => row.options.some(option => option.page === page && option.outline))
  if (hasOutline) return zh
    ? '本页未提取到文字层内容，轮廓读数仅可定位。请对照原页核对图签。'
    : 'No text extracted from the text layer. Outline readings are for location only. Check the original title block.'
  return zh ? '本页未提取到文字，请对照原页核对图签。' : 'No text extracted. Check the title block on this page.'
}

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
      {hasText ? describe(labels, zh) : textlessPage(review, page, zh)}
    </span>
    {hasText && <span className={fields.hint}>{status === 'missing' && !review.rows.length
      ? (zh ? '图号或版次缺失，请对照原页核对图签。' : 'Missing number or revision. Check the original title block.')
      : messages[status][zh ? 0 : 1]}</span>}
  </div>
}

function PageTitles({ sessionId, review, zh, pages, endPage }: Props & {
  pages: boolean[] | undefined
  endPage: number | undefined
}) {
  const [page, setPage] = useState(String(endPage ?? 1))
  const [showProfile, setShowProfile] = useState(false)
  const tablePage = review.tableEvidence?.page
  const [open, setOpen] = useState(false)
  const toggle = useCallback(() => { setOpen(previous => !previous) }, [])
  const titles = review.titleEvidence
  const format = sourceFormat(review.name)
  const number = Number(page)
  const candidate = review.connectionGeometry?.sectionHint
  const section = candidate && endPage && candidate.page !== endPage && pages?.[candidate.page - 1] !== undefined
    ? candidate : undefined
  const evidence = review.connectionGeometry?.pdfSectionEvidence
  const profile = endPage && evidence?.page === endPage ? evidence.previewBounds : undefined
  const onSection = number === section?.page
  const onProfile = number === endPage && showProfile && !!profile
  const boundsRatio = onSection ? section.boundsRatio : onProfile ? profile :
    number === endPage ? review.connectionGeometry?.pageAnchor?.boundsRatio : undefined
  const selectPage = useCallback((value: string) => {
    setShowProfile(false)
    setPage(value)
  }, [])
  const showEnd = useCallback(() => {
    selectPage(String(endPage))
    setOpen(true)
  }, [selectPage, endPage])
  const showSection = useCallback(() => {
    selectPage(String(section?.page))
    setOpen(true)
  }, [selectPage, section?.page])
  const locateProfile = useCallback(() => {
    setPage(String(endPage))
    setShowProfile(true)
    setOpen(true)
  }, [endPage])
  const focus = useMemo(() => regionLocation(number, boundsRatio), [boundsRatio, number])
  const choices = pages?.map((_, i) => ({
    label: zh ? `PDF 第 ${i + 1} 页` : `PDF page ${i + 1}`, value: String(i + 1),
  }))
  return <div className={fields.field}>
    <span className={fields.label}>{format} · {describe(titles?.dwg ?? [], zh)}</span>
    {pages && choices && <>
      {review.rows.length > 0 && pages.length > 1
        ? pages.map((hasText, i) => <PageSummary key={i + 1} review={review} zh={zh} page={i + 1} hasText={hasText} showPage />)
        : <PageSummary review={review} zh={zh} page={number} hasText={pages[number - 1]} />}
      {endPage && pages.length > 1 && <span className={fields.hint}>
        {zh ? `连接端在第 ${endPage} 页` : `Connection end on page ${endPage}`}
        {tablePage && tablePage !== endPage && pages[tablePage - 1] !== undefined &&
          (zh ? `，尺寸表在第 ${tablePage} 页` : `, dimension table on page ${tablePage}`)}
      </span>}
      <div className="halv-restore-toolbar">
        {pages.length > 1 ? <RestoreSelect label={zh ? 'PDF 页码' : 'PDF page'} value={page}
          choices={choices} onChange={selectPage} /> : <span className={fields.label}>{choices[0]?.label}</span>}
        <Button size="sm" aria-expanded={open} onClick={toggle}>
          {open ? (zh ? '收起 PDF' : 'Hide PDF') : (zh ? '对照 PDF' : 'Compare PDF')}
        </Button>
        {(onProfile || onSection) && <Button size="sm" onClick={showEnd}>
          {zh ? '查看连接端' : 'Show connection end'}
        </Button>}
        {profile && !onProfile && <Button size="sm" onClick={locateProfile}>
          {zh ? '查看侧视轮廓' : 'Show side profile'}
        </Button>}
        {section && !onSection && <Button size="sm" onClick={showSection}>
          {zh ? '查看剖面候选' : 'Show section candidate'}
        </Button>}
      </div>
      {open && onSection && <span className={fields.hint}>{zh
        ? `框内检测到 ${section.strokeCount} 条斜线，剖面归属待核对。`
        : `${section.strokeCount} hatch strokes detected. Verify the section on this sheet.`}</span>}
      {open && <PrecisionPreview sessionId={sessionId} jobId={review.jobId} zh={zh} focus={focus}
        description={onSection ? (zh ? '剖面候选' : 'Section candidate')
          : onProfile ? (zh ? '侧视轮廓' : 'Side profile')
            : boundsRatio ? (zh ? '连接端' : 'Connection end') : undefined} />}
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
    const anchor = review.connectionGeometry?.pageAnchor
    const endPage = anchor?.method === 'vector-hole-pattern' && pageText?.[anchor.page - 1] !== undefined
      ? anchor.page : undefined
    return <PageTitles key={`${review.jobId}:${pageText?.length ?? 0}:${endPage ?? 0}`} sessionId={sessionId}
      review={review} zh={zh} pages={pageText} endPage={endPage} />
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
