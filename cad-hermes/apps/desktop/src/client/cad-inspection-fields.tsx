/** Inspection details for the drawing and measurement position selected by the workspace. */
import { useCallback, useState, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { DesktopSettingsSelect } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import { DisclosureRow } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DisclosureRow.tsx'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Tag.tsx'
import { IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular,
  IconInfoOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import form from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/SettingsForm.module.css'
import { controlLabel, type InspectionItem, type InspectionPosition, type InspectionSheet } from '../cad-inspection-contract.ts'
import { independentThreadStatement } from '../cad-thread-statement.ts'
import type { StemRecipe } from '../cad-stem-model.ts'
import { datumRoles, datumText } from './cad-stem-datums.ts'
import { MeasurementEntry, type MeasurementContext } from './cad-measurement-entry.tsx'
import { BalloonWorkspace } from './cad-balloon-workspace.tsx'

interface InspectionProps {
  stem?: StemRecipe
  measurement?: MeasurementContext
  sheet: InspectionSheet
  item: InspectionItem
  position: InspectionPosition | undefined
  onItem: (id: string) => void
  onPosition: (id: string) => void
}

const copy = {
  item: '检验特性', previous: '上一项', next: '下一项', position: '测点', choose: '选择测点',
  nominal: '名义值', readback: 'CAD 回读', pending: '待回读', reference: '参考尺寸',
  annotation: '标注方式', angleNote: '锥角文字标注', drawingValue: '图纸标注值',
  tolerance: '公差', sample: '样例待核', review: '待核', lower: '下限', upper: '上限',
  threadGrade: '螺纹等级', threadNote: '螺纹代号标注',
  center: '圆心 X / Y', actual: '现场实测', unmeasured: '未测', evidence: '来源依据',
  original: '原注法', source: '参数来源', toleranceSource: '公差来源', views: '视图',
  entity: '图元', handle: '句柄', anchor: '标注点 X / Y', rule: '规则版本', status: '复核状态',
} as const

function quantity(value: number, unit: string, format?: Intl.NumberFormat) {
  const text = format?.format(value) ?? String(value)
  return text + (unit === '°' ? '' : ' ') + unit
}

// DWG verification resolves 1e-9 in the reported unit. Format only the displayed observation.
const cadReading = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 9, useGrouping: false })
const coordinate = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 6, useGrouping: false })
function point(values: [number, number]) {
  return values.map(value => coordinate.format(Math.abs(value) < 0.0000005 ? 0 : value)).join(' / ') + ' mm'
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return <>
    <dt className={fields.hint}>{label}</dt>
    <dd className={fields.label}>{children}</dd>
  </>
}

function ItemPicker({ sheet, item, onItem }: Pick<InspectionProps, 'sheet' | 'item' | 'onItem'>) {
  const rows = sheet.characteristics
  const index = rows.findIndex(row => row.id === item.id)
  const previous = rows[index - 1]
  const next = rows[index + 1]
  const goBack = useCallback(() => { if (previous) onItem(previous.id) }, [previous, onItem])
  const goNext = useCallback(() => { if (next) onItem(next.id) }, [next, onItem])
  const counts = new Map<string, number>()
  for (const row of rows) counts.set(row.name, (counts.get(row.name) ?? 0) + 1)
  const choices = rows.map((row) => {
    const view = row.views.at(-1)
    const label = view && counts.get(row.name) !== 1 ? row.name + ' · ' + view : row.name
    return { value: row.id, label }
  })
  return <div className={fields.head}>
    <Button size="sm" aria-label={copy.previous} disabled={!previous} onClick={goBack}
      icon={<IconChevronLeftOutlineRegular size={16} />} />
    <div className={fields.label}>
      <div className={form.form}>
        <DesktopSettingsSelect label={copy.item} value={item.id} choices={choices} onChange={onItem} />
      </div>
    </div>
    <Button size="sm" aria-label={copy.next} disabled={!next} onClick={goNext}
      icon={<IconChevronRightOutlineRegular size={16} />} />
  </div>
}

// 旧图把整条螺纹注法及等级复制到了每项加工尺寸。仅转换面板显示，原注法仍可在来源依据中核对。
function threadDisplay(sheet: InspectionSheet, item: InspectionItem) {
  if (sheet.part !== 'stem' || !/^stem\.segments\[\d+\]\.thread\./u.test(item.source.path)) return
  const grade = item.designation
  if (!grade || !/^(?:[1-9][A-Za-z]){1,2}$/u.test(grade)) return
  const pitch = item.source.path.endsWith('.pitch')
  return { statement: independentThreadStatement(item), grade: pitch ? grade : null }
}

function Limits({ item, thread }: { item: InspectionItem; thread: ReturnType<typeof threadDisplay> }) {
  const { designation, lowerLimit, upperLimit, unit } = item
  const hasLimits = lowerLimit !== null || upperLimit !== null
  return <>
    {thread?.grade && <Detail label={copy.threadGrade}>{thread.grade}</Detail>}
    <Detail label={copy.tolerance}>
      <span className={fields.badges}>
        {!thread && designation}
        <Tag tone="warning">{lowerLimit !== null && upperLimit !== null ? copy.sample : copy.review}</Tag>
      </span>
    </Detail>
    {hasLimits && <>
      <Detail label={copy.lower}>{lowerLimit === null ? copy.review : quantity(lowerLimit, unit)}</Detail>
      <Detail label={copy.upper}>{upperLimit === null ? copy.review : quantity(upperLimit, unit)}</Detail>
    </>}
  </>
}

