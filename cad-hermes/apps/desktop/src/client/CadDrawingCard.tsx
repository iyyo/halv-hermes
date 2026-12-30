/** Render one confirmed-recipe workflow and its saved CAD checkpoints. */
import { useEffect, useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import field from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import modal from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.module.css'
import type { DrawingSnapshot } from '../cad-drawing-events.ts'

/** Localized labels for flange setup and saved drawings. */
export const drawingCopy = (zh: boolean): CadDrawingCardCopy => zh ? {
  title: '法兰图纸', outline: '轮廓', holes: '孔位', dimensions: '尺寸', outerDiameter: '外径', boreDiameter: '内径',
  holeCount: '孔数', holeDiameter: '孔径', pitchDiameter: '孔中心圆直径', startAngle: '起始角', direction: '方向',
  clockwise: '顺时针', counterclockwise: '逆时针', confirm: '确认尺寸', confirmationFailed: '确认失败，请刷新配方后重试。',
  cadUnavailable: 'AutoCAD 未就绪', waitingForDraw: '等待已保存批次', awaitingSave: '草稿已绘制，待保存', preview: '法兰预览',
  saving: '正在保存 DWG', saveFailed: 'DWG 保存失败。草稿已保留，可重新选择保存位置', completed: 'DWG 已保存',
} : {
  title: 'Flange drawing', outline: 'Outline', holes: 'Holes', dimensions: 'Dimensions', outerDiameter: 'Outer diameter', boreDiameter: 'Bore diameter',
  holeCount: 'Hole count', holeDiameter: 'Hole diameter', pitchDiameter: 'Pitch diameter', startAngle: 'Starting angle', direction: 'Direction',
  clockwise: 'Clockwise', counterclockwise: 'Counterclockwise', confirm: 'Confirm dimensions', confirmationFailed: 'Refresh the recipe and retry confirmation.',
  cadUnavailable: 'AutoCAD is not ready', waitingForDraw: 'Waiting for a saved batch', awaitingSave: 'Draft ready to save', preview: 'Flange preview',
  saving: 'Saving DWG', saveFailed: 'DWG save failed. The draft is retained. Choose a new destination to retry.', completed: 'DWG saved',
}

export interface CadDrawingCardCopy {
  readonly title: string
  readonly outline: string
  readonly holes: string
  readonly dimensions: string
  readonly outerDiameter: string
  readonly boreDiameter: string
  readonly holeCount: string
  readonly holeDiameter: string
  readonly pitchDiameter: string
  readonly startAngle: string
  readonly direction: string
  readonly clockwise: string
  readonly counterclockwise: string
  readonly confirm: string
  readonly confirmationFailed: string
  readonly cadUnavailable: string
  readonly waitingForDraw: string
  readonly awaitingSave: string
  readonly saving: string
  readonly saveFailed: string
  readonly completed: string
  readonly preview: string
}

interface Props {
  readonly snapshot: DrawingSnapshot
  readonly phase?: DrawingSnapshot['phase']
  readonly cadReady: boolean
  readonly confirmationBlocked?: boolean
  readonly copy: CadDrawingCardCopy
  readonly actions: { confirm(jobId: string, revision: number): Promise<void> }
}

/** Render a task card from a snapshot supplied by its subscription owner.
 * @param props Snapshot, readiness state, localized labels, and task actions.
 * @returns A recipe confirmation or checkpoint preview for one task.
 */
export function CadDrawingCard({ snapshot, phase = snapshot.phase, cadReady, confirmationBlocked, copy, actions }: Props) {
  const { recipe, revision, jobId, confirmed, batches } = snapshot
  const [pending, setPending] = useState(false)
  const [failedRevision, setFailedRevision] = useState<number>()
  const inFlight = useRef(false)
  const canvas = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const context = canvas.current?.getContext('2d')
    if (!context) return
    const { width, height } = context.canvas
    context.clearRect(0, 0, width, height)
    const diameter = recipe.outerDiameter
    if (diameter === undefined || !Number.isFinite(diameter) || diameter <= 0) return
    const scale = (value: number) => value / diameter * (Math.min(width, height) / 1.4)
    const px = (value: number) => width / 2 + scale(value)
    const py = (value: number) => height / 2 - scale(value)
    context.strokeStyle = getComputedStyle(context.canvas).color
    context.fillStyle = context.strokeStyle
    for (const { batch } of batches) {
      for (const operation of batch.operations) {
        context.beginPath()
        if (operation.type === 'circle') {
          context.arc(px(operation.center[0]), py(operation.center[1]), scale(operation.radius), 0, 2 * Math.PI)
        } else if (operation.axis === 'x') {
          context.moveTo(px(operation.start[0]), py(operation.offset))
          context.lineTo(px(operation.end[0]), py(operation.offset))
          context.fillText(String(Number((operation.end[0] - operation.start[0]).toPrecision(12))), px(operation.start[0]), py(operation.offset) - 3)
        } else {
          context.moveTo(px(operation.offset), py(operation.start[1]))
          context.lineTo(px(operation.offset), py(operation.end[1]))
          context.fillText(String(Number((operation.end[1] - operation.start[1]).toPrecision(12))), px(operation.offset) + 3, py(0))
        }
        context.stroke()
      }
    }
  }, [batches, recipe.outerDiameter])

  const confirm = async (): Promise<void> => {
    if (!cadReady || confirmationBlocked || confirmed || inFlight.current) return
    inFlight.current = true
    setPending(true)
    setFailedRevision(undefined)
    try {
      await actions.confirm(jobId, revision)
    } catch (_failure) {
      setFailedRevision(revision)
    } finally {
      inFlight.current = false
      setPending(false)
    }
  }

  const size = (value: number | undefined) => value === undefined ? undefined : `${value} ${recipe.units}`
  const fields = [
    [copy.outerDiameter, size(recipe.outerDiameter)],
    [copy.boreDiameter, size(recipe.boreDiameter)],
    [copy.holeCount, recipe.holeCount],
    [copy.holeDiameter, size(recipe.holeDiameter)],
    [copy.pitchDiameter, size(recipe.pitchDiameter)],
    [copy.startAngle, recipe.startAngleDegrees === undefined ? undefined : `${recipe.startAngleDegrees}°`],
    [copy.direction, recipe.direction && (recipe.direction === 'clockwise' ? copy.clockwise : copy.counterclockwise)],
  ]

  return <article className={field.field}>
    <h3 className={modal.title}>{copy.title}</h3>
    {!confirmed && phase === 'waiting_confirmation' && <>
      <dl className={field.hint}>{fields.map(([label, value]) => <div className={field.head} key={label}>
        <dt className={field.label}>{label}</dt><dd>{value ?? '—'}</dd>
      </div>)}</dl>
      <Button size="sm" variant="primary" disabled={!cadReady || confirmationBlocked || pending} onClick={() => { void confirm() }}>{copy.confirm}</Button>
      {!cadReady && <p className={field.hint} role="status">{copy.cadUnavailable}</p>}
      {failedRevision === revision && <p className={field.invalid} role="alert">{copy.confirmationFailed}</p>}
    </>}
    {confirmed && <>
      {phase === 'drawing' && <div className={field.head} role="status"><StateDot state="ongoing" />{copy.waitingForDraw}</div>}
      {phase === 'saving' && <div className={field.head} role="status">
        {snapshot.pendingSave && <StateDot state="ongoing" />}{snapshot.pendingSave ? copy.saving : copy.awaitingSave}
      </div>}
      {phase === 'failed' && <p className={field.invalid} role="alert">{copy.saveFailed}</p>}
      {phase === 'completed' && <div className={field.head} role="status"><StateDot state="done" />{copy.completed}</div>}
      <canvas ref={canvas} width={360} height={240} style={{ maxWidth: '100%', height: 'auto' }} aria-label={copy.preview} role="img" />
      <ol className={field.hint}>{batches.map(({ batch, entityCount }) => <li key={batch.id}>{copy[batch.id]} · {entityCount}</li>)}</ol>
    </>}
  </article>
}
