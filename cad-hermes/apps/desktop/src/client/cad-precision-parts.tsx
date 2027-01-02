import { useCallback, useState, type MouseEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Tag.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import type { PrecisionReview } from '../cad-precision-contract.ts'
import { location, PrecisionPreview } from './cad-precision-preview.tsx'
import { CadDisclosure, RestoreSelect } from './cad-restore-review-controls.tsx'

type Evidence = NonNullable<PrecisionReview['partEvidence']>
type Target = 'row' | 'serial' | 'arrow'
type Props = { sessionId: string; jobId: string; evidence: Evidence; zh: boolean }
type Part = NonNullable<ReturnType<typeof usePartLocation>>

/** Use a shared callout's own label and the verified parent arrow, never a second independent arrow. */
export function usePartLocation(evidence: Evidence, zh: boolean, alwaysVisible = false) {
  const [selected, setSelected] = useState<string>()
  const [requested, setRequested] = useState<Target | undefined>(alwaysVisible ? 'row' : undefined)
  const locate = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    const key = event.currentTarget.value
    if (key === 'row' || key === 'serial' || key === 'arrow') {
      setRequested(current => !alwaysVisible && current === key ? undefined : key)
    }
  }, [alwaysVisible])
  const { page, partRows, leaderCandidates, sharedLeaderCandidates = [] } = evidence
  const index = Math.max(0, partRows.findIndex(item => item.evidenceFingerprint === selected))
  const row = partRows[index]
  const missingCount = partRows.filter(item => item.quantity === null).length
  const locateMissing = useCallback(() => {
    const next = partRows.find((item, i) => i > index && item.quantity === null) ??
      partRows.find(item => item.quantity === null)
    if (!next) return
    setSelected(next.evidenceFingerprint)
    setRequested('row')
  }, [index, partRows])
  if (!row) return
  const unique = partRows.filter(item => item.serial === row.serial).length === 1
  const leaders = leaderCandidates.filter(item => item.serial === row.serial)
  const branches = sharedLeaderCandidates.filter(item => item.serial === row.serial)
  const linked = unique && leaders.length + branches.length === 1
  const branch = linked ? branches[0] : undefined
  const leader = branch ? leaderCandidates.find(item => item.evidenceFingerprint === branch.leaderFingerprint)
    : linked ? leaders[0] : undefined
  const anchor = row.tokens.find(token => token.text === row.serial)
  const arrowLabel = branch ? (zh ? '共用箭头' : 'Shared arrow') : (zh ? '箭头落点' : 'Arrow tip')
  const labels = { row: zh ? '明细行' : 'Parts list', serial: zh ? '图上序号' : 'Callout', arrow: arrowLabel }
  const origins = {
    row: anchor?.originRatio, serial: (branch ?? leader)?.token.originRatio, arrow: leader?.arrowOriginRatio,
  }
  const target = alwaysVisible && !leader ? 'row' : requested
  const focus = target && origins[target]
  const description = row.serial + ' · ' + row.name + (target ? ' · ' + labels[target] : '')
  const title = zh ? `装配明细 · ${partRows.length} 项` : `Assembly parts · ${partRows.length}`
  const choices = partRows.map(item => ({ value: item.evidenceFingerprint, label: item.serial + ' · ' + item.name }))
  const related = branch ? [branch.sharedWithSerial] :
    sharedLeaderCandidates.filter(item => item.sharedWithSerial === row.serial).map(item => item.serial)
  const path = leader?.pathOriginRatios
  const leaderPath = branch ? branch.pathOriginRatios && path && [...branch.pathOriginRatios, ...path.slice(2)] : path
  return { zh, page, row, index, choices, setSelected, title, labels, origins, target, focus, description, locate, related,
    leaderPath, locateMissing, missingCount: missingCount === partRows.length ? 0 : missingCount }
}

export function MissingQuantity({ part }: { part: Part }) {
  if (!part.missingCount) return null
  const located = part.missingCount === 1 && part.row.quantity === null && part.target === 'row'
  return <Button size="sm" variant="outline" disabled={located} onClick={part.locateMissing}>
    {part.zh ? '定位缺失数量' : 'Locate missing quantity'} · {part.missingCount}
  </Button>
}

export function PartPicker({ part }: { part: Part }) {
  return <RestoreSelect label={part.zh ? '部件序号' : 'Part number'} value={part.row.evidenceFingerprint}
    choices={part.choices} onChange={part.setSelected} />
}

export function PartStatus({ part }: { part: Part }) {
  const { zh, row, origins, related } = part
  const missing = zh ? '待核对' : 'Unverified'
  const hint = origins.arrow
    ? (zh ? '引线与部件轮廓待核对' : 'Verify the leader and part outline')
    : (zh ? '未找到唯一引线，请对照明细行' : 'No unique leader. Check the parts list.')
  return <div className="halv-restore-toolbar" role="status">
    {row.partCode && <Tag tone="neutral">{zh ? '代号' : 'Part code'} {row.partCode}</Tag>}
    {row.drawingNumber && <Tag tone="neutral">{zh ? '图号' : 'Drawing number'} {row.drawingNumber}</Tag>}
    <Tag tone={row.material ? 'neutral' : 'warning'}>{zh ? '材料' : 'Material'} {row.material ?? missing}</Tag>
    <Tag tone={row.quantity ? 'neutral' : 'warning'}>{zh ? '数量' : 'Quantity'} {row.quantity ?? missing}</Tag>
    <span className={fields.hint}>{related.length && origins.arrow
      ? (zh ? `与 ${related.join('、')} 号共用引线，部件轮廓待核对` : `Leader shared with ${related.join(', ')}. Verify the outline.`)
      : hint}</span>
  </div>
}

export function PartTargets({ part }: { part: Part }) {
  const { zh, labels, origins, target, locate } = part
  return <div className="halv-restore-toolbar" role="group" aria-label={zh ? '定位原图' : 'Locate on PDF'}>
    {(['row', 'serial', 'arrow'] as const).map((key) => {
      const active = target === key && Boolean(origins[key])
      return <Button key={key} size="sm" variant={active ? 'primary' : 'outline'}
        disabled={!origins[key]} aria-pressed={active} value={key} onClick={locate}>{labels[key]}</Button>
    })}
  </div>
}

export function PrecisionParts({ sessionId, jobId, evidence, zh }: Props) {
  const part = usePartLocation(evidence, zh)
  if (!part) return null
  return <CadDisclosure title={part.title} bodyClassName="halv-restore-body">
    <div className="halv-restore-toolbar">
      <PartPicker part={part} />
      <MissingQuantity part={part} />
      <span className={fields.hint}>{zh ? `PDF 第 ${part.page} 页` : `PDF page ${part.page}`}</span>
    </div>
    <PartStatus part={part} />
    <PartTargets part={part} />
    {part.focus && <PrecisionPreview sessionId={sessionId} jobId={jobId} zh={zh}
      description={part.description} focus={location({ page: part.page, originRatio: part.focus })} />}
  </CadDisclosure>
}
