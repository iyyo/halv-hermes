import type { ReactElement } from 'react'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import type { FlangeRecipe } from '../cad-flange.ts'
import { standaloneGroup } from '../cad-flange-groups.ts'
import { FlatnessChanges } from './cad-flange-flatness.tsx'
import { PositionChanges } from './cad-flange-position-fields.tsx'
import { BlindHoleChanges, CountersinkChanges, displayedCountersinkDepth, machiningLabel, TaperChanges } from './cad-flange-parameters.tsx'
import { taperCopy } from './cad-flange-taper.tsx'

const zh = {
  add: '新增孔组', remove: '移除孔组', primary: '主孔组', through: '通孔',
  count: '孔数', diameter: '孔径', pitch: '分度圆直径', type: '孔组类型', face: '盲孔加工面',
  cylinder: '盲孔圆柱深', bottom: '孔底形式', frontFace: '正面', backFace: '背面',
  front: '正面盲孔', back: '背面盲孔', depth: '圆柱深', flat: '平底', tip: '钻尖深',
  clockwise: '顺时针', counterclockwise: '逆时针', start: '首孔角度', direction: '均布方向',
  bore: '圆柱沉孔', sink: '锥形沉孔', recessFace: '沉孔加工面', boreDiameter: '沉孔直径', boreDepth: '沉孔深度',
  major: '锥形沉孔大径', angle: '锥形沉孔全角', calculated: '计算深度',
}
const en: typeof zh = {
  add: 'Added group', remove: 'Removed group', primary: 'Primary group', through: 'Through',
  count: 'Hole count', diameter: 'Hole diameter', pitch: 'Pitch diameter', type: 'Hole type', face: 'Blind hole face',
  cylinder: 'Cylinder depth', bottom: 'Hole bottom', frontFace: 'Front', backFace: 'Back',
  front: 'Front blind', back: 'Back blind', depth: 'Cylinder depth', flat: 'Flat', tip: 'Point depth',
  clockwise: 'Clockwise', counterclockwise: 'Counterclockwise', start: 'Start angle', direction: 'Direction',
  bore: 'Counterbore', sink: 'Countersink', recessFace: 'Machining face', boreDiameter: 'Counterbore diameter',
  boreDepth: 'Counterbore depth', major: 'Major diameter', angle: 'Included angle', calculated: 'Calculated depth',
}

function bottomLabel(depth: number, copy: typeof zh) {
  return depth ? `${copy.tip} ${depth} mm` : copy.flat
}

function patterns(recipe: FlangeRecipe) {
  return (recipe.additionalGroups ?? []).map(group => ({ ...standaloneGroup(recipe, group), id: group.id }))
}

type Pattern = ReturnType<typeof patterns>[number]

function typeLabel(group: Pattern, copy: typeof zh) {
  if (group.taperPin) return machiningLabel(group)
  const { blindHole, counterbore, countersink } = group
  if (counterbore) {
    const face = counterbore.face === 'front' ? copy.frontFace : copy.backFace
    return `${face} · ${copy.bore} Ø${counterbore.diameter} mm · ${copy.boreDepth} ${counterbore.depth} mm`
  }
  if (countersink) {
    const face = countersink.face === 'front' ? copy.frontFace : copy.backFace
    return `${face} · ${copy.sink} Ø${countersink.diameter} × ${countersink.angleDegrees}°`
  }
  if (!blindHole) return copy.through
  return `${copy[blindHole.face]} · ${copy.depth} ${blindHole.depth} mm · ${bottomLabel(blindHole.tipDepth, copy)}`
}

function groupLabel(group: Pattern, copy: typeof zh) {
  const { holeCount, holeDiameter, pitchDiameter, startAngleDegrees, direction } = group
  const type = typeLabel(group, copy)
  return `${holeCount} × Ø${holeDiameter} mm · PCD ${pitchDiameter} mm · ${startAngleDegrees}° ${copy[direction]} · ${type}`
}

