/** Optional section dimensions in the existing flange revision form. */
import { useCallback, type ChangeEvent } from 'react'
import { DesktopSettingsSelect } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import type { FlangeRecipe } from '../cad-flange.ts'
import { TaperFields, taperCopy, taperValues, type TaperValues } from './cad-flange-taper.tsx'

type Face = NonNullable<FlangeRecipe['counterbore']>['face'] | 'none'
type RecessType = 'counterbore' | 'countersink'
type HoleType = 'through' | 'blind' | 'taperPin'
type Bottom = 'flat' | 'tip'
type BlindFace = NonNullable<FlangeRecipe['blindHole']>['face']

/** Preserve incomplete numeric edits until the parent validates the proposed recipe. */
export type SectionValues = TaperValues & {
  thickness: string
  holeType: HoleType
  blindFace: BlindFace | null
  blindDepth: string
  bottom: Bottom | null
  tipDepth: string
  face: Face
  recessType: RecessType
  diameter: string
  depth: string
  angleDegrees: string
  rfFace: Face
  rfDiameter: string
  rfHeight: string
}

/**
 * @param recipe Original revision to restore on cancel.
 * @returns Display values with no implicit choice of machining face.
 */
export function sectionValues({ thickness, counterbore, countersink, blindHole, taperPin, raisedFace }: Pick<FlangeRecipe,
  'thickness' | 'counterbore' | 'countersink' | 'blindHole' | 'taperPin' | 'raisedFace'>): SectionValues {
  const recess = countersink ?? counterbore
  return {
    thickness: String(thickness ?? ''), face: recess?.face ?? 'none',
    ...taperValues(taperPin),
    holeType: taperPin ? 'taperPin' : blindHole ? 'blind' : 'through', blindFace: blindHole?.face ?? null,
    blindDepth: String(blindHole?.depth ?? ''), bottom: blindHole ? (blindHole.tipDepth ? 'tip' : 'flat') : null,
    tipDepth: blindHole?.tipDepth ? String(blindHole.tipDepth) : '',
    recessType: countersink ? 'countersink' : 'counterbore',
    diameter: String(recess?.diameter ?? ''), depth: String(counterbore?.depth ?? ''),
    angleDegrees: String(countersink?.angleDegrees ?? ''),
    rfFace: raisedFace?.face ?? 'none', rfDiameter: String(raisedFace?.diameter ?? ''), rfHeight: String(raisedFace?.height ?? ''),
  }
}

const zh = {
  group: '孔组类型', through: '通孔', blind: '盲孔', blindFace: '盲孔加工面', select: '请选择',
  blindDepth: '盲孔圆柱深 (mm)', bottom: '孔底形式', flat: '平底', tip: '钻尖', tipDepth: '钻尖深 (mm)',
  depthHint: '圆柱深从基体加工面起算，钻尖深另计。两者之和须小于基体净厚。',
  thickness: '法兰厚度 (mm)', optional: '仅端视', type: '沉孔类型', face: '沉孔加工面',
  types: [
    { value: 'counterbore', label: '圆柱沉孔' }, { value: 'countersink', label: '锥形沉孔' },
  ] satisfies { value: RecessType; label: string }[],
  major: '锥形沉孔大径 (mm)', angle: '锥形沉孔全角 (°)', calculated: '计算深度',
  diameter: '沉孔直径 (mm)', depth: '沉孔深度 (mm)',
  none: '无沉孔',
  faces: [{ value: 'front', label: '正面加工' }, { value: 'back', label: '背面加工' }] satisfies { value: BlindFace; label: string }[],
  baseThickness: '基体净厚 (mm)', raisedFace: '凸台密封面 RF', rfFace: '凸台工作面',
  rfDiameter: '凸台直径 (mm)', rfHeight: '凸台高度 (mm)',
  rfFaces: [
    { value: 'none', label: '无凸台' }, { value: 'front', label: '正面' }, { value: 'back', label: '背面' },
  ] satisfies { value: Face; label: string }[],
}
const en: typeof zh = {
  group: 'Hole type', through: 'Through', blind: 'Blind', blindFace: 'Blind hole face', select: 'Select',
  blindDepth: 'Cylinder depth (mm)', bottom: 'Hole bottom', flat: 'Flat', tip: 'Drill point', tipDepth: 'Point depth (mm)',
  depthHint: 'Measure from the base face. Cylinder and drill point depths together must be less than base thickness.',
  thickness: 'Thickness (mm)', optional: 'End view', type: 'Recess type', face: 'Machining face',
  types: [
    { value: 'counterbore', label: 'Counterbore' }, { value: 'countersink', label: 'Countersink' },
  ],
  major: 'Major diameter (mm)', angle: 'Included angle (°)', calculated: 'Calculated depth',
  diameter: 'Diameter (mm)', depth: 'Depth (mm)',
  none: 'None',
  faces: [{ value: 'front', label: 'Front' }, { value: 'back', label: 'Back' }],
  baseThickness: 'Base thickness (mm)', raisedFace: 'Raised face (RF)', rfFace: 'Raised face side',
  rfDiameter: 'RF diameter (mm)', rfHeight: 'RF height (mm)',
  rfFaces: [
    { value: 'none', label: 'None' }, { value: 'front', label: 'Front' }, { value: 'back', label: 'Back' },
  ],
}

