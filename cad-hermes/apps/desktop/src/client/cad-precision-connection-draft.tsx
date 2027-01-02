/** Build an independent end view from a reviewed connection and explicit hole choices. */
import { useCallback, useRef, useState, type ChangeEvent } from 'react'
import { z } from 'zod'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { connectionRecipe } from '../cad-connection-flange.ts'
import type { PrecisionReview } from '../cad-precision-contract.ts'
import { FlangeEndPreview } from './cad-flange-sketch.tsx'
import { GroupFields } from './cad-precision-flange-group-fields.tsx'
import type { Selection } from './cad-precision-flange-preview.ts'
import { CadDisclosure, RestoreSelect } from './cad-restore-review-controls.tsx'
import { restoreReviewApi } from './cad-restore-review-types.ts'

type Geometry = NonNullable<PrecisionReview['connectionGeometry']>
type Role = Parameters<typeof connectionRecipe>[1]['connection']['d2Role']
type Props = Pick<PrecisionReview, 'jobId' | 'revision'> & {
  geometry: Geometry
  sessionId: string
  disabled: boolean
  zh: boolean
}

function preview(geometry: Geometry, d2Role: Role | null, bore: string, selection: Partial<Selection>, zh: boolean) {
  if (!d2Role || (d2Role === 'other' && !bore)) return
  const d2 = geometry.connectionEnd.bore.diameter
  const boreDiameter = d2Role === 'bore' ? d2 : Number(bore)
  if (d2Role === 'other' && !(boreDiameter > 0 && boreDiameter < d2)) {
    return { issue: zh ? '中心孔直径须大于 0 且小于 D2。' : 'The bore diameter must be positive and smaller than D2.' }
  }
  const { firstHandle, direction } = selection
  if (!firstHandle || !direction) return
  const payload = { firstHandle, direction, connection: { d2Role, boreDiameter } }
  try {
    return { recipe: connectionRecipe(geometry, payload), payload }
  } catch (error) {
    return { issue: zh && error instanceof Error && error.message ? error.message
      : (zh ? '请核对连接端尺寸和孔位。' : 'Check the connection dimensions and hole positions.') }
  }
}

function diameter(value: number) {
  return 'Ø' + String(Number(value.toPrecision(14)))
}

/** Keep the source geometry read-only and submit exactly the selection used for the preview. */
export function PrecisionConnectionDraft({ geometry, sessionId, jobId, revision, disabled, zh }: Props) {
  const { outer, bore, pitch, holes, holeCount, holeDiameter } = geometry.connectionEnd
  const [role, setRole] = useState<Role | null>(null)
  const [actualBore, setActualBore] = useState('')
  const [selection, setSelection] = useState<Partial<Selection>>({})
  const [status, setStatus] = useState<'ready' | 'pending' | 'failed' | 'done'>('ready')
  const requestId = useRef<string | null>(null)
  const submitting = useRef(false)
  const pending = status === 'pending'
  const locked = disabled || pending
  const result = preview(geometry, role, actualBore, selection, zh)
  const payload = result?.payload
  const resetAttempt = useCallback(() => {
    requestId.current = null
    setStatus('ready')
  }, [])
  const changeRole = useCallback((value: Role) => {
    if (value === role) return
    setRole(value)
    setActualBore('')
    resetAttempt()
  }, [role, resetAttempt])
  const changeBore = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    setActualBore(event.currentTarget.value)
    resetAttempt()
  }, [resetAttempt])
  const update = useCallback((_index: number, change: Partial<Selection>) => {
    setSelection(previous => ({ ...previous, ...change }))
    resetAttempt()
  }, [resetAttempt])
  const generate = useCallback(async () => {
    if (locked || submitting.current || status === 'done' || !payload) return
    submitting.current = true
    setStatus('pending')
    try {
      const drawingId = requestId.current ?? randomUUID()
      requestId.current = drawingId
      const receipt = await restoreReviewApi()?.cadDrawing({
        action: 'precision-flange-draw', sessionId, jobId, revision, requestId: drawingId,
        confirmThrough: true, ...payload,
      })
      z.object({ jobId: z.literal(drawingId) }).parse(receipt)
      setStatus('done')
    } catch {
      setStatus('failed')
    } finally {
      submitting.current = false
    }
  }, [locked, status, payload, sessionId, jobId, revision])
  const submit = useCallback(() => { void generate() }, [generate])
  const roleLabel = zh ? 'D2 含义' : 'D2 meaning'
  return <CadDisclosure title={zh ? '从连接端新建法兰' : 'Create flange from connection end'} bodyClassName="halv-restore-body">
    <div className="halv-restore-toolbar">
      <span className={fields.label}>{zh ? '原图 (mm)' : 'Source (mm)'}</span>
      <span className={fields.hint}>D {diameter(outer.diameter)} · D1 {diameter(pitch.diameter)}</span>
      <span className={fields.hint}>D2 {diameter(bore.diameter)} · {holeCount}×{diameter(holeDiameter)}</span>
    </div>
    <label className={fields.head}>
      <span className={fields.label}>{roleLabel}</span>
      <RestoreSelect<Role> label={roleLabel} placeholder={zh ? '请选择' : 'Select'} value={role}
        disabled={locked} onChange={changeRole} choices={[
          { value: 'bore', label: zh ? '中心孔直径' : 'Bore diameter' },
          { value: 'other', label: zh ? '其他直径' : 'Other diameter' },
        ]} />
    </label>
    {role === 'other' && <label className={fields.field}>
      <span className={fields.label}>{zh ? '实际中心孔直径 (mm)' : 'Actual bore diameter (mm)'}</span>
      <Input type="number" step="any" min={0} required value={actualBore} disabled={locked}
        placeholder={`0 < d < ${Number(bore.diameter.toPrecision(14))}`} onChange={changeBore} />
    </label>}
    <GroupFields group={{ holes, pitchDiameter: pitch.diameter, holeDiameter }} index={0}
      selection={selection} zh={zh} disabled={locked} update={update} />
    {result?.issue && <span className={fields.invalid} role="alert">{result.issue}</span>}
    {result?.recipe && <FlangeEndPreview recipe={result.recipe} targetIndex={0} defaultOpen
      title={zh ? '首版预览 · 端视图' : 'First version preview · End view'} />}
    <span className={fields.hint}>{zh ? '生成独立的法兰端视图首版，不含厚度。'
      : 'Creates a separate first version of the flange end view without thickness.'}</span>
    <Button size="sm" variant="primary" disabled={locked || !payload || status === 'done'} aria-busy={pending} onClick={submit}>
      {pending ? (zh ? '正在生成…' : 'Generating…')
        : (zh ? '确认均布通孔并生成首版' : 'Confirm equally spaced through holes and create')}
    </Button>
    {status === 'failed' && <span className={fields.invalid} role="alert">
      {zh ? '法兰首版生成失败，请重试。' : 'Could not create the flange. Try again.'}
    </span>}
    {status === 'done' && <span className={fields.hint} role="status">
      {zh ? '法兰首版已生成，请在「图纸」中查看。' : 'First flange version created. Open Drawings to view it.'}
    </span>}
  </CadDisclosure>
}