function groupDifferences(before: Pattern, after: Pattern, copy: typeof zh) {
  const rows: ReactElement[] = []
  const id = after.id.toUpperCase()
  function compare(label: string, from: string | number, to: string | number, unit = '') {
    if (from === to) return
    rows.push(<span key={id + label}>{id} · {label} {from} → {to}{unit}</span>)
  }
  compare(copy.count, before.holeCount, after.holeCount)
  compare(before.taperPin || after.taperPin ? taperCopy().nominal : copy.diameter, before.holeDiameter, after.holeDiameter, ' mm')
  compare(copy.pitch, before.pitchDiameter, after.pitchDiameter, ' mm')
  compare(copy.start, `${before.startAngleDegrees}°`, `${after.startAngleDegrees}°`)
  compare(copy.direction, copy[before.direction], copy[after.direction])
  if (before.taperPin && after.taperPin) {
    rows.push(<TaperChanges key={id} prefix={id + ' · '} before={before} after={after} />)
    return rows
  }
  const previous = before.countersink ?? before.counterbore
  const current = after.countersink ?? after.counterbore
  if (previous && current && Boolean(before.countersink) === Boolean(after.countersink)) {
    compare(copy.recessFace, previous.face === 'front' ? copy.frontFace : copy.backFace,
      current.face === 'front' ? copy.frontFace : copy.backFace)
    compare(after.countersink ? copy.major : copy.boreDiameter, 'Ø' + String(previous.diameter), 'Ø' + String(current.diameter), ' mm')
    if (before.counterbore && after.counterbore) compare(copy.boreDepth, before.counterbore.depth, after.counterbore.depth, ' mm')
    if (before.countersink && after.countersink) {
      compare(copy.angle, `${before.countersink.angleDegrees}°`, `${after.countersink.angleDegrees}°`)
      compare(copy.calculated, displayedCountersinkDepth(before.countersink, before.holeDiameter),
        displayedCountersinkDepth(after.countersink, after.holeDiameter), ' mm')
    }
    return rows
  }
  const old = before.blindHole
  const next = after.blindHole
  if (!old || !next) {
    compare(copy.type, typeLabel(before, copy), typeLabel(after, copy))
  } else {
    compare(copy.face, old.face === 'front' ? copy.frontFace : copy.backFace, next.face === 'front' ? copy.frontFace : copy.backFace)
    compare(copy.cylinder, old.depth, next.depth, ' mm')
    if (old.tipDepth && next.tipDepth) compare(copy.tip, old.tipDepth, next.tipDepth, ' mm')
    else compare(copy.bottom, bottomLabel(old.tipDepth, copy), bottomLabel(next.tipDepth, copy))
  }
  return rows
}

function groupChanges(before: FlangeRecipe, after: FlangeRecipe, copy: typeof zh) {
  const previous = new Map(patterns(before).map(group => [group.id, group]))
  const changes = []
  for (const group of patterns(after)) {
    const old = previous.get(group.id)
    previous.delete(group.id)
    if (!old) {
      changes.push(<span key={group.id}>{copy.add} {group.id.toUpperCase()} · {groupLabel(group, copy)}</span>)
    } else {
      changes.push(...groupDifferences(old, group, copy))
    }
  }
  for (const old of previous.values()) {
    changes.push(<span key={old.id}>{copy.remove} {old.id.toUpperCase()} · {groupLabel(old, copy)}</span>)
  }
  return changes
}

function counterboreLabel(item: FlangeRecipe['counterbore']) {
  if (!item) return '无'
  return (item.face === 'front' ? '正面' : '背面') + ' Ø' + String(item.diameter) + ' 深 ' + String(item.depth) + ' mm'
}

function CounterboreChanges({ before, after }: { before: FlangeRecipe['counterbore']; after: FlangeRecipe['counterbore'] }) {
  if (!before && !after) return null
  if (!before || !after || before.face !== after.face) {
    return <span>沉孔 {counterboreLabel(before)} → {counterboreLabel(after)}</span>
  }
  return <>
    {before.diameter !== after.diameter && <span>沉孔直径 Ø{before.diameter} → Ø{after.diameter} mm</span>}
    {before.depth !== after.depth && <span>沉孔深度 {before.depth} → {after.depth} mm</span>}
  </>
}

