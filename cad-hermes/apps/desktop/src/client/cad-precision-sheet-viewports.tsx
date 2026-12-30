import { useCallback, useState } from 'react'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { precisionReview, sourcePathOf, type PrecisionReview } from '../cad-precision-contract.ts'
import type { sheetPreview } from '../cad-precision-preview-contract.ts'
import type { InspectionOperation } from './cad-precision-inspection.tsx'
import { RestoreButton, RestoreSelect } from './cad-restore-review-controls.tsx'
import { restoreReviewApi } from './cad-restore-review-types.ts'

export type ViewportSave = (operation: InspectionOperation) => Promise<boolean>
type Sheet = Pick<ReturnType<typeof sheetPreview.parse>, 'viewportChoices' | 'targets'>
type Group = NonNullable<Sheet['viewportChoices']>[number]
type Props = {
  sessionId: string
  review: PrecisionReview
  disabled: boolean
  zh: boolean
  run?: ViewportSave
}

export function needsViewport(sheet: Sheet, review: PrecisionReview, id: string) {
  const path = sourcePathOf(id)
  return sheet.viewportChoices?.some(group => group.path === path &&
    !group.options.some(option => option.handle === review.inspectionViewports?.[path]))
}

function ViewportRow({ sessionId, review, disabled, zh, run, group, id }: Props & { group: Group; id: string }) {
  const { jobId, revision } = review
  const { path, options } = group
  const saved = review.inspectionViewports?.[path]
  const current = options.some(option => option.handle === saved) ? saved : undefined
  const [pending, setPending] = useState<string | null>()
  const [failed, setFailed] = useState(false)
  const locks = Object.keys(review.inspectionPositions ?? {}).filter(key => sourcePathOf(key) === path).length
  const save = useCallback(async (viewport: string | null) => {
    if (!run || disabled) return
    setFailed(false)
    const accepted = await run(async () => {
      const next = precisionReview.parse(await restoreReviewApi()?.cadDrawing({
        action: 'precision-viewport-save', sessionId, jobId, revision, id, viewport,
      }))
      if ((next.inspectionViewports?.[path] ?? null) !== viewport) throw new Error('invalid_viewport_save')
      return next
    })
    setFailed(!accepted)
  }, [disabled, run, sessionId, jobId, revision, id, path])
  const choose = useCallback((value: string | null) => {
    setFailed(false)
    if (value === current) setPending(undefined)
    else if (locks) setPending(value)
    else void save(value)
  }, [current, locks, save])
  const apply = useCallback(() => { if (pending !== undefined) void save(pending) }, [pending, save])
  const cancel = useCallback(() => { setPending(undefined); setFailed(false) }, [])
  const clear = useCallback(() => { choose(null) }, [choose])
  const label = (zh ? '出图视口 · ' : 'Print viewport · ') + path
  const clipNames = zh
    ? { circle: '圆形', polygon: '多边形', arc: '含弧', ellipse: '椭圆' }
    : { circle: 'Circle', polygon: 'Polygon', arc: 'Arc segments', ellipse: 'Ellipse' }
  const choices = options.map(({ handle, layout, scale, rotation, clip }) => ({
    value: handle,
    label: [layout, '#' + handle, clip && clipNames[clip], String(Number(scale.toPrecision(6))) + '×',
      String(rotation) + '°'].filter(Boolean).join(' · '),
  }))
  return <div className="halv-restore-toolbar">
    <span className={fields.label}>{label}</span>
    {choices.length > 0 ? <RestoreSelect<string> label={label} choices={choices} value={current ?? null}
      placeholder={zh ? '选择布局与视口' : 'Select layout and viewport'} disabled={disabled || !run} onChange={choose} />
      : saved && <RestoreButton disabled={disabled || !run} onClick={clear}>
        {zh ? '清除失效视口并重新排布' : 'Clear invalid viewport and reflow'}
      </RestoreButton>}
    {pending !== undefined && <>
      {pending && <span className={fields.label}>→ {choices.find(choice => choice.value === pending)?.label}</span>}
      <span role="status" className={fields.hint}>{zh ? '将重新排布本视图中已锁定的 ' + String(locks) + ' 个气泡'
        : 'This will reposition ' + String(locks) + ' locked balloons in this view'}</span>
      <RestoreButton primary disabled={disabled} onClick={apply}>{zh ? '切换视口' : 'Switch viewport'}</RestoreButton>
      <RestoreButton disabled={disabled} onClick={cancel}>{zh ? '取消' : 'Cancel'}</RestoreButton>
    </>}
    {failed && <span role="alert" className={fields.invalid}>{zh
      ? '视口保存失败，请刷新核对后重试。' : 'Could not save the viewport. Refresh and retry.'}</span>}
  </div>
}

export function SheetViewports({ sheet, ...props }: Props & { sheet: Sheet }) {
  return sheet.viewportChoices?.map((group) => {
    const target = sheet.targets.find(item => sourcePathOf(item.id) === group.path)
    return target && <ViewportRow key={group.path} {...props} group={group} id={target.id} />
  })
}
