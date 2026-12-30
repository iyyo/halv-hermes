import { stemModel, type StemRecipe } from '../cad-stem-model.ts'
import { roughnessText } from './cad-stem-edit-values.ts'
import { datumRoles, datumText } from './cad-stem-datums.ts'

type Model = ReturnType<typeof stemModel>
type Segment = Model['segments'][number]
type Tolerance = Model['dimensions'][number]['tolerance']
type Feature = {
  name: string
  code?: string
  parameters: Record<string, string>
  original: string | undefined
}

function feature({ thread, square, slot, centerHole, chamfer, start }: Segment): Feature | undefined {
  if (chamfer) {
    return {
      name: start === 0 ? '左端外圆倒角' : '右端外圆倒角', original: chamfer.original,
      code: `${chamfer.size}×${chamfer.angleDegrees}°`, parameters: {},
    }
  }
  if (centerHole) {
    return {
      name: start === 0 ? '左端 B 型中心孔' : '右端 B 型中心孔', original: centerHole.original,
      parameters: {
        小径: `Ø${centerHole.diameter} mm`, 保护锥大径: `Ø${centerHole.outerDiameter} mm`,
        工作锥大径: `Ø${centerHole.seatDiameter} mm`, 端面至圆柱末端深度: `${centerHole.depth} mm`,
        钻尖深度: `${centerHole.tipDepth} mm`,
      },
    }
  }
  if (thread) {
    const hand = thread.hand === 'right' ? '右旋' : '左旋'
    const code = `M${thread.diameter}×${thread.pitch}-${thread.grade} ${hand}`
    if (thread.kind === 'internal') {
      return {
        name: '内螺纹', code, original: thread.original,
        parameters: {
          有效深度: `${thread.length} mm`,
          底孔直径: `Ø${thread.drillDiameter} mm`,
          底孔圆柱深度: `${thread.drillDepth} mm`,
          钻尖深度: thread.tipDepth === 0 ? '0 mm（平底）' : `${thread.tipDepth} mm`,
        },
      }
    }
    return {
      name: '外螺纹', code, original: thread.original,
      parameters: { 有效长度: `${thread.length} mm`, 小径: `Ø${thread.rootDiameter} mm` },
    }
  }
  if (square) {
    return {
      name: '方头', original: square.original,
      parameters: { 对边: `□${square.side} mm`, 长度: `${square.length} mm`, 转角: `${square.angleDegrees}°` },
    }
  }
  if (slot) {
    return {
      name: '正面轴向长圆键槽', original: slot.original,
      parameters: {
        宽: `${slot.width} mm`, 总长: `${slot.totalLength} mm`,
        深: `${slot.depth} mm`, 左边距: `${slot.offset} mm`,
      },
    }
  }
}

function surface({ roughness }: Segment): Feature | undefined {
  if (!roughness) return
  return { name: '外圆粗糙度', code: roughnessText(roughness), parameters: {}, original: roughness.original }
}

function featureSummary(action: '新增' | '移除', item: Feature) {
  const title = action + item.name
  const parameters = Object.entries(item.parameters).map(([key, value]) => key + ' ' + value).join('，')
  if (item.code && !parameters) return [title + ' ' + item.code]
  if (item.code) return [title + ' ' + item.code, action === '移除' ? '原' + parameters : parameters]
  return [title + ' ' + parameters]
}

function featureChanges(before: Feature | undefined, after: Feature | undefined, notation = '原注法') {
  const changes: string[] = []
  if (before && after && before.name === after.name) {
    if (before.code && after.code && before.code !== after.code) {
      changes.push(`${after.name} ${before.code} → ${after.code}`)
    }
    for (const [key, value] of Object.entries(after.parameters)) {
      const old = before.parameters[key]
      if (old !== value) changes.push(`${after.name}${key} ${old} → ${value}`)
    }
  } else {
    if (before) changes.push(...featureSummary('移除', before))
    if (after) changes.push(...featureSummary('新增', after))
  }
  const old = before?.original
  const next = after?.original
  if (old === next) return changes
  if (old && next) changes.push(`${notation} “${old}” → “${next}”`)
  else if (old) changes.push(`移除${notation} “${old}”`)
  else if (next) changes.push(`新增${notation} “${next}”`)
  return changes
}

