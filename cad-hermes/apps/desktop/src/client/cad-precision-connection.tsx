/** Display explicit valve connection-end evidence without turning candidates into approvals. */
import { useCallback, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import { projectionCandidateId, type PrecisionReview, type ProjectionDecision, type SectionBindingDecision, type SectionRegionDecision } from '../cad-precision-contract.ts'
import { CadDisclosure } from './cad-restore-review-controls.tsx'
import { readConnectionRestoreReceipt, restoreReviewApi } from './cad-restore-review-types.ts'
import { ProjectionCandidateRow, SectionBindingRow, SectionRegionRow, type ProjectionEdit, type SectionBindingEdit, type SectionRegionEdit } from './cad-precision-connection-candidates.tsx'

type Props = {
  evidence: NonNullable<PrecisionReview['connectionGeometry']>
  zh: boolean
  sessionId: string
  jobId: string
  revision: number
  canCreateRestore: boolean
}

type RestoreState = 'idle' | 'saving' | 'done' | 'error'
type RestoreSnapshot = { revision: number; state: RestoreState; failure?: string }
function value(number: number) {
  return String(Number(number.toPrecision(14)))
}

export function PrecisionConnectionGeometry({ evidence, zh, sessionId, jobId, revision, canCreateRestore,
  sectionBindingDecisions = [], sectionRegionDecisions = [], projectionDecisions = [], disabled, save }: Props & {
    sectionBindingDecisions?: readonly SectionBindingDecision[]
    sectionRegionDecisions?: readonly SectionRegionDecision[]
    projectionDecisions?: readonly ProjectionDecision[]
    disabled: boolean
    save: (edit: SectionBindingEdit | SectionRegionEdit | ProjectionEdit) => Promise<boolean>
  }) {
  const [restore, setRestore] = useState<RestoreSnapshot>({ revision, state: 'idle' })
  const restoreState = restore.revision === revision ? restore.state : 'idle'
  const failure = restore.revision === revision ? restore.failure : undefined
  const section = evidence.pdfSectionEvidence
  const projectionDecisionMap = new Map(projectionDecisions.map(item => [item.id, item]))
  const sectionDecisions = new Map(sectionBindingDecisions.map(item => [item.handle, item]))
  const sectionAmbiguous = section?.bindings.filter(item => item.status === 'ambiguous').length ?? 0
  const sectionUnmatched = section?.bindings.filter(item => item.status === 'unmatched').length ?? 0
  const sectionPending = section?.bindings.filter(item => !sectionDecisions.has(item.handle)).length ?? 0
  const sectionConfirmed = sectionBindingDecisions.filter(item => item.status === 'accepted').length
  const sectionRejected = sectionBindingDecisions.filter(item => item.status === 'rejected').length
  const regionBindings = new Map(section?.regionBindings?.map(item => [item.regionId, item]) ?? [])
  const regionDecisionMap = new Map(sectionRegionDecisions.map(item => [item.regionId, item]))
  const regions = evidence.sectionView.regions ?? []
  const regionPending = regions.filter(item => !regionDecisionMap.has(item.id)).length,
    regionUnmatched = regions.filter(item => regionBindings.get(item.id)?.status === 'unmatched').length
  const viewPartitions = section?.viewPartitions ?? []
  const viewPending = viewPartitions.filter(item => item.needsConfirmation || item.status === 'unresolved').length, viewUnresolved = viewPartitions.filter(item => item.status === 'unresolved').length
  const pending = evidence.projectionCandidates.filter(item => item.needsConfirmation &&
    !projectionDecisionMap.has(projectionCandidateId(item))).length + sectionPending + regionPending + viewPending
  const evidenceError = evidence.tableChecks.some(item => item.status !== '一致') || sectionUnmatched > 0 || regionUnmatched > 0 || viewUnresolved > 0
  const createRestore = useCallback(async () => {
    const api = restoreReviewApi()
    if (restoreState === 'saving' || restoreState === 'done' || !canCreateRestore) return
    setRestore({ revision, state: 'saving' })
    try {
      if (!api) throw new Error(zh ? '桌面绘图连接不可用，请重试。' : 'Desktop drawing connection is unavailable. Retry.')
      readConnectionRestoreReceipt(await api.cadDrawing({ action: 'precision-restore-draft', sessionId, jobId, revision }), jobId, revision)
      setRestore({ revision, state: 'done' })
    } catch (error) {
      const message = error instanceof Error && error.message.trim() ? error.message :
        (zh ? '连接端识别稿创建失败，请重试。' : 'Could not create the connection recognition. Retry.')
      setRestore({ revision, state: 'error', failure: message })
    }
  }, [canCreateRestore, jobId, restoreState, revision, sessionId, zh])
  const handleCreateRestore = useCallback(() => { void createRestore() }, [createRestore])
  const actionLabel = restoreState === 'saving'
    ? (zh ? '正在建立识别稿' : 'Creating recognition')
    : restoreState === 'done'
      ? (zh ? '识别稿已建立' : 'Recognition created')
      : restoreState === 'error'
        ? (zh ? '重试建立识别稿' : 'Retry recognition')
        : (zh ? '建立连接端识别稿' : 'Create connection recognition')
  return <CadDisclosure title={zh ? '阀门连接端几何证据' : 'Valve connection geometry evidence'} bodyClassName="halv-restore-body">
    <div aria-busy={restoreState === 'saving' || disabled}>
      {disabled && <div className="halv-restore-toolbar" role="status">
        <StateDot state="ongoing" size={14} />
        <span className={fields.hint}>{zh ? '当前审阅正在处理，操作暂不可用。' : 'This review is being processed. Actions are temporarily unavailable.'}</span>
      </div>}
      <div className={fields.head} role="status">
        <StateDot state={disabled || restoreState === 'saving' ? 'ongoing' : restoreState === 'error' || evidenceError ? 'error' : pending ? 'warning' : 'done'} />
        <span className={fields.label}>{zh ? '连接端候选已建立' : 'Connection candidates established'}</span>
        <span className={fields.hint}>{zh ? '连接端 A · 端视' : 'Connection end A · End view'}</span>
        <span className={fields.hint}>{zh ? '置信度 ' : 'Confidence '}{value(evidence.confidence)}</span>
      </div>
      <div className="halv-restore-toolbar">
        <span className={fields.hint}>{zh ? '外圆' : 'Outer'} Ø{value(evidence.connectionEnd.outer.diameter)} · {zh ? '内孔' : 'Bore'} Ø{value(evidence.connectionEnd.bore.diameter)}</span>
        <span className={fields.hint}>{zh ? '分度圆' : 'PCD'} Ø{value(evidence.connectionEnd.pitch.diameter)}</span>
        <span className={fields.hint}>{evidence.connectionEnd.holeCount}×Ø{value(evidence.connectionEnd.holeDiameter)}</span>
        <span className={fields.hint}>{zh ? '实体' : 'Entities'} {evidence.connectionEnd.entityHandles.length}</span>
      </div>
      <div className="halv-restore-toolbar">
        <Button size="sm" variant="primary" aria-busy={restoreState === 'saving'}
          disabled={disabled || !canCreateRestore || restoreState === 'saving' || restoreState === 'done'} onClick={handleCreateRestore}>
          {restoreState === 'saving' && <StateDot state="ongoing" size={14} />}
          {actionLabel}
        </Button>
        <span className={fields.hint}>
          {disabled ? (zh ? '当前审阅正在处理，完成后可继续操作。' : 'Finish processing the current review before continuing.')
            : canCreateRestore ? (zh ? '将进入图纸识别确认区，投影关系仍需人工核对。' : 'Opens drawing review. Projection links still need confirmation.')
              : (zh ? '请先上传同版 PDF，才能建立带原图预览的识别稿。' : 'Attach the matching PDF to create a recognition draft with source preview.')}
        </span>
      </div>
      {failure && <p className={fields.invalid} role="alert">{failure}</p>}
      {evidence.tableChecks.map(check => <div className="halv-restore-toolbar" key={check.name}>
        <span className={fields.hint}>{check.name}</span>
        <span className={fields.hint}>{zh ? '几何' : 'Geometry'} {value(check.geometryValue)}</span>
        <span className={fields.hint}>{zh ? '尺寸表' : 'Table'} {value(check.tableValue)}</span>
        <span className={check.status === '一致' ? fields.hint : fields.invalid} role={check.status === '一致' ? undefined : 'alert'}>
          {check.status === '一致' ? (zh ? '一致' : 'Match') : (zh ? '差异' : 'Mismatch')}
        </span>
      </div>)}
      {evidence.projectionCandidates.map(candidate => <ProjectionCandidateRow key={projectionCandidateId(candidate)} candidate={candidate}
        decision={projectionDecisionMap.get(projectionCandidateId(candidate))} disabled={disabled} save={save} zh={zh} />)}
      {section && <div className="halv-restore-toolbar" role="status">
        <StateDot state={disabled ? 'ongoing' : sectionUnmatched ? 'error' : sectionAmbiguous || sectionPending ? 'warning' : 'done'} />
        <span className={fields.label}>{zh ? 'PDF 剖视矢量证据' : 'PDF section vector evidence'}</span>
        <span className={fields.hint}>{zh ? '线段' : 'Segments'} {section.segmentCount} · {zh ? '闭合轮廓' : 'Contours'} {section.contourCount}</span>
        <span className={sectionUnmatched ? fields.invalid : sectionPending || sectionAmbiguous ? fields.invalid : fields.hint}>
          {disabled ? (zh ? '当前审阅正在处理' : 'Review processing') : sectionUnmatched ? (zh ? `存在 ${sectionUnmatched} 条未匹配证据` : `${sectionUnmatched} binding(s) unmatched`)
            : sectionPending ? (zh ? `待核对 ${sectionPending} 条` : `${sectionPending} pending`) : sectionAmbiguous ? (zh ? `存在 ${sectionAmbiguous} 条歧义证据` : `${sectionAmbiguous} ambiguous`) : (zh ? '证据已核对' : 'Evidence reviewed')}
        </span>
      </div>}
      {section && viewUnresolved > 0 && <div className="halv-restore-toolbar" role="status">
        <StateDot state="warning" />
        <span className={fields.label}>{zh ? 'PDF 矢量底稿' : 'PDF vector draft'}</span>
        <span className={fields.hint}>{zh ? '源 DWG 缺少独立主剖面，识别稿会保留同版 PDF 线稿供复核。' : 'The source DWG lacks an independent main section. The recognition draft keeps same-revision PDF vectors for review.'}</span>
      </div>}
      {section && <div className="halv-restore-toolbar" role="status">
        <StateDot state={disabled ? 'ongoing' : viewUnresolved ? 'error' : viewPending ? 'warning' : viewPartitions.length ? 'done' : 'error'} />
        <span className={fields.label}>{zh ? '视图分区' : 'View partitions'}</span>
        <span className={fields.hint}>{viewPartitions.length ? (zh ? `已识别 ${viewPartitions.length} 个` : `${viewPartitions.length} detected`) : (zh ? '未生成' : 'Not generated')}</span>
        <span className={viewUnresolved || !viewPartitions.length ? fields.invalid : viewPending ? fields.invalid : fields.hint}>
          {viewUnresolved ? (zh ? `证据不足 ${viewUnresolved} 个` : `${viewUnresolved} insufficient`) : viewPending ? (zh ? `待核对 ${viewPending} 个` : `${viewPending} pending`) : viewPartitions.length ? (zh ? '已定位' : 'Located') : (zh ? '需要补充原图证据' : 'Source evidence required')}
        </span>
      </div>}
      {viewPartitions.map(view => <div className="halv-restore-toolbar" role="group" aria-label={(zh ? '视图分区 ' : 'View partition ') + view.id} key={view.evidenceFingerprint}>
        <StateDot state={view.status === 'unresolved' ? 'error' : view.needsConfirmation ? 'warning' : 'done'} />
        <span className={fields.hint}>{zh ? '视图分区' : 'View partition'} {view.id}</span>
        <span className={fields.hint}>{zh ? '线段' : 'Segments'} {view.segmentIndices.length} · {zh ? '轮廓' : 'Contours'} {view.contourIndices.length}</span>
        <span className={view.status === 'unresolved' || view.needsConfirmation ? fields.invalid : fields.hint}>
          {view.status === 'unresolved' ? (zh ? '证据不足' : 'Insufficient evidence')
            : view.needsConfirmation ? (zh ? '待核对' : 'Pending') : (zh ? '已定位' : 'Located')}
        </span>
        <span className={fields.hint}>{view.coordinateTransform ? (zh ? '独立坐标变换' : 'Independent transform') : (zh ? '端视坐标回退' : 'End-view fallback')}</span>
        {(view.status === 'unresolved' || view.needsConfirmation) && <span className={fields.hint}>{view.reason}</span>}
      </div>)}
      {section && <>
        <div className="halv-restore-toolbar" role="status">
          <span className={fields.hint}>{zh ? '逐段确认' : 'Segment decisions'}</span>
          <span className={fields.hint}>{zh ? '已确认' : 'Confirmed'} {sectionConfirmed}</span>
          <span className={fields.hint}>{zh ? '已拒绝' : 'Rejected'} {sectionRejected}</span>
          <span className={fields.hint}>{zh ? '待核对' : 'Pending'} {section.bindings.length - sectionConfirmed - sectionRejected}</span>
        </div>
        {section.bindings.map(binding => <SectionBindingRow key={binding.handle} binding={binding}
          decision={sectionDecisions.get(binding.handle)} disabled={disabled} save={save} zh={zh} />)}
        {regions.length > 0 && <div className="halv-restore-toolbar" role="status">
          <StateDot state={disabled ? 'ongoing' : regionUnmatched ? 'error' : regionPending ? 'warning' : 'done'} />
          <span className={fields.hint}>{zh ? '闭合剖面区域' : 'Closed section regions'}</span>
          <span className={fields.hint}>{zh ? '已识别' : 'Detected'} {regions.length}</span>
          <span className={regionUnmatched || regionPending ? fields.invalid : fields.hint}>
            {disabled ? (zh ? '当前审阅正在处理' : 'Review processing') : regionUnmatched ? (zh ? `未匹配 ${regionUnmatched} 个` : `${regionUnmatched} unmatched`) : regionPending ? (zh ? `待核对 ${regionPending} 个` : `${regionPending} pending`) : (zh ? '已核对' : 'Reviewed')}
          </span>
        </div>}
        {regions.map(region => <SectionRegionRow key={region.id} region={region} binding={regionBindings.get(region.id)}
          decision={regionDecisionMap.get(region.id)} disabled={disabled} save={save} zh={zh} />)}
      </>}
    </div>
  </CadDisclosure>
}
