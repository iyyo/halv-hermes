import { useCallback, useState, type ChangeEvent } from 'react'
import { DesktopSettingsSelect } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import { DisclosureRow } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DisclosureRow.tsx'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx'
import { IconInfoOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import {
  featureFields, fieldName, removalLabels, roughnessText, segmentFeature, slotDimensions,
  type FeatureChoice, type SegmentValues, type SlotLengthMode, type StemSegment,
} from './cad-stem-edit-values.ts'

const hands = [{ value: 'right', label: '右旋' }, { value: 'left', label: '左旋' }]
const lengthModes = [{ value: 'totalLength', label: '槽总长' }, { value: 'centerDistance', label: '圆心距' }] as const
const parameters = [{ value: 'none', label: '无' }, { value: 'Ra', label: 'Ra' }, { value: 'Rz', label: 'Rz' }] as const
const removalChoices = (['unspecified', 'required', 'prohibited'] as const).map(value => ({
  value, label: removalLabels[value],
}))
const endFeatures = [
  { value: 'chamfer', label: '外圆倒角（45°）' },
  { value: 'centerHole', label: 'B 型中心孔' },
  { value: 'internal', label: '内螺纹' }, { value: 'external', label: '外螺纹' }, { value: 'square', label: '轴端铣方' },
] as const

function OriginalFeature({ segment }: { segment: StemSegment }) {
  const [open, setOpen] = useState(false)
  const toggle = useCallback(() => { setOpen(value => !value) }, [])
  const { thread, slot, square, centerHole, chamfer, roughness } = segment
  const original = segmentFeature(segment).feature?.original
  const details = <div className={fields.hint}>
    <div>原段长 {segment.length} mm · 原轴径 Ø{segment.diameter} mm</div>
    {thread && <div>原{thread.kind === 'internal' ? '内螺纹' : '外螺纹'} Ø{thread.diameter} × {thread.pitch} mm · {thread.grade}
      {' · '}{thread.hand === 'left' ? '左旋' : '右旋'} · {thread.kind === 'internal'
        ? <>有效深度 {thread.length} mm · 底孔 Ø{thread.drillDiameter} mm · 圆柱深 {thread.drillDepth} mm · 钻尖深 {thread.tipDepth} mm</>
        : <>有效长度 {thread.length} mm · 小径 Ø{thread.rootDiameter} mm</>}
    </div>}
    {slot && <div>原正面键槽宽 {slot.width} mm · 总长 {slot.totalLength} mm · 深 {slot.depth} mm · 左边距 {slot.offset} mm</div>}
    {square && <div>原方头 □{square.side} mm · 长 {square.length} mm · 转角 {square.angleDegrees}°</div>}
    {chamfer && <div>原外圆倒角 {chamfer.size}×{chamfer.angleDegrees}°</div>}
    {centerHole && <div>原中心孔 B{centerHole.diameter}/{centerHole.outerDiameter} · 工作锥大径 Ø{centerHole.seatDiameter} mm
      {' · '}端面至圆柱末端深 {centerHole.depth} mm · 钻尖深 {centerHole.tipDepth} mm</div>}
    {original && <div>原注法 · {original}</div>}
    {roughness && <div>原外圆粗糙度 {roughnessText(roughness)}</div>}
    {roughness?.original && <div>外圆粗糙度原注法 · {roughness.original}</div>}
  </div>
  if (!roughness) return details
  return <DisclosureRow title="原图参数" icon={<IconInfoOutlineRegular size={14} />}
    expandable expandOnRowClick open={open} onToggle={toggle}
    collapsedContent={<span className={fields.hint}>　· 外圆 {roughness.parameter} {roughness.value} {roughness.unit}</span>}>
    {details}
  </DisclosureRow>
}

type Props = {
  current: StemSegment
  end: '左端' | '右端' | undefined
  values: SegmentValues
  disabled: boolean
  onChange: (patch: Partial<SegmentValues>) => void
}

/** 每段可独立指定外圆粗糙度，加工特征仍按轴段位置单选。 */
export function StemFeatureFields({ current, end, values, disabled, onChange }: Props) {
  const { choice, inputs } = values
  const active = inputs[choice]
  const slot = choice === 'slot' ? slotDimensions(active) : undefined
  const existing = segmentFeature(current).feature
  const choices: { value: FeatureChoice; label: string }[] = [
    { value: 'none', label: existing ? '移除特征' : '无特征' },
    { value: 'slot', label: '正面轴向长圆键槽' },
    ...(end ? endFeatures : []),
  ]
  const choose = useCallback((value: FeatureChoice) => { onChange({ choice: value }) }, [onChange])
  const changeMode = useCallback((mode: SlotLengthMode) => {
    if (!slot || slot.mode === mode) return
    const { [slot.mode]: _previous, ...other } = inputs.slot ?? {}
    const next = { ...other, [mode]: String(slot[mode] ?? '') }
    onChange({ inputs: { ...inputs, slot: next } })
  }, [inputs, onChange, slot])
  const update = useCallback((key: string, value: string) => {
    onChange({ inputs: { ...inputs, [choice]: { ...active, [key]: value } } })
  }, [active, choice, inputs, onChange])
  const changeInput = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    update(event.currentTarget.name, event.currentTarget.value)
  }, [update])
  const changeHand = useCallback((value: string) => { update('hand', value) }, [update])
  const changeParameter = useCallback((roughnessParameter: SegmentValues['roughnessParameter']) => {
    onChange({ roughnessParameter })
  }, [onChange])
  const changeRoughness = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    onChange({ roughnessValue: event.currentTarget.value })
  }, [onChange])
  const changeRemoval = useCallback((removal: SegmentValues['removal']) => { onChange({ removal }) }, [onChange])
  return <>
    <OriginalFeature segment={current} />
    <label className={fields.head}>
      <span className={fields.label}>轴段特征{end && ' · ' + end}</span>
      <DesktopSettingsSelect label="轴段特征" value={choice} choices={choices} disabled={disabled} onChange={choose} />
    </label>
    {slot && <>
      <label className={fields.head}>
        <span className={fields.label}>槽长输入方式</span>
        <DesktopSettingsSelect label="槽长输入方式" value={slot.mode} choices={lengthModes}
          disabled={disabled} onChange={changeMode} />
      </label>
      <span className={fields.hint}>按槽总长出图，左边距从本段左端量至槽的最左外缘</span>
      {slot.totalLength !== undefined && <span className={fields.hint} aria-live="polite">
        槽总长 {slot.totalLength} mm · 圆心距 {slot.centerDistance} mm · 端半径 {slot.radius} mm
      </span>}
    </>}
    {choice === 'centerHole' && <span className={fields.hint}>从{end}面量起，保护锥 120°，工作锥 60°，钻尖深度另计。仅修改当前轴段。</span>}
    {choice === 'square' && <span className={fields.hint}>沿 +X 方向看逆时针，转角范围 0° ≤ 角度 &lt; 90°</span>}
    {featureFields[choice].map((field) => {
      const key = field === 'totalLength' && slot ? slot.mode : field
      const name = fieldName(choice, key)
      if (key === 'hand') return <label key={key} className={fields.head}>
        <span className={fields.label}>{name}</span>
        <DesktopSettingsSelect label={name} value={active?.hand ?? null} placeholder="选择旋向" choices={hands}
          disabled={disabled} onChange={changeHand} />
      </label>
      const text = key === 'grade'
      const suffix = text ? '' : key === 'angleDegrees' ? ' (°)' : ' (mm)'
      return <label key={key} className={fields.head}>
        <span className={fields.label}>{name}{suffix}</span>
        <Input className={fields.label ?? ''} type={text ? 'text' : 'number'} step={text ? undefined : 'any'}
          name={key} disabled={disabled} value={active?.[key] ?? ''} onChange={changeInput}
          placeholder={key === 'tipDepth' && choice === 'internal' ? '平底填 0' : ''} />
      </label>
    })}
    {choice !== 'none' && <label className={fields.head}>
      <span className={fields.label}>原注法（可选）</span>
      <Input className={fields.label ?? ''} name="original" disabled={disabled}
        readOnly={choice === 'chamfer' && Boolean(current.chamfer?.original)}
        value={active?.original ?? ''} onChange={changeInput} />
    </label>}
    <label className={fields.head}>
      <span className={fields.label}>外圆粗糙度</span>
      <DesktopSettingsSelect label="外圆粗糙度" value={values.roughnessParameter} choices={parameters}
        disabled={disabled} onChange={changeParameter} />
    </label>
    {values.roughnessParameter !== 'none' && <>
      <label className={fields.head}>
        <span className={fields.label}>粗糙度值 (μm)</span>
        <Input className={fields.label ?? ''} type="number" step="any" min={0.000001} max={1000000}
          disabled={disabled} value={values.roughnessValue} onChange={changeRoughness} />
      </label>
      <label className={fields.head}>
        <span className={fields.label}>材料去除方式</span>
        <DesktopSettingsSelect label="材料去除方式" value={values.removal} choices={removalChoices}
          disabled={disabled} onChange={changeRemoval} />
      </label>
    </>}
  </>
}
