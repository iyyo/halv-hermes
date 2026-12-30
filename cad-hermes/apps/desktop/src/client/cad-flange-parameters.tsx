import type { ReactNode } from 'react'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { countersinkDepth, type FlangeHoleGroup, type FlangeRecipe } from '../cad-flange.ts'
import { standaloneGroup } from '../cad-flange-groups.ts'
import { flatnessCopy } from './cad-flange-flatness.tsx'
import { positionCopy, positionDescription } from './cad-flange-position-draft.ts'
import { taperCopy, taperSizes } from './cad-flange-taper.tsx'

const zh = {
  type: '沉孔类型', cone: '锥形沉孔', cylinder: '圆柱沉孔', face: '沉孔加工面',
  front: '正面', back: '背面', major: '锥形沉孔大径', angle: '锥形沉孔全角',
  depth: '计算深度', original: '原始注法', none: '无', deep: '深',
  blind: '盲孔', through: '通孔', blindFace: '盲孔加工面', cylinderDepth: '盲孔圆柱深',
  bottom: '孔底形式', flat: '平底', tip: '钻尖深', backHint: '背面（端视图虚线）',
}
const en: typeof zh = {
  type: 'Recess type', cone: 'Countersink', cylinder: 'Counterbore', face: 'Machining face',
  front: 'Front', back: 'Back', major: 'Major diameter', angle: 'Included angle',
  depth: 'Calculated depth', original: 'Original callout', none: 'None', deep: 'Depth',
  blind: 'Blind hole', through: 'Through hole', blindFace: 'Blind hole face', cylinderDepth: 'Cylinder depth',
  bottom: 'Hole bottom', flat: 'Flat', tip: 'Point depth', backHint: 'Back (dashed in end view)',
}

function recessCopy() {
  const lang = document.documentElement.lang
  return !lang || lang.startsWith('zh') ? zh : en
}

/**
 * @param sink Validated countersink for the displayed revision.
 * @param holeDiameter Through-hole diameter from the same revision, in millimeters.
 * @returns Display precision for the calculated depth in the form, parameters and comparison.
 */
export function displayedCountersinkDepth(sink: NonNullable<FlangeRecipe['countersink']>, holeDiameter: number) {
  const depth = countersinkDepth(sink, holeDiameter)
  const rounded = Number(depth.toPrecision(6))
  return Math.abs(depth - rounded) <= 1e-12 * depth ? String(rounded) : '≈' + String(rounded)
}

const millimeters = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 6, useGrouping: false })
function coordinate(value: number) {
  return millimeters.format(Math.abs(value) < 0.0000005 ? 0 : value)
}

function Parameter({ label, children }: { label: string; children: ReactNode }) {
  return <>
    <dt className={fields.hint}>{label}</dt>
    <dd className={fields.label}>{children}</dd>
  </>
}

