/** Confirm the first source hole and numbering order for a standalone flange drawing. */
import { useCallback, useRef, useState, type ChangeEvent } from 'react'
import { z } from 'zod'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { sourceGroups } from '../cad-precision-groups.ts'
import { sectionChange, type PrecisionReview } from '../cad-precision-contract.ts'
import { FlangeDraftPreview } from './cad-flange-draft-preview.tsx'
import { FlangeEndPreview } from './cad-flange-sketch.tsx'
import { FlangeSectionPreview } from './cad-flange-section-preview.tsx'
import { rebuildPreview, type Selection } from './cad-precision-flange-preview.ts'
import { GroupFields } from './cad-precision-flange-group-fields.tsx'
import { RestoreSelect } from './cad-restore-review-controls.tsx'
import { restoreReviewApi } from './cad-restore-review-types.ts'

type Props = Pick<PrecisionReview, 'jobId' | 'revision'> & {
  rebuild: NonNullable<PrecisionReview['rebuild']>
  format: 'DWG' | 'DXF'
  sessionId: string
  disabled: boolean
  zh: boolean
}

const receipt = z.object({ jobId: z.string().trim().min(1) })

function displayDiameter(value: number) {
  return `Ø${Number(value.toPrecision(14))}`
}

/** @param props Drawing revision and its proposed edit. @returns Source evidence, preview and confirmation. */
export function PrecisionFlangeRebuild({ sessionId, jobId, revision, rebuild, format, disabled, zh }: Props) {
  const { candidate, change } = rebuild
  const { outerDiameter, boreDiameter, holes, pitchDiameter, holeDiameter } = candidate
  const groups = sourceGroups(candidate)
  const multiple = groups.length > 1
  const sectioned = sectionChange(change)
  const needsThickness = 'fullSection' in change
  const [thickness, setThickness] = useState('')
  const [targetIndex, setTargetIndex] = useState<number | null>(multiple ? null : 0)
  const [inputs, setInputs] = useState<Partial<Selection>[]>(() => groups.map(() => ({})))
  const verified = groups.map(group => group.verifiedSelection)
  const canReuse = verified.every(selection => selection !== undefined)
  const alreadyApplied = canReuse && verified.every(({ firstHandle, direction }, index) =>
    inputs[index]?.firstHandle === firstHandle && inputs[index].direction === direction)
  const [status, setStatus] = useState<'ready' | 'pending' | 'failed' | 'done'>('ready')
  const requestId = useRef<string | null>(null)
  const submitting = useRef(false)
  const { recipe, issue, payload, view } = rebuildPreview(rebuild, sectioned ? undefined : targetIndex, inputs, zh, thickness) ?? {}
  const pending = status === 'pending'
  const dot = { ready: 'warning', pending: 'ongoing', failed: 'error', done: 'done' } as const
  const locked = disabled || pending
  const title = zh ? '法兰端视图重建' : 'Rebuild flange end view'
  const output = sectioned ? (zh ? '端视图与 A-A 全剖' : 'end view and section A-A') : (zh ? '端视图' : 'end view')
  const path = candidate.insertPath.join(' / ') || (zh ? '模型空间' : 'Model space')
  const count = zh ? '孔数' : 'Holes'
  const diameter = zh ? '孔径' : 'Hole diameter'
  const pitch = zh ? '分度圆直径' : 'Pitch diameter'
  const targetLabel = zh ? '要修改的孔组' : 'Group to modify'
  const choices = groups.map((group, index) => ({
    value: String(index),
    label: [`${zh ? '孔组' : 'Group'} ${index + 1}`, `${pitch} ${displayDiameter(group.pitchDiameter)} mm`,
      `${diameter} ${displayDiameter(group.holeDiameter)} mm`, `${count} ${group.holes.length}`].join(' · '),
  }))
  const target = targetIndex === null ? undefined : groups[targetIndex]
  const before = target && ('holeCount' in change ? String(target.holes.length)
    : displayDiameter('holeDiameter' in change ? target.holeDiameter : target.pitchDiameter))
  const difference = needsThickness ? (zh ? '补充法兰厚度并生成 A-A 全剖' : 'Add flange thickness to generate section A-A')
    : 'thickness' in change ? `${zh ? '法兰厚度' : 'Flange thickness'} ${change.thickness} mm`
      : 'holeCount' in change ? `${count} ${before ?? ''} → ${change.holeCount}`
        : 'holeDiameter' in change ? `${diameter} ${before ?? ''} → ${displayDiameter(change.holeDiameter)} mm`
          : `${pitch} ${before ?? ''} → ${displayDiameter(change.pitchDiameter)} mm`

  const resetAttempt = useCallback(() => {
    requestId.current = null
    setStatus('ready')
  }, [])
  const changeThickness = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    setThickness(event.currentTarget.value)
    resetAttempt()
  }, [resetAttempt])
  const update = useCallback((index: number, change: Partial<Selection>) => {
    setInputs(previous => previous.map((item, i) => i === index ? { ...item, ...change } : item))
    resetAttempt()
  }, [resetAttempt])
  const reuseOrder = useCallback(() => {
    if (!canReuse || locked || alreadyApplied) return
    setInputs(verified)
    resetAttempt()
  }, [canReuse, locked, alreadyApplied, verified, resetAttempt])
  const changeTarget = useCallback((value: string) => {
    if (Number(value) === targetIndex) return
    setTargetIndex(Number(value))
    resetAttempt()
  }, [targetIndex, resetAttempt])

  const generate = useCallback(async () => {
    if (locked || submitting.current || status === 'done' || !payload || issue) return
    submitting.current = true
    setStatus('pending')
    try {
      requestId.current ??= randomUUID()
      receipt.parse(await restoreReviewApi()?.cadDrawing({
        action: 'precision-flange-draw', sessionId, jobId, revision, requestId: requestId.current,
        ...payload, confirmThrough: true,
      }))
      setStatus('done')
    } catch {
      setStatus('failed')
    } finally {
      submitting.current = false
    }
  }, [locked, status, payload, issue, sessionId, jobId, revision])
  const submit = useCallback(() => { void generate() }, [generate])

  return <section className="halv-restore-body" aria-label={title} aria-busy={pending}>
    <div className={fields.head}>
      <StateDot state={dot[status]} />
      <span className={fields.label}>{title}</span>
      {pending && <span role="status" className={fields.hint}>{zh ? `正在生成${output}…` : `Generating ${output}…`}</span>}
    </div>
    <span className={fields.hint}>
      {zh ? '来源' : 'Source'} · {format} · {path} · {zh ? '外圆' : 'Outer'} {candidate.outerHandle} ·
      {' '}{zh ? '内孔' : 'Bore'} {candidate.boreHandle}
    </span>
    <span className={fields.hint}>
      {zh ? '原图' : 'Original'} · {zh ? '外径' : 'OD'} {displayDiameter(outerDiameter)} mm ·
      {' '}{zh ? '内径' : 'ID'} {displayDiameter(boreDiameter)} mm
      {!multiple && <> · {count} {holes.length} · {diameter} {displayDiameter(holeDiameter)} mm ·
        {' '}{pitch} {displayDiameter(pitchDiameter)} mm</>}
    </span>
    {multiple && <>
      <span className={fields.hint}>
        {rebuild.target && (zh ? `用户原意「${rebuild.target}」。` : `Requested group “${rebuild.target}”. `)}
        {candidate.sourceOrder
          ? (zh ? '已按原图组号排列，请核对分度圆直径。' : 'Original group numbers preserved. Check the pitch diameters.')
          : (zh ? '孔组按分度圆从大到小排列。' : 'Groups are sorted by decreasing pitch diameter. ')}
        {!sectioned && !candidate.sourceOrder && (zh ? '请按尺寸确认要修改的孔组。' : 'Select the target by its dimensions.')}
      </span>
      {!sectioned && <div className={fields.field}>
        <span className={fields.label}>{targetLabel}</span>
        <RestoreSelect label={targetLabel} placeholder={zh ? '选择孔组' : 'Select group'}
          choices={choices} disabled={locked} value={targetIndex === null ? null : String(targetIndex)} onChange={changeTarget} />
      </div>}
    </>}
    <span className={fields.label}>{zh ? '改动' : 'Change'} · {difference}</span>
    {needsThickness && <label className={fields.head}>
      <span className={fields.label}>{zh ? '法兰厚度 (mm)' : 'Flange thickness (mm)'}</span>
      <Input className={fields.label ?? ''} name="thickness" type="number" step="any" required
        value={thickness} disabled={locked} onChange={changeThickness} />
    </label>}
    {sectioned && <span className={fields.label}>{zh
      ? 'A-A 全剖沿主组（G1）首孔中心与法兰中心的连线剖切。'
      : 'Section A-A passes through the flange center and the first hole of the primary group (G1).'}</span>}
    <span className={fields.hint}>
      {sectioned
        ? (zh ? '厚度适用于整件法兰，按均布通孔重建独立端视图与 A-A 全剖。'
          : 'Thickness applies to the entire flange. The end view and section A-A assume equally spaced through holes. ')
        : (zh ? '仅按均布通孔重建独立端视草稿。' : 'Creates a separate end-view draft with equally spaced through holes only. ')}
      {zh ? '首孔角度从 +X 轴起逆时针量取，顺时针或逆时针仅决定孔的编号顺序。'
        : 'First-hole angles are measured counterclockwise from +X. Direction only affects hole numbering.'}
    </span>
    {canReuse && <Button size="sm" disabled={locked || alreadyApplied} onClick={reuseOrder}>
      {zh ? '复用原图孔序' : 'Reuse original hole order'}
    </Button>}
    {groups.map((group, index) => <GroupFields key={group.pitchDiameter} group={group} index={index}
      heading={multiple ? choices[index]?.label : undefined} selection={inputs[index] ?? {}}
      zh={zh} disabled={locked} update={update} />)}
    {issue && <span role="alert" className={fields.invalid}>{issue}</span>}
    {recipe && !issue && <>
      <FlangeEndPreview recipe={recipe} targetIndex={multiple && !sectioned ? targetIndex : null} />
      {view && <>
        <div className={fields.head}>
          <span className={fields.label}>{zh ? '改图预览 · A-A 全剖' : 'Preview · Section A-A'}</span>
          <FlangeDraftPreview recipe={recipe} view={view} groupId="g1" pending={locked} zh={zh} />
        </div>
        <FlangeSectionPreview recipe={recipe} view={view} />
      </>}
    </>}
    <Button size="sm" variant="primary" disabled={locked || !recipe || !!issue || status === 'done'} onClick={submit}>
      {zh ? `确认通孔并生成${output}` : `Confirm through holes and generate ${output}`}
    </Button>
    {status === 'failed' && <span role="alert" className={fields.invalid}>
      {zh ? `${output}生成失败，请重试。` : `Could not generate the ${output}. Try again.`}
    </span>}
    {status === 'done' && <span role="status" className={fields.hint}>
      {sectioned ? (zh ? '端视图与 A-A 全剖已生成，请在「图纸」中查看。' : 'End view and section A-A generated. Open Drawings to view them.')
        : (zh ? '端视图已生成，请在「图纸」中查看。' : 'End view generated. Open Drawings to view it.')}
    </span>}
  </section>
}
