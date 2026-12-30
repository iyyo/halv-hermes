import { useCallback, useId, useRef, useState, type ChangeEvent, type MouseEvent, type SyntheticEvent } from 'react'
import { Dialog } from '@animate-ui/react/primitives/base-ui/dialog'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Tag.tsx'
import modal from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.module.css'
import confirmation from '@deepseek-ai/dsh-client-ui-primitives/src/client/RiskConfirmation.module.css'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import type { BalloonPlan } from '../cad-balloon-contract.ts'
import { measurementScope, type MeasurementScope } from '../cad-measurement-contract.ts'
import type { ReportMeta } from '../cad-report-contract.ts'
import type { BalloonDraft, BalloonSession } from './cad-balloon-draft.ts'
import { ReportRevision } from './cad-report-revision.tsx'
import { useReportState } from './cad-report-state.ts'

type Props = BalloonSession & {
  plan: BalloonPlan
  draft: BalloonDraft
  scope: MeasurementScope | undefined
  dirty: boolean
  disabled: boolean
  /** 关闭后由工作区定位当前气泡。未提供时只显示编号。 */
  onLocate?: (key: string) => void
}

const date = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})

function blocker({ draft, dirty, plan }: Props) {
  if (draft.parentUnavailable) return '请恢复上版归档，重新载入工序后核对复验项。'
  if (draft.issues.length || !draft.marks.length || draft.marks.some(mark => mark.issue || !mark.center)) {
    return '请先在清单中处理待调整项，再保存气泡草稿。'
  }
  if (dirty || !plan.revision) return '请先保存当前气泡草稿。'
}

type RowProps = { row: ReportMeta; disabled: boolean; download: ReturnType<typeof useReportState>['download'] }

function ReportRow({ row, disabled, download }: RowProps) {
  const excel = useCallback(() => { download(row.id, 'xlsx') }, [download, row.id])
  const svg = useCallback(() => { download(row.id, 'svg') }, [download, row.id])
  return <article className={fields.field}>
    <div className={fields.head}>
      <span className={fields.label}>
        <span className={confirmation.description}>批次 {row.batch} · 件号 {row.piece}</span>
      </span>
      <Tag tone="info">修订 {row.revision}</Tag>
    </div>
    <div className={fields.head}>
      <span className={fields.label}>已测 {row.measuredCount} / {row.pointCount} 个测点</span>
      <time className={fields.hint} dateTime={row.createdAt}>北京时间 {date.format(new Date(row.createdAt))}</time>
    </div>
    <div className={fields.head}>
      <Button size="sm" variant="outline" onClick={excel} disabled={disabled}>下载 Excel 检验表</Button>
      <Button size="sm" variant="outline" onClick={svg} disabled={disabled}>下载 SVG 气泡图</Button>
    </div>
  </article>
}

