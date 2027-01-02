/** Keep PDF matches separate from the saved decisions for this section. */
import { Fragment, useCallback, useMemo, useState, type ComponentProps, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import type { PrecisionReview } from '../cad-precision-contract.ts'
import { CadDisclosure } from './cad-restore-review-controls.tsx'
import { PrecisionPreview, regionLocation } from './cad-precision-preview.tsx'
import { SectionBindingRow, SectionRegionRow, type SectionBindingEdit, type SectionRegionEdit } from './cad-precision-connection-candidates.tsx'

type Geometry = NonNullable<PrecisionReview['connectionGeometry']>
type Props = {
  sessionId: string
  jobId: string
  section: NonNullable<Geometry['pdfSectionEvidence']>
  lines: Pick<ComponentProps<typeof SectionBindingRow>, 'binding' | 'decision'>[]
  regions: Pick<ComponentProps<typeof SectionRegionRow>, 'region' | 'binding' | 'decision'>[]
  regionPending: number
  regionUnmatched: number
  disabled: boolean
  save: (edit: SectionBindingEdit | SectionRegionEdit) => Promise<boolean>
  zh: boolean
}

type Binding = Props['lines'][number]['binding'] | Props['regions'][number]['binding']

function LocatedCheck({ sessionId, jobId, page, ratio, description, rowKey, open, toggle, disabled, zh, children }:
  Pick<Props, 'sessionId' | 'jobId' | 'disabled' | 'zh'> & {
    page: number
    ratio: [number, number, number, number]
    description: string
    rowKey: string
    open: boolean
    toggle: (key: string) => void
    children: ReactNode
  }) {
  const onClick = useCallback(() => { toggle(rowKey) }, [rowKey, toggle])
  const focus = useMemo(() => open ? regionLocation(page, ratio) : undefined, [open, page, ratio])
  const label = open ? (zh ? '收起原图位置' : 'Hide source location') : (zh ? '查看原图位置' : 'View source location')
  return <>
    <div className="halv-restore-toolbar">
      {children}
      <Button size="sm" variant="outline" aria-label={label + ' · ' + description}
        aria-expanded={open} disabled={disabled} onClick={onClick}>{label}</Button>
    </div>
    {focus && <PrecisionPreview sessionId={sessionId} jobId={jobId} zh={zh} focus={focus} description={description}
      initialZoom={Math.max(ratio[2] - ratio[0], ratio[3] - ratio[1]) < 0.15 ? 2.5 : 1} />}
  </>
}

/** Retain the expanded review for older records without a located section. */
export function SectionChecks({ sessionId, jobId, section, lines, regions, regionPending, regionUnmatched, disabled, save, zh }: Props) {
  const [active, setActive] = useState<string>()
  const toggle = useCallback((key: string) => { setActive(current => current === key ? undefined : key) }, [])
  function renderCheck(kind: 'line' | 'region', id: string, binding: Binding, row: ReactNode) {
    const key = JSON.stringify([kind, id, binding?.evidenceFingerprint])
    if (binding?.status !== 'matched' || binding.candidateIndices.length !== 1 || !binding.previewBounds) {
      return <Fragment key={key}>{row}</Fragment>
    }
    const label = kind === 'line' ? (zh ? '剖视线' : 'Section line') : (zh ? '剖面区域' : 'Section region')
    return <LocatedCheck key={key} rowKey={key} open={active === key} toggle={toggle}
      sessionId={sessionId} jobId={jobId} page={section.page} ratio={binding.previewBounds}
      description={label + ' ' + id} disabled={disabled} zh={zh}>{row}</LocatedCheck>
  }
  const lineRows = lines.map(item => renderCheck('line', item.binding.handle, item.binding,
    <SectionBindingRow {...item} disabled={disabled} save={save} zh={zh} />))
  const regionRows = regions.map(item => renderCheck('region', item.region.id, item.binding,
    <SectionRegionRow {...item} disabled={disabled} save={save} zh={zh} />))
  const items = section.previewBounds ? [...lines, ...regions] : lines
  const confirmed = items.filter(item => item.decision?.status === 'accepted').length
  const rejected = items.filter(item => item.decision?.status === 'rejected').length
  const reviewed = confirmed + rejected
  const pending = items.length - reviewed
  const progress = <div className="halv-restore-toolbar" role="status">
    <span className={fields.hint}>{section.previewBounds
      ? `${zh ? '人工核对' : 'Reviewed'} ${reviewed}/${items.length}`
      : (zh ? '逐段确认' : 'Segment decisions')}</span>
    <span className={fields.hint}>{zh ? '已确认' : 'Confirmed'} {confirmed}</span>
    <span className={fields.hint}>{zh ? '已拒绝' : 'Rejected'} {rejected}</span>
    <span className={fields.hint}>{zh ? '待核对' : 'Pending'} {pending}</span>
  </div>
  if (!section.previewBounds) return <>
    {progress}
    {lineRows}
    {regions.length > 0 && <div className="halv-restore-toolbar" role="status">
      <StateDot state={disabled ? 'ongoing' : regionUnmatched ? 'error' : regionPending ? 'warning' : 'done'} />
      <span className={fields.hint}>{zh ? '闭合剖面区域' : 'Closed section regions'}</span>
      <span className={fields.hint}>{zh ? '已识别' : 'Detected'} {regions.length}</span>
      <span className={regionUnmatched ? fields.invalid : fields.hint}>
        {disabled ? (zh ? '当前审阅正在处理' : 'Review processing')
          : regionUnmatched ? (zh ? `未匹配 ${regionUnmatched} 个` : `${regionUnmatched} unmatched`)
            : regionPending ? (zh ? `待核对 ${regionPending} 个` : `${regionPending} pending`) : (zh ? '已核对' : 'Reviewed')}
      </span>
    </div>}
    {regionRows}
  </>
  const matchedLines = lines.filter(item => item.binding.status === 'matched').length
  const matchedRegions = regions.filter(item => item.binding?.status === 'matched').length
  const unmatched = regionUnmatched + lines.filter(item => item.binding.status === 'unmatched').length
  return <>
    <div className="halv-restore-toolbar" role="status">
      <StateDot state={disabled ? 'ongoing' : unmatched ? 'error' : pending || rejected ? 'warning' : 'done'} />
      <span className={fields.label}>{zh ? `PDF 第 ${section.page} 页 · 剖面` : `PDF p. ${section.page} · Section`}</span>
      <span className={fields.hint}>{zh ? '剖视线匹配' : 'Lines matched'} {matchedLines}/{lines.length}</span>
      <span className={fields.hint}>{zh ? '区域匹配' : 'Regions matched'} {matchedRegions}/{regions.length}</span>
    </div>
    {progress}
    {lines.length > 0 && <CadDisclosure title={zh ? '逐条核对剖视线' : 'Review section lines'} bodyClassName="halv-restore-body">
      {lineRows}
    </CadDisclosure>}
    {regions.length > 0 && <CadDisclosure title={zh ? '逐个核对区域' : 'Review section regions'} bodyClassName="halv-restore-body">
      {regionRows}
    </CadDisclosure>}
  </>
}
