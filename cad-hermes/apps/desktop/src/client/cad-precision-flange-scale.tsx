/** Read-only evidence for the scale of an inch-dimensioned flange. */
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import type { PrecisionReview } from '../cad-precision-contract.ts'
import { CadDisclosure } from './cad-restore-review-controls.tsx'

type Props = { evidence: NonNullable<PrecisionReview['flangeScale']>; zh: boolean }
type Side = NonNullable<Props['evidence']['side']>

function display(value: number) {
  return String(Number(value.toPrecision(10)))
}

function SideView({ side, zh }: { side: Side; zh: boolean }) {
  const { scale, profileHandles, thickness, faceDiameter, faceHeight } = side
  const rows = [
    { label: zh ? '基体净厚' : 'Body thickness', reading: thickness },
    { label: zh ? '凸台直径' : 'Raised face diameter', reading: faceDiameter },
    { label: zh ? '凸台高度' : 'Raised face height', reading: faceHeight },
  ].map(({ label, reading }) => ({
    label, reading, geometry: display(reading.raw / scale),
    geometryMm: display(reading.raw / scale * 25.4), annotationMm: display(reading.value * 25.4),
  }))
  return <>
    <div className={fields.head}>
      <StateDot state="warning" />
      <span className={fields.label}>{zh ? '侧视图待核' : 'Side view pending review'}</span>
      <span className={fields.hint}>{zh ? '图面' : 'Drawing'} ×{display(scale)}</span>
    </div>
    {rows.map(({ label, geometryMm, annotationMm }) => geometryMm !== annotationMm &&
      <span key={label} className={fields.label}>{zh
        ? `${label}需人工核对：几何 ${geometryMm} mm，标注 ${annotationMm} mm。`
        : `Verify ${label.toLowerCase()} manually. Geometry ${geometryMm} mm, annotation ${annotationMm} mm.`}</span>)}
    <CadDisclosure title={zh ? '查看侧视图换算与句柄依据' : 'Side view conversions and source handles'}
      bodyClassName="halv-restore-body">
      <span className={fields.hint}>{zh ? '图面值' : 'Drawing value'} ÷ {display(scale)} = {zh ? '几何英寸值' : 'Geometry in inches'}</span>
      {rows.map(({ label, reading, geometry, geometryMm, annotationMm }) => (
        <div className={fields.field} key={label}>
          <span className={fields.label}>{label} · {zh ? '图面' : 'Drawing'} {display(reading.raw)}</span>
          <span className={fields.label}>{zh ? '几何' : 'Geometry'} {geometry} in = {geometryMm} mm</span>
          <span className={fields.label}>
            {zh ? '标注' : 'Annotation'} {reading.value.toFixed(reading.decimals)} in = {annotationMm} mm
          </span>
          {geometryMm !== annotationMm && <span className={fields.hint}>
            {zh ? '差值' : 'Difference'} {display(Math.abs(reading.raw / scale - reading.value) * 25400)} μm
          </span>}
          <div className="halv-restore-toolbar">
            <span className={fields.hint}>{zh ? '块参照句柄' : 'Insert handle'} {reading.insertHandle}</span>
            <span className={fields.hint}>{zh ? '文字句柄' : 'Text handle'} {reading.textHandle}</span>
          </div>
        </div>
      ))}
      <span className={fields.hint}>{zh ? '轮廓 INSERT 句柄' : 'Profile INSERT handles'} {profileHandles.join(zh ? '、' : ', ')}</span>
    </CadDisclosure>
  </>
}

/** @param props Source geometry and annotation readings. @returns Pending scale and traceable diameter conversions. */
export function PrecisionFlangeScale({ evidence, zh }: Props) {
  const { scale, unit, outerHandle, holeHandles, outer, hole, pitch } = evidence
  const readings = [
    { label: zh ? '外径' : 'Outer diameter', reading: outer },
    { label: zh ? '孔径' : 'Hole diameter', reading: hole },
    { label: zh ? '分度圆直径' : 'Pitch diameter', reading: pitch },
  ]
  const title = zh ? '法兰比例待核' : 'Flange scale pending review'
  return <section className={fields.field} aria-label={title}>
    <div className={fields.head}>
      <StateDot state="warning" />
      <span className={fields.label}>{title}</span>
      <span className={fields.hint}>{zh ? '图面' : 'Drawing'} ×{display(scale)} · {holeHandles.length} {zh ? '孔' : 'holes'}</span>
    </div>
    <span className={fields.hint}>
      {zh ? '图面值' : 'Drawing value'} ÷ {display(scale)} = {zh ? '英寸标注' : 'Inch annotation'} · 1 in = 25.4 mm
    </span>
    <CadDisclosure title={zh ? '查看换算与句柄依据' : 'Conversions and source handles'} bodyClassName="halv-restore-body">
      {readings.map(({ label, reading }) => <div key={label} className={fields.field}>
        <div className={[fields.label, 'halv-restore-toolbar'].join(' ')}>
          <span>{label} · {zh ? '图面' : 'Drawing'} Ø{display(reading.raw)}</span>
          <span>{display(reading.value)} {unit} = {display(reading.value * 25.4)} mm</span>
        </div>
        <div className="halv-restore-toolbar">
          <span className={fields.hint}>{zh ? '块参照句柄' : 'Insert handle'} {reading.insertHandle}</span>
          <span className={fields.hint}>{zh ? '文字句柄' : 'Text handle'} {reading.textHandle}</span>
        </div>
      </div>)}
      <span className={fields.hint}>{zh ? '外圆句柄' : 'Outer circle handle'} {outerHandle}</span>
      <span className={fields.hint}>{zh ? '孔圆句柄' : 'Hole handles'} {holeHandles.join(zh ? '、' : ', ')}</span>
    </CadDisclosure>
    {evidence.side && <SideView side={evidence.side} zh={zh} />}
  </section>
}