function raisedFaceLabel(item: FlangeRecipe['raisedFace']) {
  if (!item) return '无'
  return (item.face === 'front' ? '正面' : '背面') + ' Ø' + String(item.diameter) + ' 高 ' + String(item.height) + ' mm'
}

function RaisedFaceChanges({ before, after }: { before: FlangeRecipe['raisedFace']; after: FlangeRecipe['raisedFace'] }) {
  if (!before && !after) return null
  if (!before || !after || before.face !== after.face) {
    return <span>凸台密封面 RF {raisedFaceLabel(before)} → {raisedFaceLabel(after)}</span>
  }
  return <>
    {before.diameter !== after.diameter && <span>凸台直径 Ø{before.diameter} → Ø{after.diameter} mm</span>}
    {before.height !== after.height && <span>凸台高度 {before.height} → {after.height} mm</span>}
  </>
}

/** Include changes that preserve hole count and physical identities. */
export function FlangeChanges({ before, after, added, removed }: {
  before: FlangeRecipe
  after: FlangeRecipe
  added: number
  removed: number
}) {
  const interval = (count: number) => String(Number((360 / count).toFixed(4))) + '°'
  const taper = before.taperPin || after.taperPin
  const lang = document.documentElement.lang
  const copy = !lang || lang.startsWith('zh') ? zh : en
  const multiple = Boolean(before.additionalGroups?.length || after.additionalGroups?.length)
  const prefix = multiple ? copy.primary + ' · ' : ''
  const baseThickness = taper || before.raisedFace || after.raisedFace || before.blindHole || after.blindHole ||
    before.flatness || after.flatness || before.position || after.position ||
    before.additionalGroups?.some(group => group.blindHole || group.taperPin) ||
    after.additionalGroups?.some(group => group.blindHole || group.taperPin)
  return <div role="status" className={`${fields.field} ${fields.label}`}>
    {before.startAngleDegrees !== after.startAngleDegrees &&
      <span>{prefix}{copy.start} {before.startAngleDegrees}° → {after.startAngleDegrees}°</span>}
    {before.direction !== after.direction && <span>{prefix}{copy.direction} {copy[before.direction]} → {copy[after.direction]}</span>}
    {before.holeCount !== after.holeCount && <>
      <span>{multiple && copy.primary + ' '}{before.holeCount} 孔 → {after.holeCount} 孔
        {!multiple && added > 0 && <span> · 新增 {added} 个</span>}
        {!multiple && removed > 0 && <span> · 移除 {removed} 个（虚线）</span>}
      </span>
      {before.holeCount > 1 && after.holeCount > 1 &&
        <span>间隔 {interval(before.holeCount)} → {interval(after.holeCount)}</span>}
    </>}
    {before.holeDiameter !== after.holeDiameter && <span>{taper && prefix}{taper ? taperCopy().nominal : '孔径'} Ø{before.holeDiameter} → Ø{after.holeDiameter} mm</span>}
    {before.pitchDiameter !== after.pitchDiameter && <span>分度圆 Ø{before.pitchDiameter} → Ø{after.pitchDiameter} mm</span>}
    {before.thickness !== after.thickness && <span>
      {baseThickness ? '基体净厚' : '厚度'} {before.thickness ?? '未指定'} → {after.thickness} mm
    </span>}
    {taper ? <TaperChanges before={before} after={after} prefix={prefix} />
      : before.blindHole || after.blindHole ? <BlindHoleChanges before={before} after={after} />
        : before.countersink || after.countersink ? <CountersinkChanges before={before} after={after} />
          : <CounterboreChanges before={before.counterbore} after={after.counterbore} />}
    <RaisedFaceChanges before={before.raisedFace} after={after.raisedFace} />
    <FlatnessChanges before={before.flatness} after={after.flatness} />
    <PositionChanges before={before.position} after={after.position} />
    {groupChanges(before, after, copy)}
  </div>
}