/** Display the selected hole and confirmed section dimensions of the active revision. */
export function FlangeParameters({ recipe, center, group }: {
  recipe: FlangeRecipe
  center: readonly [number, number]
  group?: FlangeHoleGroup | undefined
}) {
  const selected = group ? standaloneGroup(recipe, group) : recipe
  const { raisedFace, counterbore, countersink, taperPin, holeDiameter, pitchDiameter, holeCount,
    direction, blindHole, startAngleDegrees } = selected
  const pin = taperCopy()
  const copy = recessCopy()
  const { flatness } = recipe
  const position = recipe.position?.groupId === (group?.id ?? 'g1') ? recipe.position : undefined
  const baseThickness = raisedFace || blindHole || taperPin || flatness || position
  return <dl className={fields.field}>
    <Parameter label="圆心 X / Y">{coordinate(center[0])} / {coordinate(center[1])} mm</Parameter>
    <Parameter label={taperPin ? pin.nominal : '孔径'}>Ø{holeDiameter} mm</Parameter>
    <Parameter label="分度圆">Ø{pitchDiameter} mm</Parameter>
    <Parameter label="孔组">{holeCount} 孔 · {direction === 'clockwise' ? '顺时针' : '逆时针'}
      {Boolean(recipe.additionalGroups?.length) && <> · {startAngleDegrees}°</>}</Parameter>
    <Parameter label="外径">Ø{recipe.outerDiameter} mm</Parameter>
    {recipe.kind === 'blind'
      ? <Parameter label="法兰类型">盲法兰</Parameter>
      : <Parameter label="内孔">Ø{recipe.boreDiameter} mm</Parameter>}
    {recipe.thickness && <Parameter label={baseThickness ? '基体净厚' : '法兰厚度'}>{recipe.thickness} mm</Parameter>}
    {flatness && <Parameter label={flatnessCopy().name[flatness.face]}>{flatness.tolerance} mm</Parameter>}
    {flatness?.original && <Parameter label={flatnessCopy().original}>{flatness.original}</Parameter>}
    {position && <Parameter label={positionCopy().name}>{positionDescription(position)}</Parameter>}
    {position?.original && <Parameter label={positionCopy().original}>{position.original}</Parameter>}
    {taperPin && <>
      <Parameter label={pin.type}>{taperSizes(selected)}</Parameter>
      <Parameter label={pin.face}>{taperPin.face === 'back' ? copy.backHint : pin.front}</Parameter>
      <Parameter label={pin.datum}>{pin[taperPin.datum]}</Parameter>
      <Parameter label={pin.ratio}>1:{taperPin.ratio}</Parameter>
      <Parameter label={pin.specification}>{taperPin.specification}</Parameter>
      {taperPin.original && <Parameter label={copy.original}>{taperPin.original}</Parameter>}
    </>}
    {blindHole && <>
      <Parameter label={copy.blindFace}>{blindHole.face === 'back' ? copy.backHint : copy.front}</Parameter>
      <Parameter label={copy.cylinderDepth}>{blindHole.depth} mm</Parameter>
      {blindHole.tipDepth > 0 ? <Parameter label={copy.tip}>{blindHole.tipDepth} mm</Parameter>
        : <Parameter label={copy.bottom}>{copy.flat}</Parameter>}
      {blindHole.original && <Parameter label={copy.original}>{blindHole.original}</Parameter>}
    </>}
    {raisedFace && <>
      <Parameter label="凸台密封面 RF">{raisedFace.face === 'front' ? '正面' : '背面'}</Parameter>
      <Parameter label="凸台直径">Ø{raisedFace.diameter} mm</Parameter>
      <Parameter label="凸台高度">{raisedFace.height} mm</Parameter>
    </>}
    {counterbore && <>
      <Parameter label={copy.type}>{copy.cylinder}</Parameter>
      <Parameter label={copy.face}>{copy[counterbore.face]}</Parameter>
      <Parameter label="沉孔直径">Ø{counterbore.diameter} mm</Parameter>
      <Parameter label="沉孔深度">{counterbore.depth} mm</Parameter>
      {counterbore.original && <Parameter label={copy.original}>{counterbore.original}</Parameter>}
    </>}
    {countersink && <>
      <Parameter label={copy.type}>{copy.cone}</Parameter>
      <Parameter label={copy.face}>{copy[countersink.face]}</Parameter>
      <Parameter label={copy.major}>Ø{countersink.diameter} mm</Parameter>
      <Parameter label={copy.angle}>{countersink.angleDegrees}°</Parameter>
      <Parameter label={copy.depth}>{displayedCountersinkDepth(countersink, holeDiameter)} mm</Parameter>
      {countersink.original && <Parameter label={copy.original}>{countersink.original}</Parameter>}
    </>}
  </dl>
}

function recessLabel({ countersink, counterbore }: FlangeRecipe, copy: typeof zh) {
  if (countersink) {
    const { face, diameter, angleDegrees } = countersink
    return `${copy.cone} ${copy[face]} Ø${diameter} mm × ${angleDegrees}°`
  }
  if (counterbore) {
    const { face, diameter, depth } = counterbore
    return `${copy.cylinder} ${copy[face]} Ø${diameter} ${copy.deep} ${depth} mm`
  }
  return copy.none
}

function bottomLabel(tip: number, copy: typeof zh) {
  return tip ? copy.tip + ' ' + String(tip) + ' mm' : copy.flat
}

