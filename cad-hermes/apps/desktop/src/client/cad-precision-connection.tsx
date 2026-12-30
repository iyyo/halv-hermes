/** Display explicit valve connection-end evidence without turning candidates into approvals. */
import { useCallback, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import type { PrecisionReview } from '../cad-precision-contract.ts'
import { CadDisclosure } from './cad-restore-review-controls.tsx'
import { readConnectionRestoreReceipt, restoreReviewApi } from './cad-restore-review-types.ts'

type Props = {
  evidence: NonNullable<PrecisionReview['connectionGeometry']>
  zh: boolean
  sessionId: string
  jobId: string
  revision: number
  canCreateRestore: boolean
}

type RestoreState = 'idle' | 'saving' | 'done' | 'error'

function value(number: number) {
  return String(Number(number.toPrecision(14)))
}

export function PrecisionConnectionGeometry({ evidence, zh, sessionId, jobId, revision, canCreateRestore }: Props) {
  const [restoreState, setRestoreState] = useState<RestoreState>('idle')
  const [failure, setFailure] = useState<string>()
  const pending = evidence.projectionCandidates.filter(item => item.needsConfirmation).length
  const end = evidence.connectionEnd
  const createRestore = useCallback(async () => {
    const api = restoreReviewApi()
    if (restoreState === 'saving' || restoreState === 'done' || !canCreateRestore) return
    setRestoreState('saving')
    setFailure(undefined)
    try {
      if (!api) throw new Error(zh ? '桌面绘图连接不可用，请重试。' : 'Desktop drawing connection is unavailable. Retry.')
      readConnectionRestoreReceipt(await api.cadDrawing({ action: 'precision-restore-draft', sessionId, jobId, revision }), jobId, revision)
      setRestoreState('done')
    } catch (error) {
      const message = error instanceof Error && error.message.trim() ? error.message :
        (zh ? '连接端识别稿创建失败，请重试。' : 'Could not create the connection recognition. Retry.')
      setFailure(message)
      setRestoreState('error')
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
    <div aria-busy={restoreState === 'saving'}>
      <div className={fields.head} role="status">
        <StateDot state={pending ? 'warning' : 'done'} />
        <span className={fields.label}>{zh ? '连接端 A · 端视' : 'Connection end A · End view'}</span>
        <span className={fields.hint}>{zh ? '置信度 ' : 'Confidence '}{value(evidence.confidence)}</span>
      </div>
      <div className="halv-restore-toolbar">
        <span className={fields.hint}>{zh ? '外圆' : 'Outer'} Ø{value(end.outer.diameter)} · {zh ? '内孔' : 'Bore'} Ø{value(end.bore.diameter)}</span>
        <span className={fields.hint}>{zh ? '分度圆' : 'PCD'} Ø{value(end.pitch.diameter)}</span>
        <span className={fields.hint}>{end.holeCount}×Ø{value(end.holeDiameter)}</span>
        <span className={fields.hint}>{zh ? '实体' : 'Entities'} {end.entityHandles.length}</span>
      </div>
      <div className="halv-restore-toolbar">
        <Button size="sm" variant="primary" aria-busy={restoreState === 'saving'}
          disabled={!canCreateRestore || restoreState === 'saving' || restoreState === 'done'} onClick={handleCreateRestore}>
          {restoreState === 'saving' && <StateDot state="ongoing" size={14} />}
          {actionLabel}
        </Button>
        <span className={fields.hint}>
          {canCreateRestore ? (zh ? '将进入图纸识别确认区，投影关系仍需人工核对。' : 'Opens drawing review. Projection links still need confirmation.')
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
      {evidence.projectionCandidates.map(candidate => <div className="halv-restore-toolbar" key={`${candidate.sourceView}-${candidate.targetView}`}>
        <span className={fields.hint}>{zh ? '投影候选' : 'Projection candidate'} {candidate.sourceView} → {candidate.targetView}</span>
        <span className={fields.hint}>{candidate.axis.toUpperCase()} · {candidate.needsConfirmation ? (zh ? '待核对' : 'Needs review') : (zh ? '已核对' : 'Reviewed')}</span>
        <span className={fields.hint}>{candidate.reason}</span>
      </div>)}
    </div>
  </CadDisclosure>
}