type Projection = NonNullable<InspectionPosition['projections']>[number]

function projectionLabel({ name, kind }: Projection) {
  if (kind === 'axis') return 'A-A 过轴'
  if (kind === 'offset') return 'A-A 偏切'
  if (kind === 'detail') return '共用详图'
  return name
}

function positionViews(position: InspectionPosition) {
  const projections = position.projections ?? []
  const names = projections.filter(view => view.kind !== 'detail').map(projectionLabel)
  if (position.sectionMissed) names.push('A-A 未剖到')
  names.push(...projections.filter(view => view.kind === 'detail').map(projectionLabel))
  return names.join('、')
}

function Evidence({ item, sheet, position }: Pick<InspectionProps, 'item' | 'sheet' | 'position'>) {
  const [open, setOpen] = useState(false)
  const toggle = useCallback(() => { setOpen(value => !value) }, [])
  const { source, readback } = item
  return <DisclosureRow title={copy.evidence} icon={<IconInfoOutlineRegular size={14} />}
    expandable expandOnRowClick open={open} onToggle={toggle}>
    <dl className={fields.field}>
      {source.original && <Detail label={copy.original}>{source.original}</Detail>}
      <Detail label={copy.source}>{source.path}</Detail>
      {item.toleranceSource && <Detail label={copy.toleranceSource}>{item.toleranceSource}</Detail>}
      {position ? position.projections?.map(view => <Detail key={view.viewId} label={view.name + ' · 图元 ID'}>
        {view.entityIds.join('、')}
      </Detail>) : <Detail label={copy.views}>{item.views.join('、')}</Detail>}
      <Detail label={copy.entity}>{item.dimensionId}</Detail>
      {readback && <>
        <Detail label={copy.handle}>{readback.handle}</Detail>
        <Detail label={copy.anchor}>{point(readback.anchor)}</Detail>
      </>}
      <Detail label={copy.rule}>{sheet.ruleVersion}</Detail>
      <Detail label={copy.status}>{item.review}</Detail>
    </dl>
    <span className={fields.hint}>{source.status}</span>
  </DisclosureRow>
}

/**
 * @param props Current revision, selected requirement and callbacks accepting manifest IDs.
 * @returns Drawing requirements, independent CAD readings and the selected inspection position.
 */
export function InspectionFields({ sheet, stem, item, position, onItem, onPosition, measurement }: InspectionProps) {
  const { readback, positions, reference, unit } = item
  const thread = threadDisplay(sheet, item)
  const angleNote = item.textOnly && (sheet.part === 'stem' ? '详图角度文字标注' : copy.angleNote)
  const threadNote = thread?.grade && !readback && item.dimensionId.endsWith('-thread-note-1')
  const surface = sheet.part === 'stem' && item.dimensionId === item.featureId + '-roughness'
  const control = controlLabel(sheet.part, item.dimensionId)
  const located = sheet.part === 'flange' && !reference && (position?.projections?.length || position?.sectionMissed)
    ? position : undefined
  return <div className={form.form}>
    <ItemPicker key={'item/' + sheet.versionId} sheet={sheet} item={item} onItem={onItem} />
    <div className={fields.field}>
      <div className={fields.head}>
        <span className={fields.label}>{thread?.statement ?? item.statement}</span>
        {reference && <Tag tone="info">{copy.reference}</Tag>}
      </div>
    </div>
    <dl className={fields.field}>
      <Detail label={control ?? copy.nominal}>{quantity(item.nominal, unit)}</Detail>
      {angleNote || threadNote
        ? <Detail label={copy.annotation}>{threadNote ? copy.threadNote : angleNote}</Detail>
        : <Detail label={surface || control ? copy.drawingValue : copy.readback}>
          {readback ? quantity(readback.value, unit, cadReading) : copy.pending}
        </Detail>}
      {control && <Detail label="检验规则"><Tag tone="warning">{item.review}</Tag></Detail>}
      {!reference && !control && <Limits item={item} thread={thread} />}
      {stem?.datums && datumRoles.map(([role, label]) =>
        <Detail key={role} label={label}>{datumText(stem, role)}</Detail>)}
    </dl>
    {!reference && <dl className={fields.field}>
      {positions.length > 1 ? <Detail label={copy.position}>
        <DesktopSettingsSelect key={sheet.versionId + '/' + item.id} label={copy.position}
          value={position?.id ?? null} placeholder={copy.choose} onChange={onPosition}
          choices={positions.map(row => ({ value: row.id, label: row.label }))} />
      </Detail> : position && <Detail label={copy.position}>{position.label}</Detail>}
      {position?.center && <Detail label={copy.center}>{point(position.center)}</Detail>}
      {located && <Detail label="测点视图">{positionViews(located)}</Detail>}
      <Detail label={copy.actual}>
        {measurement && position
          ? <MeasurementEntry {...measurement} sheet={sheet} item={item} position={position} />
          : <Tag tone="neutral">{copy.unmeasured}</Tag>}
      </Detail>
    </dl>}
    <Evidence item={item} sheet={sheet} position={located} />
    {measurement && <BalloonWorkspace key={'balloons/' + sheet.versionId} api={measurement.api}
      sessionId={measurement.sessionId} jobId={sheet.versionId} initialItem={item.id} initialPoint={position?.id} />}
  </div>
}