/** @param recipe One pattern with its own revision's thickness. @returns Machining description for comparisons. */
export function machiningLabel(recipe: FlangeRecipe) {
  if (recipe.taperPin) {
    const pin = taperCopy()
    const { face, datum, ratio, specification } = recipe.taperPin
    return `${pin.type} · ${pin.face} ${pin[face]} · ${pin.datum} ${pin[datum]} · 1:${ratio} · ${specification} · ${taperSizes(recipe)}`
  }
  const copy = recessCopy()
  const hole = recipe.blindHole
  if (hole) return `${copy[hole.face]} ${copy.blind} · ${copy.cylinderDepth} ${hole.depth} mm · ${bottomLabel(hole.tipDepth, copy)}`
  return recipe.counterbore || recipe.countersink ? copy.through + ' · ' + recessLabel(recipe, copy) : copy.through
}

/** Changes to the nominal end and the derived diameter can occur independently. */
export function TaperChanges({ before, after, prefix = '' }: { before: FlangeRecipe; after: FlangeRecipe; prefix?: string }) {
  const previous = before.taperPin
  const current = after.taperPin
  const copy = taperCopy()
  if (!previous || !current) return <span>{prefix}{machiningLabel(before)} → {machiningLabel(after)}</span>
  const oldSizes = taperSizes(before)
  const newSizes = taperSizes(after)
  return <>
    {previous.face !== current.face && <span>{prefix}{copy.face} {copy[previous.face]} → {copy[current.face]}</span>}
    {previous.datum !== current.datum && <span>{prefix}{copy.datum} {copy[previous.datum]} → {copy[current.datum]}</span>}
    {previous.ratio !== current.ratio && <span>{prefix}{copy.ratio} 1:{previous.ratio} → 1:{current.ratio}</span>}
    {previous.specification !== current.specification &&
      <span>{prefix}{copy.specification} {previous.specification} → {current.specification}</span>}
    {oldSizes !== newSizes && <span>{prefix}{oldSizes} → {newSizes}</span>}
  </>
}

/**
 * @param props Revisions with a blind hole group on at least one side.
 * @returns The hole type transition or changes to the drilling face, cylinder and bottom.
 */
export function BlindHoleChanges({ before, after }: { before: FlangeRecipe; after: FlangeRecipe }) {
  const previous = before.blindHole
  const current = after.blindHole
  const copy = recessCopy()
  if (!previous || !current) return <span>{machiningLabel(before)} → {machiningLabel(after)}</span>
  return <>
    {previous.face !== current.face && <span>{copy.blindFace} {copy[previous.face]} → {copy[current.face]}</span>}
    {previous.depth !== current.depth && <span>{copy.cylinderDepth} {previous.depth} → {current.depth} mm</span>}
    {previous.tipDepth !== current.tipDepth && (previous.tipDepth && current.tipDepth
      ? <span>{copy.tip} {previous.tipDepth} → {current.tipDepth} mm</span>
      : <span>{copy.bottom} {bottomLabel(previous.tipDepth, copy)} → {bottomLabel(current.tipDepth, copy)}</span>)}
  </>
}

/**
 * @param props Parent and active revisions, including their respective through-hole diameters.
 * @returns A summary for a type change, otherwise one line per changed cone parameter.
 */
export function CountersinkChanges({ before, after }: { before: FlangeRecipe; after: FlangeRecipe }) {
  const previous = before.countersink
  const current = after.countersink
  const copy = recessCopy()
  if (!previous || !current) {
    return <span>{recessLabel(before, copy)} → {recessLabel(after, copy)}</span>
  }
  const oldDepth = displayedCountersinkDepth(previous, before.holeDiameter)
  const newDepth = displayedCountersinkDepth(current, after.holeDiameter)
  return <>
    {previous.face !== current.face && <span>{copy.face} {copy[previous.face]} → {copy[current.face]}</span>}
    {previous.diameter !== current.diameter &&
      <span>{copy.major} Ø{previous.diameter} → Ø{current.diameter} mm</span>}
    {previous.angleDegrees !== current.angleDegrees &&
      <span>{copy.angle} {previous.angleDegrees}° → {current.angleDegrees}°</span>}
    {oldDepth !== newDepth && <span>{copy.depth} {oldDepth} → {newDepth} mm</span>}
  </>
}
