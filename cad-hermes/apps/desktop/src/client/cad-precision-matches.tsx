/** Individual projection decisions for the selected drawing. */
import { useCallback, useId, useMemo, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { detailId, projectionId, type PrecisionReview, type ViewDecision } from '../cad-precision-contract.ts'
import { sectionLabel } from '../cad-precision-inspection.ts'
import { CadDisclosure, RestoreSelect } from './cad-restore-review-controls.tsx'
import { restoreReviewCopy } from './cad-restore-review-copy.ts'
import { RestoreSourcePreview } from './cad-restore-source-preview.tsx'
import { location, PrecisionPreview } from './cad-precision-preview.tsx'
import { sourceFormat } from './cad-precision-source.ts'

/** Pending removes the stored decision for this projection. */
export type ProjectionEdit = { id: string; status: ViewDecision['status'] | 'pending' }
type Props = {
  sessionId: string
  review: PrecisionReview
  zh: boolean
  disabled: boolean
  save: (edit: ProjectionEdit) => Promise<boolean>
}
type Match = NonNullable<PrecisionReview['viewMatches']>[number]

function ProjectionSelect({ id, label, status, disabled, save, zh, isDetail }: Pick<Props, 'disabled' | 'save' | 'zh'> &
  ProjectionEdit & { label: string; isDetail?: boolean }) {
  const [pending, setPending] = useState<ProjectionEdit['status']>()
  const [failed, setFailed] = useState(false)
  const change = useCallback((next: ProjectionEdit['status']) => {
    if (disabled || pending || next === status) return
    setPending(next)
    setFailed(false)
    void save({ id, status: next }).then((accepted) => {
      setFailed(!accepted)
      setPending(undefined)
    })
  }, [disabled, id, pending, save, status])
  return <>
    <RestoreSelect<ProjectionEdit['status']> label={label} value={pending ?? status}
      disabled={disabled || Boolean(pending)} onChange={change} choices={[
        { value: 'pending', label: zh ? '待核对' : 'Pending' },
        { value: 'same', label: zh ? '同一特性' : 'Same feature' },
        { value: 'different', label: zh ? '不同特性' : 'Different features' },
      ]} />
    {failed && <span className={fields.invalid} role="alert">
      {zh ? (isDetail ? '详图' : '投影') + '核对保存失败，已恢复原选择。请刷新核对后重试。' :
        'Could not save this review. Previous selection restored. Refresh and retry.'}
    </span>}
  </>
}

function Candidate({ sessionId, review, zh, match, disabled, save, decisions }: Props & {
  match: Match
  decisions: ReadonlyMap<string, ViewDecision['status']>
}) {
  const [open, setOpen] = useState(false)
  const [dwgOpen, setDwgOpen] = useState(false)
  const dwgId = useId()
  const toggleDwg = useCallback(() => { setDwgOpen(value => !value) }, [])
  const format = sourceFormat(review.name)
  const dwgAction = dwgOpen ? (zh ? '收起对照' : 'Hide comparison') : (zh ? '对照 ' : 'Compare ') + format
  const previewId = useId()
  const toggle = useCallback(() => { setOpen(value => !value) }, [])
  const source = match.pdfLocation
  const focus = useMemo(() => source && location(source), [source])
  const sourcePath = [...match.insertPath, match.circleHandle].join('/')
  const modelSpace = match.projections.every(view => view.insertPath.join('/') === match.insertPath.join('/'))
  const pathLabel = (path: string[], direct?: boolean) => {
    if (!modelSpace && !direct) return (zh ? '图块路径 ' : 'Block path ') + path.join('/')
    const [record = '', handle] = path
    const outer = handle ? (zh ? ' · 外圆 ' : ' · Outer circle ') + handle : ''
    return (zh ? '模型空间句柄 ' : 'Model space handle ') + record + outer
  }
  const detail = match.detail
  const detailKey = detail && detailId(match, detail)
  const diameter = (zh ? '直径 ' : 'Diameter ') + String(Number(match.diameter.toPrecision(14))) + ' ' + review.units
  const circle = (zh ? '圆句柄 ' : 'Circle handle ') + match.circleHandle
  const label = source && (zh ? '定位 PDF 第 ' + String(source.page) + ' 页' : 'Locate PDF page ' + String(source.page))
  const action = open ? (zh ? '收起预览' : 'Hide preview') : label
  const description = source && [diameter, match.viewName, circle, source.dimensionId].join(' · ')
  return <div className={fields.field}>
    <div className={fields.head}>
      <span className={fields.label}>{diameter}</span>
      <div className="halv-restore-toolbar">
        <Button size="sm" variant="outline" onClick={toggleDwg} aria-controls={dwgId}
          aria-expanded={dwgOpen} aria-label={dwgAction + ' · ' + sourcePath}>{dwgAction}</Button>
        {source && <Button size="sm" variant="outline" onClick={toggle}
          aria-label={[action, description].join(' · ')} aria-expanded={open} aria-controls={previewId}>{action}</Button>}
      </div>
    </div>
    <div className="halv-restore-toolbar">
      <span className={fields.hint}>{zh ? '来源' : 'Source'} · {match.viewName}</span>
      {match.blockTransform && <span className={fields.hint}>
        {zh ? '图块' : 'Block'} {match.blockTransform.rotation}° · {match.blockTransform.scale}× · {zh
          ? '按块内原始直径核对' : 'Check the original block diameter'}
      </span>}
      <span className={fields.hint}>{pathLabel(match.insertPath, match.modelSpace)}</span>
      <span className={fields.hint}>{circle}</span>
      {source && <span className={fields.hint}>{zh ? '关联标注' : 'Dimension'} {source.dimensionId}</span>}
    </div>
    {match.projections.map((view) => {
      const id = projectionId(match, view)
      const section = view.section
      const path = view.insertPath.join('/')
      const edges = view.edgeHandles.map((handle, index) => {
        const segment = view.edgeSegments?.[index]
        return segment == null ? handle : handle + '#' + String(segment)
      })
      const selectLabel = (zh ? '核对投影 ' : 'Review projection ') + sourcePath + ' → ' + path
      return <div className="halv-restore-toolbar" key={id}>
        {section ? <>
          <span className={fields.hint}>{sectionLabel(section, zh)}</span>
          <span className={fields.hint}>{view.viewName} · {section.scale}×</span>
          <span className={fields.hint}>{zh ? '剖切线句柄' : 'Cut line handle'} {section.cutHandle}</span>
          {section.cutSegment !== undefined && <span className={fields.hint}>
            {zh ? `第 ${section.cutSegment} 段` : `Segment ${section.cutSegment}`}
          </span>}
          <span className={fields.hint}>{zh ? '标记句柄' : 'Marker handles'} {section.markerHandles.join(' / ')}</span>
          <span className={fields.hint}>{zh ? '标题句柄' : 'Title handle'} {section.titleHandle}</span>
        </> : <span className={fields.hint}>{zh ? '立面' : 'Elevation'} · {view.viewName}</span>}
        <span className={fields.hint}>{pathLabel(view.insertPath, view.modelSpace)}</span>
        <span className={fields.hint}>{zh ? '边线句柄' : 'Edge handles'} {edges.join(' / ')}</span>
        <span className={fields.hint}>
          {zh ? '投影轴' : 'Projection axis'} {view.axisAngle !== undefined &&
            `${view.axisAngle}° · ${zh ? '局部' : 'Local '}`}{view.axis.toUpperCase()}
        </span>
        <ProjectionSelect id={id} label={selectLabel} status={decisions.get(id) ?? 'pending'}
          disabled={disabled} save={save} zh={zh} />
      </div>
    })}
    {detail && detailKey && <div className="halv-restore-toolbar" key={detailKey}>
      <span className={fields.hint}>{zh ? '独立详图' : 'Detail view'} · {detail.viewName}</span>
      <span className={fields.hint}>{zh ? '标识' : 'Label'} {detail.label} · {detail.scale}×</span>
      <span className={fields.hint}>{zh ? '图块路径' : 'Block path'} {detail.insertPath.join('/')}</span>
      <span className={fields.hint}>{zh ? '圆句柄' : 'Circle handle'} {detail.circleHandle}</span>
      <span className={fields.hint}>{zh ? '来源引线' : 'Source leader'} {detail.leaderHandle}</span>
      <ProjectionSelect isDetail id={detailKey} status={decisions.get(detailKey) ?? 'pending'}
        label={(zh ? '核对详图 ' : 'Review detail ') + sourcePath + ' → ' + [...detail.insertPath, detail.circleHandle].join('/')}
        disabled={disabled} save={save} zh={zh} />
    </div>}
    {match.enlargements?.map(block => <div className="halv-restore-toolbar" key={block.insertPath.join('/')}>
      <span className={fields.hint}>{zh ? '同块放大图' : 'Enlarged block'} · {block.scale}×</span>
      <span className={fields.hint}>{zh ? '图块路径' : 'Block path'} {block.insertPath.join('/')}</span>
    </div>)}
    <div id={dwgId} hidden={!dwgOpen}>
      {dwgOpen && <>
        <p className={fields.hint}>{zh
          ? '从左到右为来源圆、各投影、独立详图（如有）。各图独立缩放，显示圆和直边，高亮仅供核对。'
          : 'Source circle, projections and detail (if present). Each view fits independently. Highlights show circles and straight edges for review.'}</p>
        <RestoreSourcePreview action="precision-view-image" sessionId={sessionId} jobId={review.jobId}
          page={{ id: sourcePath }} copy={{ ...restoreReviewCopy(zh),
            preview: format + (zh ? ' 图块局部对照 · ' : ' block comparison · ') + sourcePath,
            previewLoading: zh ? `正在读取 ${format} 对照图` : `Loading ${format} comparison`,
            previewUnavailable: zh ? `无法读取 ${format} 对照图。若原图已移动或换版，请重新选择图纸。`
              : `Cannot load the ${format} comparison. If the drawing moved or changed, select it again.`,
          }} />
      </>}
    </div>
    {source && <div id={previewId} hidden={!open}>
      {open && <PrecisionPreview sessionId={sessionId} jobId={review.jobId}
        focus={focus} zh={zh} description={description} />}
    </div>}
  </div>
}

/** @param props Selected review and language. @returns Collapsed geometric candidates when available. */
export function PrecisionMatches({ sessionId, review, zh, disabled, save }: Props) {
  const matches = review.viewMatches
  if (!matches?.length) return null
  const decisions = new Map(review.viewDecisions?.map(item => [item.id, item.status]))
  const total = matches.reduce((count, match) => count + match.projections.length + (match.detail ? 1 : 0), 0)
  return <CadDisclosure title={zh ? '跨视图候选' : 'Cross-view candidates'} bodyClassName="halv-restore-body">
    <div className={fields.head}>
      <span className={fields.hint}>{zh
        ? `${sourceFormat(review.name)} 几何对应仅用于定位，不自动判定为同一特性。选择后自动保存。`
        : `Verify each projected ${sourceFormat(review.name)} feature. Changes save automatically.`}</span>
      <span role="status" className={fields.hint}>{zh ? '已核对' : 'Reviewed'} {decisions.size}/{total}</span>
    </div>
    {matches.map(match => <Candidate key={JSON.stringify(match)}
      sessionId={sessionId} review={review} zh={zh} match={match} disabled={disabled} save={save} decisions={decisions} />)}
  </CadDisclosure>
}
