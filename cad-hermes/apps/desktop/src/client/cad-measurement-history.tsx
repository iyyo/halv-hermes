/** Observations and their saved design snapshots for one workpiece and measurement point. */
import { useCallback, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { DisclosureRow } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DisclosureRow.tsx'
import { IconInfoOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Tag.tsx'
import quote from '@deepseek-ai/dsh-client-ui-primitives/src/client/QuotePreview.module.css'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import form from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/SettingsForm.module.css'
import type { MeasurementDesign, MeasurementPage, MeasurementRecord } from '../cad-measurement-contract.ts'
import { threadGauge } from '../cad-thread-statement.ts'
import { controlLabel } from '../cad-inspection-contract.ts'

const copy = {
  first: '首测', repeat: '复测', pending: '待复核', empty: '暂无实测记录', previous: '上一页', next: '下一页',
  operator: '测量人', timeZone: '北京时间', gaugeId: '编号', validUntil: '有效期至', environment: '测量环境',
  go: '通端', noGo: '止端', pass: '通过', blocked: '不通过',
  nominal: '名义值', cad: 'CAD 回读', drawingValue: '图纸标注值', missing: '待回读',
  pitch: '螺距', threadNote: '螺纹代号标注',
  source: '图纸依据', lower: '下限', upper: '上限', handle: '句柄', rule: '规则版本', raw: '回读原值',
} as const
const reasons: Record<MeasurementRecord['reason'], string> = {
  EXPIRED: '量具已过期', UNKNOWN_CALIBRATION: '量具有效期未填写', RULE_PENDING: '判定规则待签核',
}
const timestamp = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})
const cadReading = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 9, useGrouping: false })

function observation({ input, design }: MeasurementRecord) {
  const { reading } = input
  if (reading.kind === 'NUMBER') return reading.value + ' ' + design.unit
  const go = reading.go ? copy.pass : copy.blocked
  const noGo = reading.noGo ? copy.pass : copy.blocked
  return copy.go + ' ' + go + ' · ' + copy.noGo + ' ' + noGo
}

function DesignEvidence({ design }: { design: MeasurementDesign }) {
  const [open, setOpen] = useState(false)
  const toggle = useCallback(() => { setOpen(value => !value) }, [])
  const { lowerLimit, upperLimit, cadValue, unit } = design
  return <DisclosureRow title={copy.source} icon={<IconInfoOutlineRegular size={14} />}
    expandable expandOnRowClick open={open} onToggle={toggle}>
    <div className={quote.summaryBody}>
      <p className={fields.hint}>{design.statement} · {design.positionLabel}</p>
      {lowerLimit !== null && <p className={fields.hint}>{copy.lower} {lowerLimit} {unit}</p>}
      {upperLimit !== null && <p className={fields.hint}>{copy.upper} {upperLimit} {unit}</p>}
      {cadValue !== null && cadReading.format(cadValue) !== String(cadValue) &&
        <p className={fields.hint}>{copy.raw} {cadValue} {unit}</p>}
      {design.handle && <p className={fields.hint}>{copy.handle} {design.handle}</p>}
      <p className={fields.hint}>{copy.rule} {design.ruleVersion}</p>
    </div>
  </DisclosureRow>
}

function ObservationRow({ record }: { record: MeasurementRecord }) {
  const { input, design, operatorId, createdAt, previousId, reason } = record
  const specification = threadGauge(design)?.specification
  const surface = design.part === 'stem' && design.dimensionId === design.featureId + '-roughness'
  const control = controlLabel(design.part, design.dimensionId)
  const cad = design.cadValue === null ? copy.missing : cadReading.format(design.cadValue) + ' ' + design.unit
  return <article className={fields.field}>
    <div className={fields.head}>
      <Tag tone="neutral">{previousId === null ? copy.first : copy.repeat}</Tag>
      <span className={fields.label}><span className={quote.summaryBody}>{observation(record)}</span></span>
      <Tag tone="warning">{copy.pending}</Tag>
    </div>
    <div className={quote.summaryBody}>
      <p className={fields.hint}>{reasons[reason]}</p>
      {specification
        ? <p className={fields.hint}>
          {copy.pitch} {design.nominal} {design.unit} · {copy.threadNote}
          {!input.instrument.includes(specification) && ' ' + specification}
        </p>
        : <p className={fields.hint}>
          {control ?? copy.nominal} {design.nominal} {design.unit} · {surface || control ? copy.drawingValue : copy.cad} {cad}
        </p>}
      <p className={fields.hint}>
        {input.instrument} · {copy.gaugeId} {input.gaugeId}
        {input.validUntil && <> · {copy.validUntil} {input.validUntil}</>}
      </p>
      {input.environment && <p className={fields.hint}>{copy.environment} {input.environment}</p>}
      <p className={fields.hint}>
        {copy.operator} {operatorId} · {copy.timeZone} <time dateTime={createdAt}>{timestamp.format(new Date(createdAt))}</time>
      </p>
    </div>
    <DesignEvidence design={design} />
  </article>
}

type Props = { page: MeasurementPage; onPage: (page: number) => void; disabled: boolean }

/**
 * @param props Current server page, requested page callback and navigation lock.
 * @returns Original observations in server order with the review reason recorded at submission.
 */
export function MeasurementHistory({ page, onPage, disabled }: Props) {
  const { rows, total, page: current } = page
  const pages = Math.ceil(total / 10)
  const previous = useCallback(() => { onPage(current - 1) }, [current, onPage])
  const next = useCallback(() => { onPage(current + 1) }, [current, onPage])
  if (!total) return <p className={fields.hint}>{copy.empty}</p>
  return <div className={form.form}>
    {pages > 1 && <div className={fields.head}>
      <Button size="sm" disabled={disabled || current <= 1} onClick={previous}>{copy.previous}</Button>
      <span className={fields.hint}>{current} / {pages}</span>
      <Button size="sm" disabled={disabled || current >= pages} onClick={next}>{copy.next}</Button>
    </div>}
    {rows.map(row => <ObservationRow key={row.id} record={row} />)}
  </div>
}