/** Use the last workpiece from this operation as an editable suggestion, never as an implicit export. */
export function ReportDialog(props: Props) {
  const form = useId()
  const { plan, scope, disabled, onLocate } = props
  const [open, setOpen] = useState(false)
  const [workpiece, setWorkpiece] = useState({ batch: '', piece: '' })
  const lastSuggestion = useRef<MeasurementScope | undefined>(undefined)
  const pendingLocation = useRef<string | undefined>(undefined)
  const { result, history, busy, error, saved, create, load, download, back } = useReportState(props)
  const blocked = blocker(props)
  const target = measurementScope.safeParse({ operation: plan.operation, ...workpiece })
  const inactive = Boolean(busy)
  const change = useCallback((value: boolean, event: Dialog.Root.ChangeEventDetails) => {
    if (inactive) {
      event.cancel()
      return
    }
    if (!value) back(true)
    const previous = lastSuggestion.current
    if (value && scope?.operation === plan.operation &&
        (previous?.operation !== scope.operation || previous.batch !== scope.batch || previous.piece !== scope.piece)) {
      lastSuggestion.current = scope
      setWorkpiece({ batch: scope.batch, piece: scope.piece })
    }
    setOpen(value)
  }, [inactive, scope, plan.operation, back])
  const select = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    pendingLocation.current = event.currentTarget.value
  }, [])
  const finalFocus = useCallback(() => {
    const key = pendingLocation.current
    pendingLocation.current = undefined
    if (!key || !onLocate) return true
    // 等弹窗释放焦点约束后，再由工作区聚焦 SVG 气泡。
    queueMicrotask(() => { onLocate(key) })
    return false
  }, [onLocate])
  const goBack = useCallback(() => { back() }, [back])
  const update = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const { name, value } = event.target
    setWorkpiece(previous => ({ ...previous, [name]: value }))
  }, [])
  const submit = useCallback((event: SyntheticEvent) => {
    event.preventDefault()
    if (target.success && !blocked && !inactive) create(target.data)
  }, [target, blocked, inactive, create])
  const first = useCallback(() => { load(1) }, [load])
  const previous = useCallback(() => { if (history) load(history.page - 1) }, [history, load])
  const next = useCallback(() => { if (history) load(history.page + 1) }, [history, load])
  const pages = history ? Math.ceil(history.total / 10) : 0
  return <Dialog.Root open={open} onOpenChange={change}>
    <Dialog.Trigger disabled={disabled} render={<Button size="sm" variant={blocked ? 'outline' : 'primary'} />}>
      导出检验表
    </Dialog.Trigger>
    <Dialog.Portal container={document.body} className={modal.root}>
      <Dialog.Backdrop forceRender className={modal.mask} />
      <Dialog.Popup className={`${modal.dialog} ${confirmation.confirmation}`} finalFocus={finalFocus}>
        <div className={modal.content}>
          <div className={modal.header}>
            <Dialog.Title className={modal.title}>
              {history ? '历史作业表 · 全部批次和修订' : result ? '作业表已生成' : '检验作业表'}
            </Dialog.Title>
            <Dialog.Close render={<Button size="sm" />} disabled={inactive}>关闭</Dialog.Close>
          </div>
          <Dialog.Description className={modal.description}>
            <span className={confirmation.description}>{plan.operation} · {plan.mode === 'group' ? '按组' : '逐孔'}
              {!history && !result && ' · 修订 ' + String(plan.revision)} · 草稿</span>
            {(result || Boolean(history?.total)) &&
              <span className={fields.hint}> · 已测仅统计录入进度，复核结论另行确认。</span>}
          </Dialog.Description>
        </div>
        <div className={confirmation.confirmationContent} key={history?.page ?? 0}>
          <div className={modal.description}>
            {history ? history.total ?
              history.rows.map(row => <ReportRow key={row.id} row={row} disabled={inactive} download={download} />) :
              <p className={fields.hint}>当前工序和编号方式下暂无作业表。</p> :
              result ? <ReportRow row={result} disabled={inactive} download={download} /> :
                blocked ? <p role="alert" className={fields.invalid}>{blocked}</p> :
                  <form id={form} onSubmit={submit}>
                    {([['batch', '批次'], ['piece', '件号']] as const).map(([name, label]) =>
                      <label key={name} className={fields.field}>
                        <span className={fields.label}>{label}</span>
                        <Input name={name} maxLength={64} autoComplete="off" required disabled={inactive}
                          value={workpiece[name]} onChange={update} />
                      </label>)}
                    <ReportRevision candidates={props.draft.candidates} retired={props.draft.retired}
                      disabled={inactive} onSelect={onLocate ? select : undefined} />
                  </form>}
          </div>
        </div>
        {(busy || saved || error) && <div className={modal.description}>
          {busy ? <span className={fields.head} role="status"><StateDot state="ongoing" />{busy}</span> :
            error ? <p className={fields.invalid} role="alert">{error}</p> : <p className={fields.hint} role="status">{saved}</p>}
        </div>}
        <div className={modal.footer}>
          {history ? <>
            {pages > 1 && <>
              <Button size="sm" onClick={previous} disabled={inactive || history.page <= 1}>上一页</Button>
              <span className={fields.hint}>{history.page} / {pages}</span>
              <Button size="sm" onClick={next} disabled={inactive || history.page >= pages}>下一页</Button>
            </>}
            <Button variant="outline" onClick={goBack} disabled={inactive}>返回</Button>
          </> : <>
            <Button onClick={first} disabled={inactive}>历史作业表</Button>
            {result ? <Button variant="outline" onClick={goBack} disabled={inactive}>重新生成</Button> :
              !blocked && <Button type="submit" form={form} variant="primary" disabled={inactive || !target.success}>
                生成作业表
              </Button>}
          </>}
        </div>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}