function diameterLimits(model: Model) {
  const limits = new Map<string, Tolerance>()
  for (const dimension of model.dimensions) {
    if (dimension.parameter === 'diameter') limits.set(dimension.featureId, dimension.tolerance)
  }
  return limits
}

function range(tolerance: Tolerance) {
  if (!tolerance) return '未指定配合'
  if (tolerance.state === 'review') return '待核'
  return `${(tolerance.lower / 1000).toFixed(3)}～${(tolerance.upper / 1000).toFixed(3)} mm`
}

function limitChange(before: Tolerance, after: Tolerance) {
  const old = range(before)
  const next = range(after)
  if (old === next && before?.state === after?.state) return
  const sample = '（样例待核）'
  if (before?.state === 'sample' && after?.state === 'sample') {
    return `极限尺寸${sample} ${old} → ${next}`
  }
  const from = before?.state === 'sample' ? old + sample : old
  const to = after?.state === 'sample' ? next + sample : next
  return `极限尺寸 ${from} → ${to}`
}

/**
 * Compare validated revisions in the same left-to-right order as the revision request.
 * @param parent Direct parent recipe.
 * @param current Revised recipe.
 * @returns Changed rows, or one explanation if the segment identities cannot be paired.
 */
export function stemDelta(parent: StemRecipe, current: StemRecipe): string[] {
  if (parent.segments.length !== current.segments.length) {
    return [`轴段数量 ${parent.segments.length} → ${current.segments.length}，无法与父版逐段对应。`]
  }
  const mismatch = parent.segments.findIndex((item, index) => item.id !== current.segments[index]?.id)
  if (mismatch >= 0) return [`轴段 ${mismatch + 1} 的编号或顺序与父版不一致，无法逐段对应。`]

  const before = stemModel(parent)
  const after = stemModel(current)
  const oldLimits = diameterLimits(before)
  const newLimits = diameterLimits(after)
  const rows: string[] = []
  for (const [index, segment] of after.segments.entries()) {
    const old = before.segments[index]
    if (!old) continue
    const prefix = segment.name + ' · '
    if (old.length !== segment.length) rows.push(prefix + `段长 ${old.length} → ${segment.length} mm`)
    if (old.diameter !== segment.diameter) rows.push(prefix + `轴径 Ø${old.diameter} → Ø${segment.diameter} mm`)
    if (old.designation !== segment.designation) {
      rows.push(prefix + `配合 ${old.designation ?? '未指定'} → ${segment.designation ?? '未指定'}`)
    }
    const limits = limitChange(oldLimits.get(old.id) ?? null, newLimits.get(segment.id) ?? null)
    if (limits) rows.push(prefix + limits)
    for (const change of featureChanges(feature(old), feature(segment))) rows.push(prefix + change)
    for (const change of featureChanges(surface(old), surface(segment), '外圆粗糙度原注法')) rows.push(prefix + change)
  }
  for (const [index, shoulder] of after.shoulders.entries()) {
    const old = before.shoulders[index]
    if (old && old.x !== shoulder.x) rows.push(`${shoulder.name} · 距左端 ${old.x} → ${shoulder.x} mm`)
  }
  if (before.totalLength !== after.totalLength) {
    rows.push(`总长（参考） ${before.totalLength} → ${after.totalLength} mm`)
  }
  for (const [role, label] of datumRoles) {
    const previous = datumText(parent, role)
    const next = datumText(current, role)
    if (previous !== next) rows.push(label + ' · ' + previous + ' → ' + next)
  }
  return rows
}
