import { useCallback, type ChangeEvent } from 'react'
import { DesktopSettingsSelect } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { taperPinDiameters, taperPinIssue, type FlangeRecipe } from '../cad-flange.ts'

type Pin = NonNullable<FlangeRecipe['taperPin']>

const zh = {
  type: '锥销孔', face: '大端加工面', front: '正面', back: '背面', datum: '标称径基准',
  small: '小端', large: '大端', ratio: '锥度', denominator: '锥度 1:N 中的 N', specification: '引用规格',
  select: '请选择', nominal: '标称孔径', example: '规格编号或“按图”', hidden: '背面大端在端视图中以虚线表示',
  needFace: '请选择锥销孔大端加工面。', needDatum: '请选择标称孔径对应的基准端。',
  replace: '改为锥销孔将取消原沉孔。', preview: '改图预览 · A-A 全剖',
}
const en: typeof zh = {
  type: 'Taper pin hole', face: 'Large end face', front: 'Front', back: 'Back', datum: 'Nominal diameter datum',
  small: 'Small end', large: 'Large end', ratio: 'Taper', denominator: 'N in taper 1:N', specification: 'Specification',
  select: 'Select', nominal: 'Nominal diameter', example: 'Specification or “As drawn”', hidden: 'Dashed large end in end view',
  needFace: 'Select the large end face.', needDatum: 'Select the nominal end.',
  replace: 'Taper pin holes will replace the recesses.', preview: 'Preview · Section A-A',
}

export function taperCopy() {
  const lang = document.documentElement.lang
  return !lang || lang.startsWith('zh') ? zh : en
}

export function taperValues(pin?: Pin) {
  return {
    taperFace: pin?.face ?? null, taperDatum: pin?.datum ?? null,
    taperRatio: String(pin?.ratio ?? ''), specification: pin?.specification ?? '',
  }
}
export type TaperValues = ReturnType<typeof taperValues>

export function taperEdit(values: TaperValues, holeDiameter: number, thickness?: number) {
  const { taperFace: face, taperDatum: datum, taperRatio, specification } = values
  if (!face) return { issue: taperCopy().needFace }
  if (!datum) return { issue: taperCopy().needDatum }
  const pin = { face, datum, ratio: Number(taperRatio), specification: specification.trim() }
  return { pin, issue: taperPinIssue(pin, holeDiameter, thickness) }
}

export function taperChanged(a?: Pin, b?: Pin) {
  return a?.face !== b?.face || a?.datum !== b?.datum || a?.ratio !== b?.ratio || a?.specification !== b?.specification
}

export function taperSizes(recipe: FlangeRecipe) {
  const copy = taperCopy()
  const { small, large } = taperPinDiameters(recipe)
  const size = (n: number) => String(Number(n.toPrecision(12)))
  return `${copy.small} Ø${size(small)} mm · ${copy.large} Ø${size(large)} mm`
}

export function TaperFields({ values, disabled, onChange }: {
  values: TaperValues
  disabled: boolean
  onChange: (values: Partial<TaperValues>) => void
}) {
  const copy = taperCopy()
  const face = useCallback((taperFace: Pin['face']) => { onChange({ taperFace }) }, [onChange])
  const datum = useCallback((taperDatum: Pin['datum']) => { onChange({ taperDatum }) }, [onChange])
  const change = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    onChange({ [event.target.name]: event.target.value })
  }, [onChange])
  return <>
    <label className={fields.head}>
      <span className={fields.label}>{copy.face}</span>
      <DesktopSettingsSelect<Pin['face']> label={copy.face} value={values.taperFace} placeholder={copy.select}
        choices={[{ value: 'front', label: copy.front }, { value: 'back', label: copy.back }]}
        disabled={disabled} onChange={face} />
    </label>
    <label className={fields.head}>
      <span className={fields.label}>{copy.datum}</span>
      <DesktopSettingsSelect<Pin['datum']> label={copy.datum} value={values.taperDatum} placeholder={copy.select}
        choices={[{ value: 'small', label: copy.small }, { value: 'large', label: copy.large }]}
        disabled={disabled} onChange={datum} />
    </label>
    <label className={fields.head}>
      <span className={fields.label}>{copy.denominator}</span>
      <Input className={fields.label ?? ''} name="taperRatio" type="number" step="any" value={values.taperRatio}
        disabled={disabled} onChange={change} />
    </label>
    <label className={fields.head}>
      <span className={fields.label}>{copy.specification}</span>
      <Input className={fields.label ?? ''} name="specification" value={values.specification} placeholder={copy.example}
        disabled={disabled} onChange={change} />
    </label>
  </>
}
