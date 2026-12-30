import { useCallback, useRef, useState, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import form from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/SettingsForm.module.css'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { countersinkIssue, type FlangeRecipe } from '../cad-flange.ts'
import { flangeDrawingViews } from '../cad-flange-manifest.ts'
import { standaloneGroup } from '../cad-flange-groups.ts'
import { anglePrecisionIssue } from '../cad-angular-dimension.ts'
import { drawingFailure } from './cad-drawing-failure.ts'
import { displayedCountersinkDepth } from './cad-flange-parameters.tsx'
import { groupProposal, machiningChanges, openEdit, type EditDraft } from './cad-flange-edit-groups.ts'
import { FlatnessFields, flatnessValue, type FlatnessDraft } from './cad-flange-flatness.tsx'
import { positionChanged, positionCopy } from './cad-flange-position-draft.ts'
import { PositionFields } from './cad-flange-position-fields.tsx'
import { FlangeGroupFields } from './cad-flange-group-fields.tsx'
import { FlangeSectionPreview, flangeSectionViews } from './cad-flange-section-preview.tsx'
import { FlangeEndPreview } from './cad-flange-sketch.tsx'
import { FlangeDraftPreview } from './cad-flange-draft-preview.tsx'
import { taperCopy, taperSizes } from './cad-flange-taper.tsx'
import type { LocalCadApi } from './cad-local-progress.tsx'

/** @returns Revision drafts owned by the workspace, including while its dialog is closed. */
export function useFlangeEdits() {
  return useState<Record<string, EditDraft | undefined>>({})
}

function previewSection(recipe: FlangeRecipe, groupId: string) {
  try {
    const drawing = flangeDrawingViews(recipe)
    return { view: flangeSectionViews(recipe, undefined, groupId, drawing.section, drawing).current }
  } catch (cause) {
    return { issue: drawingFailure(cause, 'A-A 剖面生成失败，请核对孔组参数。') }
  }
}

/** Edit only the selected drawing. The main process resolves all unchanged values. */
export function FlangeEdit({ recipe, api, sessionId, jobId, drawing = false, heading, children, edits, initialGroupId,
  editFlatness = false, editPosition = false }: {
  recipe: FlangeRecipe
  editFlatness?: boolean
  editPosition?: boolean
  initialGroupId?: string | undefined
  edits?: ReturnType<typeof useFlangeEdits>
  drawing?: boolean
  heading?: ReactNode
  children?: ReactNode
  api: LocalCadApi
  sessionId: string
  jobId: string
}) {
  // Switching to a parent drawing must not discard a partial input or reuse another revision's retry ID.
  const localEdits = useFlangeEdits()
  const [drafts, setDrafts] = edits ?? localEdits
  const scope = JSON.stringify([sessionId, jobId])
  const busy = useRef(new Set<string>())
  const draft = drafts[scope]
  const save = useCallback((next: EditDraft | undefined) => {
    setDrafts(previous => ({ ...previous, [scope]: next }))
  }, [scope, setDrafts])
  const changeFlatness = useCallback((flatness: FlatnessDraft) => {
    if (draft) save({ ...draft, flatness, error: undefined })
  }, [draft, save])
  const open = useCallback(() => {
    const group = editPosition ? recipe.position?.groupId : initialGroupId
    save({ ...openEdit(recipe, group), focusFlatness: editFlatness, focusPosition: editPosition })
  }, [recipe, initialGroupId, save, editFlatness, editPosition])
  const addThickness = useCallback(() => {
    save({ ...openEdit(recipe, initialGroupId), focusThickness: true })
  }, [recipe, initialGroupId, save])
  const cancel = useCallback(() => {
    if (!draft?.sending && !busy.current.has(scope)) save(undefined)
  }, [draft?.sending, scope, save])
  const pending = draft?.sending || drawing
  const needsThickness = recipe.thickness === undefined
  const editLabel = editFlatness ? '修改平面度' : '修改孔组'
  const header = <div className={!draft && needsThickness ? fields.field : fields.head}>
    {heading}
    {!draft && <div className={fields.head}>
      <Button size="sm" variant="outline" disabled={pending} onClick={open}>{editPosition ? positionCopy().edit : editLabel}</Button>
      {needsThickness && <Button size="sm" variant="outline" disabled={pending} onClick={addThickness}>
        补厚度出全剖
      </Button>}
    </div>}
  </div>
  if (!draft) return <>{header}{children}</>
  const { section } = draft.primary
  const proposal = groupProposal(draft, recipe)
  const { holeCount, holeDiameter, pitchDiameter, startAngleDegrees, direction, blindHole, counterbore, countersink,
    taperPin } = proposal.primary
  const angleChanged = startAngleDegrees !== recipe.startAngleDegrees
  const directionChanged = direction !== recipe.direction
  const { error } = draft
  const primary = draft.selected === draft.primary.id
  const selectedDraft = draft.additional.find(group => group.id === draft.selected) ?? draft.primary
  const selectedOriginal = primary ? recipe : selectedDraft.original
  const thickness = section.thickness === '' && recipe.thickness === undefined ? undefined : Number(section.thickness)
  const flatness = flatnessValue(draft.flatness)
  const flatnessChanged = flatness?.face !== recipe.flatness?.face || flatness?.tolerance !== recipe.flatness?.tolerance ||
    flatness?.original !== recipe.flatness?.original
  const { position } = proposal
  const changePosition = positionChanged(recipe.position, position) || position?.original !== recipe.position?.original
  const copy = taperCopy()
  const raisedFace = section.rfFace === 'none' ? undefined : {
    face: section.rfFace, diameter: Number(section.rfDiameter), height: Number(section.rfHeight),
  }
  const proposed = {
    ...recipe, additionalGroups: proposal.groups, holeCount, holeDiameter, pitchDiameter, startAngleDegrees, direction,
    thickness, flatness, position, blindHole, taperPin, counterbore, countersink, raisedFace,
  }
  const { blindChanged, counterboreChanged, countersinkChanged, pinChanged } = machiningChanges(recipe, proposed)
  const raisedFaceChanged = raisedFace?.face !== recipe.raisedFace?.face || raisedFace?.diameter !== recipe.raisedFace?.diameter ||
    raisedFace?.height !== recipe.raisedFace?.height
  const changed = proposal.changed || angleChanged || directionChanged ||
    holeCount !== recipe.holeCount || holeDiameter !== recipe.holeDiameter ||
    pitchDiameter !== recipe.pitchDiameter || thickness !== recipe.thickness ||
    pinChanged || blindChanged || counterboreChanged || countersinkChanged || raisedFaceChanged || flatnessChanged || changePosition
  const preview = !proposal.issue && changed ? previewSection(proposed, draft.selected) : undefined
  const issue = proposal.issue ?? preview?.issue
  const active = proposal.groups.find(group => group.id === draft.selected)
  const selected = active ? standaloneGroup(proposed, active) : proposed
  const sink = selected.countersink
  const calculatedDepth = sink && !issue ? displayedCountersinkDepth(sink, selected.holeDiameter) : undefined
  const sinkIssue = sink && issue && (anglePrecisionIssue(sink.angleDegrees) ?? countersinkIssue(sink, selected.holeDiameter, thickness))
  const recessIssue = sinkIssue && issue.endsWith(sinkIssue) ? issue : undefined
  const submit = async () => {
    if (busy.current.has(scope) || pending || issue || !changed) return
    const changes = {
      holeCount,
      ...(angleChanged && { startAngleDegrees }),
      ...(directionChanged && { direction }),
      ...((recipe.additionalGroups || proposal.changed) && { additionalGroups: proposal.groups }),
      ...(holeDiameter !== recipe.holeDiameter && { holeDiameter }),
      ...(pitchDiameter !== recipe.pitchDiameter && { pitchDiameter }),
      ...(thickness !== recipe.thickness && { thickness }),
      ...(flatnessChanged && { flatness: flatness ?? null }),
      ...(changePosition && { position: position ?? null }),
      ...(blindChanged && { blindHole: blindHole ?? null }),
      ...(pinChanged && { taperPin: taperPin ?? null }),
      ...(counterboreChanged && { counterbore: counterbore ?? null }),
      ...(countersinkChanged && { countersink: countersink ?? null }),
      ...(raisedFaceChanged && { raisedFace: raisedFace ?? null }),
    }
    const key = JSON.stringify(changes)
    const attempt = draft.attempt?.key === key ? draft.attempt : { key, requestId: randomUUID() }
    busy.current.add(scope)
    save({ ...draft, attempt, sending: true, error: undefined })
    try {
      await api.cadDrawing({ action: 'flange-revise', sessionId, jobId, ...changes, requestId: attempt.requestId })
      save(undefined)
    } catch (cause) {
      save({ ...draft, attempt, sending: false, error: drawingFailure(cause, '改图失败，已保留输入，请重试。') })
    } finally {
      busy.current.delete(scope)
    }
  }
  return <>{header}<form key={scope} className={fields.field} onSubmit={(event) => { event.preventDefault(); void submit() }}
    onKeyDown={(event) => {
      if (!event.currentTarget.contains(event.target as Node)) return
      if (event.key === 'Escape' && !event.defaultPrevented && !event.currentTarget.querySelector('[role="combobox"][aria-expanded="true"]')) {
        event.preventDefault()
        event.stopPropagation()
        cancel()
      }
    }}>
    <FlangeGroupFields draft={draft} save={save} pending={pending} calculatedDepth={calculatedDepth} recessIssue={recessIssue} />
    {selectedDraft.section.holeType === 'blind' && (selectedOriginal?.counterbore || selectedOriginal?.countersink) &&
      <span className={fields.hint}>改为盲孔将取消原沉孔。</span>}
    {selectedDraft.section.holeType === 'taperPin' && (selectedOriginal?.counterbore || selectedOriginal?.countersink) &&
      <span className={fields.hint}>{copy.replace}</span>}
    {!issue && selected.taperPin && <span className={fields.hint} role="status">{taperSizes(selected)}</span>}
    <FlatnessFields values={draft.flatness} focus={!!draft.focusFlatness} disabled={pending}
      originalReadOnly={Boolean(recipe.flatness?.original)} onChange={changeFlatness} />
    <PositionFields draft={draft} recipe={recipe} disabled={pending} save={save} />
    {issue && !recessIssue && <p className={fields.invalid} role="alert">{issue}</p>}
    {error && <p className={form.failed} role="alert">{error}</p>}
    <div className={fields.head}>
      {!issue && selected.holeCount > 1 && <span className={fields.hint}>间隔 {Number((360 / selected.holeCount).toFixed(4))}°</span>}
      {preview?.view && <FlangeDraftPreview recipe={proposed} view={preview.view} groupId={draft.selected} pending={pending} />}
    </div>
    <div className={form.footer}>
      <Button type="button" size="sm" variant="outline" onClick={cancel} disabled={pending}>取消</Button>
      <Button type="submit" size="sm" variant="primary" disabled={pending || Boolean(issue) || !changed}>
        {pending ? '生成中…' : '生成新版'}
      </Button>
    </div>
    {preview?.view?.section && <>
      <span className={fields.hint}>{copy.preview}{selected.blindHole?.face === 'back' && ' · 背面盲孔在端视图中以虚线表示'}
        {selected.taperPin?.face === 'back' && ' · ' + copy.hidden}</span>
      {!preview.view.position && <FlangeSectionPreview recipe={proposed} view={preview.view} />}
    </>}
    {preview?.view && <FlangeEndPreview recipe={proposed} view={preview.view} />}
  </form></>
}