type Props = {
  focusThickness?: boolean | undefined
  additional?: boolean
  hasTolerance: boolean
  values: SectionValues
  calculatedDepth?: string | undefined
  recessIssue?: string | undefined
  disabled: boolean
  onChange: (values: Partial<SectionValues>) => void
}

/**
 * @param props Pending input for one revision and the parent form's busy state.
 * @returns Base thickness, one recess type for the hole group and the raised face controls.
 */
export function FlangeSectionFields({ values, calculatedDepth, recessIssue, disabled, onChange, additional, focusThickness,
  hasTolerance }: Props) {
  const lang = document.documentElement.lang
  const copy = !lang || lang.startsWith('zh') ? zh : en
  const changeGroup = useCallback((holeType: HoleType) => { onChange({ holeType }) }, [onChange])
  const changeBlindFace = useCallback((blindFace: BlindFace) => { onChange({ blindFace }) }, [onChange])
  const changeBottom = useCallback((bottom: Bottom) => { onChange({ bottom }) }, [onChange])
  const changeDimension = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    onChange({ [event.target.name]: event.target.value })
  }, [onChange])
  const changeFace = useCallback((face: Face) => { onChange({ face }) }, [onChange])
  const changeType = useCallback((recessType: RecessType) => { onChange({ recessType }) }, [onChange])
  const changeRaisedFace = useCallback((rfFace: Face) => { onChange({ rfFace }) }, [onChange])
  const changeRaisedDiameter = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    onChange({ rfDiameter: event.target.value })
  }, [onChange])
  const changeRaisedHeight = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    onChange({ rfHeight: event.target.value })
  }, [onChange])
  const hasRaisedFace = values.rfFace !== 'none'
  const blind = values.holeType === 'blind'
  const taper = values.holeType === 'taperPin'
  const baseThickness = hasRaisedFace || blind || taper || hasTolerance
  const hasRecess = values.holeType === 'through' && values.face !== 'none'
  const conical = values.recessType === 'countersink'
  return <>
    <label className={fields.head}>
      <span className={fields.label}>{baseThickness ? copy.baseThickness : copy.thickness}</span>
      <Input className={fields.label ?? ''} autoFocus={focusThickness} name="thickness" type="number" step="any"
        value={values.thickness} disabled={disabled}
        placeholder={baseThickness || hasRecess ? '' : copy.optional} onChange={changeDimension} />
    </label>
    <label className={fields.head}>
      <span className={fields.label}>{copy.group}</span>
      <DesktopSettingsSelect<HoleType> label={copy.group} value={values.holeType} disabled={disabled} onChange={changeGroup}
        choices={[{ value: 'through', label: copy.through }, { value: 'blind', label: copy.blind },
          { value: 'taperPin', label: taperCopy().type }]} />
    </label>
    {taper ? <TaperFields values={values} disabled={disabled} onChange={onChange} /> : blind ? <>
      <label className={fields.head}>
        <span className={fields.label}>{copy.blindFace}</span>
        <DesktopSettingsSelect label={copy.blindFace} choices={copy.faces}
          value={values.blindFace} placeholder={copy.select} onChange={changeBlindFace} disabled={disabled} />
      </label>
      <label className={fields.head}>
        <span className={fields.label}>{copy.blindDepth}</span>
        <Input className={fields.label ?? ''} type="number" name="blindDepth" step="any" value={values.blindDepth}
          disabled={disabled} onChange={changeDimension} />
      </label>
      <label className={fields.head}>
        <span className={fields.label}>{copy.bottom}</span>
        <DesktopSettingsSelect<Bottom> label={copy.bottom} value={values.bottom} placeholder={copy.select}
          choices={[{ value: 'flat', label: copy.flat }, { value: 'tip', label: copy.tip }]}
          onChange={changeBottom} disabled={disabled} />
      </label>
      {values.bottom === 'tip' && <label className={fields.head}>
        <span className={fields.label}>{copy.tipDepth}</span>
        <Input className={fields.label ?? ''} type="number" name="tipDepth" step="any" value={values.tipDepth}
          disabled={disabled} onChange={changeDimension} />
      </label>}
      <span className={fields.hint}>{copy.depthHint}</span>
    </> : <label className={fields.head}>
      <span className={fields.label}>{copy.face}</span>
      <DesktopSettingsSelect<Face> label={copy.face} choices={[{ value: 'none', label: copy.none }, ...copy.faces]} value={values.face}
        onChange={changeFace} disabled={disabled} />
    </label>}
    {hasRecess && <>
      <label className={fields.head}>
        <span className={fields.label}>{copy.type}</span>
        <DesktopSettingsSelect label={copy.type} choices={copy.types} value={values.recessType}
          onChange={changeType} disabled={disabled} />
      </label>
      <label className={fields.head}>
        <span className={fields.label}>{conical ? copy.major : copy.diameter}</span>
        <Input className={fields.label ?? ''} type="number" step="any" value={values.diameter} disabled={disabled}
          name="diameter" onChange={changeDimension} />
      </label>
      <label className={fields.head}>
        <span className={fields.label}>{conical ? copy.angle : copy.depth}</span>
        <Input className={fields.label ?? ''} type="number" step="any" disabled={disabled}
          name={conical ? 'angleDegrees' : 'depth'} value={conical ? values.angleDegrees : values.depth} onChange={changeDimension} />
      </label>
      {calculatedDepth !== undefined && <span className={fields.hint}>
        {copy.calculated} {calculatedDepth} mm
      </span>}
      {recessIssue && <p className={fields.invalid} role="alert">{recessIssue}</p>}
    </>}
    {!additional && <label className={fields.head}>
      <span className={fields.label}>{copy.raisedFace}</span>
      <DesktopSettingsSelect label={copy.rfFace} choices={copy.rfFaces} value={values.rfFace}
        onChange={changeRaisedFace} disabled={disabled} />
    </label>}
    {!additional && hasRaisedFace && <>
      <label className={fields.head}>
        <span className={fields.label}>{copy.rfDiameter}</span>
        <Input className={fields.label ?? ''} type="number" step="any" value={values.rfDiameter} disabled={disabled}
          onChange={changeRaisedDiameter} />
      </label>
      <label className={fields.head}>
        <span className={fields.label}>{copy.rfHeight}</span>
        <Input className={fields.label ?? ''} type="number" step="any" value={values.rfHeight} disabled={disabled}
          onChange={changeRaisedHeight} />
      </label>
    </>}
  </>
}
