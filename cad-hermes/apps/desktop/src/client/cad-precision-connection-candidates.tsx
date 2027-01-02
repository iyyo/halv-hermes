import { useCallback, useEffect, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import { RestoreSelect } from './cad-restore-review-controls.tsx'
import { viewName } from './cad-precision-connection-labels.ts'
import type { PrecisionReview, ProjectionCandidate, ProjectionDecision, SectionBindingDecision, SectionRegionCategory, SectionRegionDecision } from '../cad-precision-contract.ts'

type Geometry = NonNullable<PrecisionReview['connectionGeometry']>
type SectionEvidence = NonNullable<Geometry['pdfSectionEvidence']>
type Region = NonNullable<Geometry['sectionView']['regions']>[number]
type RegionBinding = NonNullable<SectionEvidence['regionBindings']>[number]
export type ProjectionEdit = { id: string; evidenceFingerprint: string; status: ProjectionDecision['status'] | 'pending' }
export type SectionBindingEdit = { handle: string; evidenceFingerprint: string; status: SectionBindingDecision['status'] | 'pending'; candidateIndex?: number }
export type SectionRegionEdit = { regionId: string; evidenceFingerprint: string; status: SectionRegionDecision['status'] | 'pending'; category?: SectionRegionCategory; candidateIndex?: number }

const categoryChoices: { value: SectionRegionCategory; label: string }[] = [
  { value: 'material', label: '基体材料' },
  { value: 'void', label: '孔腔 / 空腔' },
  { value: 'shaft', label: '轴 / 杆件' },
  { value: 'fastener', label: '紧固件' },
  { value: 'adjacent-part', label: '相邻件' },
  { value: 'unknown', label: '待确认类别' },
]

const matchLabels = { matched: '已匹配', ambiguous: '待选取', unmatched: '未匹配' }
const regionKinds = { material: '材料候选', void: '空腔候选', unknown: '类别待定' }

function decisionLabel(status: 'accepted' | 'rejected' | 'pending', zh: boolean) {
  return status === 'accepted' ? (zh ? '已确认' : 'Confirmed')
    : status === 'rejected' ? (zh ? '已拒绝' : 'Rejected') : (zh ? '待核对' : 'Pending')
}

function decisionState(pending: ProjectionEdit['status'] | undefined, failed: boolean, current: ProjectionEdit['status']) {
  if (pending) return 'ongoing'
  if (failed) return 'error'
  return current === 'accepted' ? 'done' : 'warning'
}

function initialCategory(region: Region): SectionRegionCategory {
  return region.category ?? (region.kind === 'material' || region.kind === 'void' ? region.kind : 'unknown')
}

function formatBounds(bounds: readonly number[]) {
  return bounds.map(item => Number(item.toFixed(2))).join(', ')
}

function candidateChoices(indices: readonly number[], zh: boolean) {
  return indices.map(index => ({ value: String(index), label: zh ? `PDF 候选 ${index + 1}` : `PDF candidate ${index + 1}` }))
}

export function SectionBindingRow({ binding, decision, disabled, save, zh }: {
  binding: SectionEvidence['bindings'][number]
  decision: SectionBindingDecision | undefined
  disabled: boolean
  save: (edit: SectionBindingEdit) => Promise<boolean>
  zh: boolean
}) {
  const [pending, setPending] = useState<SectionBindingEdit['status']>()
  const [candidateIndex, setCandidateIndex] = useState<number | undefined>(decision?.candidateIndex)
  const [failed, setFailed] = useState(false)
  useEffect(() => { setCandidateIndex(decision?.candidateIndex) }, [binding.evidenceFingerprint, decision?.candidateIndex])
  const current = decision?.status ?? 'pending'
  const selectedCandidateIndex = candidateIndex ?? (binding.candidateIndices.length === 1 ? binding.candidateIndices[0] : undefined)
  const canAccept = binding.status !== 'unmatched' && selectedCandidateIndex !== undefined
  const next = current === 'pending' ? (canAccept ? 'accepted' : 'rejected') : 'pending'
  const label = current !== 'pending' ? (zh ? '恢复待核' : 'Return to pending')
    : next === 'accepted' ? (zh ? '确认绑定' : 'Confirm binding') : (zh ? '拒绝候选' : 'Reject candidate')
  const selectCandidate = useCallback((value: string) => { setCandidateIndex(Number(value)); setFailed(false) }, [])
  const change = useCallback(() => {
    if (disabled || pending) return
    setPending(next)
    setFailed(false)
    const selected = next === 'pending' || binding.candidateIndices.length === 1 ? undefined : selectedCandidateIndex
    void save({ handle: binding.handle, evidenceFingerprint: binding.evidenceFingerprint, status: next,
      ...(selected === undefined ? {} : { candidateIndex: selected }) }).then((accepted) => {
      setFailed(!accepted)
      setPending(undefined)
    })
  }, [binding, disabled, next, pending, save, selectedCandidateIndex])
  const state = decisionState(pending, failed || binding.status === 'unmatched', current)
  return <div className="halv-restore-toolbar" role="group" aria-label={(zh ? '剖视线 ' : 'Section line ') + binding.handle}
    aria-busy={Boolean(pending)} aria-disabled={disabled}>
    <StateDot state={state} />
    <span className={fields.hint}>{zh ? '剖视线' : 'Section line'} {binding.handle}</span>
    <span className={fields.hint}>{zh ? matchLabels[binding.status] : binding.status} · {zh ? '候选' : 'Candidates'} {binding.candidateIndices.length}</span>
    {binding.candidateIndices.length > 1 && <RestoreSelect<string>
      label={(zh ? '剖视线 ' : 'Section line ') + binding.handle + (zh ? ' 候选' : ' candidate')}
      choices={candidateChoices(binding.candidateIndices, zh)} value={candidateIndex === undefined ? null : String(candidateIndex)}
      placeholder={zh ? '选择 PDF 候选' : 'Select a PDF candidate'}
      disabled={disabled || Boolean(pending) || current !== 'pending'} onChange={selectCandidate} />}
    {binding.candidateIndices.length > 1 && current === 'pending' && selectedCandidateIndex === undefined &&
      <span className={fields.invalid}>{zh ? '选择一个 PDF 候选后可确认。' : 'Select a PDF candidate before confirming.'}</span>}
    <span className={fields.hint}>{decisionLabel(current, zh)}</span>
    <Button size="sm" variant={current === 'pending' ? 'primary' : 'outline'} disabled={disabled || Boolean(pending)}
      aria-busy={Boolean(pending)} onClick={change}>{pending ? (zh ? '保存中' : 'Saving') : label}</Button>
    {failed && <span className={fields.invalid} role="alert">{zh ? '绑定确认保存失败，请重试。' : 'Could not save the section binding. Retry.'}</span>}
  </div>
}

export function ProjectionCandidateRow({ candidate, decision, disabled, save, zh, profile = false }: {
  candidate: ProjectionCandidate
  profile?: boolean
  decision: ProjectionDecision | undefined
  disabled: boolean
  save: (edit: ProjectionEdit) => Promise<boolean>
  zh: boolean
}) {
  const [pending, setPending] = useState<ProjectionEdit['status']>()
  const [failed, setFailed] = useState(false)
  const current = decision?.status ?? 'pending'
  const editable = Boolean(candidate.id && candidate.evidenceFingerprint)
  const change = useCallback((next: ProjectionEdit['status']) => {
    if (disabled || pending || !editable || !candidate.id || !candidate.evidenceFingerprint) return
    setPending(next)
    setFailed(false)
    void save({ id: candidate.id, evidenceFingerprint: candidate.evidenceFingerprint, status: next }).then((ok) => {
      setFailed(!ok)
      setPending(undefined)
    })
  }, [candidate, disabled, editable, pending, save])
  const state = decisionState(pending, failed, current)
  const accept = useCallback(() => { change('accepted') }, [change])
  const reject = useCallback(() => { change('rejected') }, [change])
  const restore = useCallback(() => { change('pending') }, [change])
  return <div className="halv-restore-toolbar">
    <StateDot state={state} />
    <span className={fields.hint}>{zh
      ? `投影关系 ${viewName(candidate.sourceView, profile)} → ${viewName(candidate.targetView, profile)}`
      : `Projection ${candidate.sourceView} → ${candidate.targetView}`}</span>
    <span className={fields.hint}>{candidate.axis.toUpperCase()} · {zh ? '关联' : 'Links'} {candidate.evidence.links?.length ?? 0}</span>
    <span className={fields.hint}>{decisionLabel(current, zh)}</span>
    {current === 'pending' ? <>
      <Button size="sm" variant="primary" disabled={disabled || Boolean(pending) || !editable}
        aria-busy={pending === 'accepted'} onClick={accept}>{pending === 'accepted' ? (zh ? '保存中' : 'Saving') : (zh ? '确认投影' : 'Confirm projection')}</Button>
      <Button size="sm" variant="outline" disabled={disabled || Boolean(pending) || !editable}
        aria-busy={pending === 'rejected'} onClick={reject}>{pending === 'rejected' ? (zh ? '保存中' : 'Saving') : (zh ? '拒绝候选' : 'Reject candidate')}</Button>
    </> : <Button size="sm" variant="outline" disabled={disabled || Boolean(pending) || !editable}
      aria-busy={Boolean(pending)} onClick={restore}>{pending ? (zh ? '保存中' : 'Saving') : (zh ? '恢复待核' : 'Return to pending')}</Button>}
    {!editable && <span className={fields.invalid}>{zh ? '旧记录缺少投影指纹，请重新读图。' : 'Reload this drawing to review the projection fingerprint.'}</span>}
    {failed && <span className={fields.invalid} role="alert">{zh ? '投影确认保存失败，请重试。' : 'Could not save the projection review. Retry.'}</span>}
  </div>
}

export function SectionRegionRow({ region, binding, decision, disabled, save, zh }: {
  region: Region
  binding: RegionBinding | undefined
  decision: SectionRegionDecision | undefined
  disabled: boolean
  save: (edit: SectionRegionEdit) => Promise<boolean>
  zh: boolean
}) {
  const [pending, setPending] = useState<SectionRegionEdit['status']>()
  const [candidateIndex, setCandidateIndex] = useState<number | undefined>(decision?.candidateIndex)
  const [category, setCategory] = useState<SectionRegionCategory>()
  const [failed, setFailed] = useState(false)
  useEffect(() => { setCandidateIndex(decision?.candidateIndex) }, [binding?.evidenceFingerprint, decision?.candidateIndex])
  const current = decision?.status ?? 'pending'
  const selectedCategory = decision?.category ?? category ?? initialCategory(region)
  const selectedCandidateIndex = candidateIndex ?? (binding?.candidateIndices.length === 1 ? binding.candidateIndices[0] : undefined)
  const bestCandidate = binding?.candidates?.find(item => item.index === selectedCandidateIndex) ?? binding?.candidates?.[0]
  const editable = Boolean(binding?.evidenceFingerprint)
  const canAccept = binding?.status !== 'unmatched' && selectedCandidateIndex !== undefined && selectedCategory !== 'unknown'
  const next = current === 'pending' ? (canAccept ? 'accepted' : 'rejected') : 'pending'
  const selectCandidate = useCallback((value: string) => { setCandidateIndex(Number(value)); setFailed(false) }, [])
  const change = useCallback(() => {
    if (disabled || pending || !binding?.evidenceFingerprint) return
    setPending(next)
    setFailed(false)
    const selected = next === 'pending' || binding.candidateIndices.length === 1 ? undefined : selectedCandidateIndex
    const edit: SectionRegionEdit = {
      regionId: region.id, evidenceFingerprint: binding.evidenceFingerprint, status: next, category: selectedCategory,
      ...(selected === undefined ? {} : { candidateIndex: selected }),
    }
    void save(edit).then((ok) => {
      setFailed(!ok)
      setPending(undefined)
    })
  }, [binding, disabled, next, pending, region.id, save, selectedCandidateIndex, selectedCategory])
  const state = decisionState(pending, failed, current)
  return <div className="halv-restore-toolbar" role="group" aria-label={(zh ? '剖面区域 ' : 'Section region ') + region.id}
    aria-busy={Boolean(pending)} aria-disabled={disabled}>
    <StateDot state={state} />
    <span className={fields.hint}>{zh ? '剖面区域 ' + region.id.replace(/^section-region-/u, '') : 'Section region ' + region.id}</span>
    <span className={fields.hint}>{zh ? regionKinds[region.kind] : region.kind} · {zh ? '边线' : 'Edges'} {region.handles.length} · {zh ? 'PDF 候选' : 'PDF candidates'} {binding?.candidateIndices.length ?? 0}</span>
    {bestCandidate && <span className={fields.hint}>
      {zh ? `最优候选 [${formatBounds(bestCandidate.bounds)}] · 面积误差 ${(bestCandidate.areaError * 100).toFixed(2)}%`
        : `Best candidate [${formatBounds(bestCandidate.bounds)}] · area error ${(bestCandidate.areaError * 100).toFixed(2)}%`}
    </span>}
    {binding && binding.candidateIndices.length > 1 && <RestoreSelect<string>
      label={(zh ? '剖面区域 ' : 'Section region ') + region.id + (zh ? ' PDF 候选' : ' PDF candidate')}
      choices={candidateChoices(binding.candidateIndices, zh)} value={candidateIndex === undefined ? null : String(candidateIndex)}
      placeholder={zh ? '选择 PDF 候选' : 'Select a PDF candidate'}
      disabled={disabled || Boolean(pending) || current !== 'pending'} onChange={selectCandidate} />}
    {binding && binding.candidateIndices.length > 1 && current === 'pending' && selectedCandidateIndex === undefined &&
      <span className={fields.invalid}>{zh ? '选择一个 PDF 候选后可确认。' : 'Select a PDF candidate before confirming.'}</span>}
    <RestoreSelect<SectionRegionCategory> label={zh ? '工程类别' : 'Engineering category'} choices={categoryChoices}
      value={selectedCategory} disabled={disabled || Boolean(pending) || current !== 'pending' || !editable} onChange={setCategory} />
    <span className={fields.hint}>{decisionLabel(current, zh)}</span>
    <Button size="sm" variant={current === 'pending' ? 'primary' : 'outline'} disabled={disabled || Boolean(pending) || !editable}
      aria-busy={Boolean(pending)} onClick={change}>{pending ? (zh ? '保存中' : 'Saving') : current === 'pending'
        ? (canAccept ? (zh ? '确认区域' : 'Confirm region') : (zh ? '拒绝候选' : 'Reject candidate'))
        : (zh ? '恢复待核' : 'Return to pending')}</Button>
    {failed && <span className={fields.invalid} role="alert">{zh ? '剖面区域保存失败，请重试。' : 'Could not save the section region review. Retry.'}</span>}
  </div>
}
