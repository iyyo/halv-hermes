import { useCallback, useId, useState, type ChangeEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Tag.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import modal from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.module.css'
import confirmation from '@deepseek-ai/dsh-client-ui-primitives/src/client/RiskConfirmation.module.css'
import { measurementScope, type MeasurementScope } from '../cad-measurement-contract.ts'

type ScopeProps = {
  scope: MeasurementScope | undefined
  onApply: (scope: MeasurementScope) => void
  onCancel: () => void
  operation?: string | undefined
}

/** Select a workpiece explicitly. Partially entered keys must never trigger a history lookup. */
export function WorkpieceForm({ scope, onApply, onCancel, operation }: ScopeProps) {
  const id = useId()
  const [value, setValue] = useState(scope ?? { operation: operation ?? '', batch: '', piece: '' })
  const update = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const { name, value } = event.target
    setValue(previous => ({ ...previous, [name]: value }))
  }, [])
  const result = measurementScope.safeParse(value)
  return <>
    <div className={confirmation.confirmationContent}>
      <form id={id} className={modal.description} onSubmit={(event) => {
        event.preventDefault()
        if (result.success) onApply(result.data)
      }}>
        {([['operation', '工序'], ['batch', '批次'], ['piece', '件号']] as const).map(([name, label]) =>
          <label key={name} className={fields.field}>
            <span className={fields.label}>{label}</span>
            <Input name={name} autoComplete="off" maxLength={64} value={value[name]} required
              readOnly={name === 'operation' && Boolean(operation)} onChange={update} />
          </label>)}
      </form>
    </div>
    <div className={modal.footer}>
      <Button variant="outline" onClick={onCancel}>取消</Button>
      <Button type="submit" form={id} variant="primary" disabled={!result.success}>查看测点</Button>
    </div>
  </>
}

type SummaryProps = { scope: MeasurementScope; disabled: boolean; onSwitch: () => void; total?: number | undefined }

/** Display the active measurement key above the reading and audit history. */
export function WorkpieceSummary({ scope, disabled, onSwitch, total }: SummaryProps) {
  return <div className={fields.head}>
    <span className={fields.label}>
      <span className={confirmation.description}>{scope.operation} · 批次 {scope.batch} · 件号 {scope.piece}</span>
    </span>
    {total !== undefined && <Tag tone="neutral">{total ? String(total) + ' 条记录' : '未测'}</Tag>}
    <Button size="sm" variant="outline" disabled={disabled} onClick={onSwitch}>切换工件</Button>
  </div>
}

type DiscardProps = { action: 'switch' | 'history' | 'close'; cancel: () => void; discard: () => void }
const discardLabel = { switch: '放弃并切换', history: '放弃并返回', close: '放弃并关闭' }

/** Keep the draft until the operator explicitly decides to leave the measurement. */
export function DiscardReading({ action, cancel, discard }: DiscardProps) {
  return <>
    <div className={modal.body}>
      <p role="alert" className={confirmation.description}>当前测点有未保存的实测记录。</p>
    </div>
    <div className={modal.footer}>
      <Button variant="outline" onClick={discard}>{discardLabel[action]}</Button>
      <Button variant="primary" onClick={cancel}>继续录入</Button>
    </div>
  </>
}
