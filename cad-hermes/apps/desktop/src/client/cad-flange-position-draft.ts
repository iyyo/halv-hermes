/** Ordered flange datum inputs stay incomplete until the user identifies each feature. */
import type { FlangeRecipe } from '../cad-flange.ts'
import { positionStatement } from '../cad-flange-position.ts'

type Position = NonNullable<FlangeRecipe['position']>
type Datum = Position['datums'][number]
type DatumInput = { label: string; target: Omit<Datum, 'label'> | null }
export type PositionDraft = {
  groupId: string
  tolerance: string
  datums: DatumInput[]
  original: string
}

const zh = {
  group: '位置度受控孔组', none: '无位置度', absent: '无', edit: '修改位置度', name: '孔组位置度',
  tolerance: '位置度公差带直径 (mm)', original: '位置度原注法', optional: '选填',
  datum: '基准', label: '代号', feature: '特征', select: '请选择', add: '添加基准', remove: '移除', up: '上移',
  front: '基体正面', back: '基体背面', boreAxis: '内孔轴线', outerAxis: '外圆轴线', holeAxis: '定位孔轴线',
  needThickness: '请补充法兰基体净厚，以便标注位置度', needTolerance: '请填写位置度公差带直径（mm）',
  precision: '位置度公差带直径最多支持 6 位小数', length: '位置度原注法最多 256 个字符',
  needFeature: '请按原图顺序选择位置度基准特征', needLabel: '基准代号须为 1 至 2 位大写英文字母',
}
const en: typeof zh = {
  group: 'Position control group', none: 'No position tolerance', absent: 'None', edit: 'Edit position', name: 'Hole position',
  tolerance: 'Position zone diameter (mm)', original: 'Original position callout', optional: 'Optional',
  datum: 'Datum', label: 'label', feature: 'feature', select: 'Select', add: 'Add datum', remove: 'Remove', up: 'Move up',
  front: 'Base front', back: 'Base back', boreAxis: 'Bore axis', outerAxis: 'Outer axis', holeAxis: 'Locating hole axis',
  needThickness: 'Enter the base thickness for the position callout.', needTolerance: 'Enter the position zone diameter in mm.',
  precision: 'Use up to 6 decimal places for position.', length: 'Use up to 256 characters for the original position callout.',
  needFeature: 'Select the datum features in drawing order.', needLabel: 'Use 1 or 2 uppercase letters for each datum.',
}

/** @returns Labels used in the revision form, confirmed values and comparison. */
export function positionCopy() {
  const lang = document.documentElement.lang
  return !lang || lang.startsWith('zh') ? zh : en
}

/** @param spec Active position requirement. @returns The drawing statement in the display language. */
export function positionDescription(spec: Position) {
  const copy = positionCopy()
  if (copy === zh) return positionStatement(spec)
  const title = `${spec.groupId.toUpperCase()} ${copy.name} Ø${spec.tolerance} mm`
  const refs = spec.datums.map(({ label, feature, groupId }) =>
    [label, groupId?.toUpperCase(), copy[feature]].filter(Boolean).join(' '))
  return [title, ...refs].join(' · ')
}

/** @param spec Parent callout. @returns A drawing-wide draft with no implied group or datum. */
export function positionDraft(spec: FlangeRecipe['position']): PositionDraft {
  return {
    groupId: spec?.groupId ?? 'none',
    tolerance: String(spec?.tolerance ?? ''),
    original: spec?.original ?? '',
    datums: spec?.datums.map(({ label, ...target }) => ({ label, target })) ?? [{ label: '', target: null }],
  }
}

/**
 * @param draft Textual values, shared across group selections.
 * @param thickness Pending base thickness.
 * @param decimals Effective precision before conversion to a JavaScript number.
 * @returns Only complete references for shared recipe validation, or an actionable input error.
 */
export function positionInput(draft: PositionDraft, thickness: string, decimals: number): {
  value?: Position
  issue?: string
} {
  if (draft.groupId === 'none') return {}
  const copy = positionCopy()
  if (!thickness) return { issue: copy.needThickness }
  if (!draft.tolerance) return { issue: copy.needTolerance }
  if (decimals > 6) return { issue: copy.precision }
  const original = draft.original.trim()
  if (original.length > 256) return { issue: copy.length }
  const datums: Datum[] = []
  for (const { label, target } of draft.datums) {
    if (!/^[A-Z]{1,2}$/u.test(label)) return { issue: copy.needLabel }
    if (!target) return { issue: copy.needFeature }
    datums.push({ label, ...target })
  }
  return { value: { groupId: draft.groupId, tolerance: Number(draft.tolerance), datums, ...(original && { original }) } }
}

/**
 * @param before Parent requirement.
 * @param after New requirement.
 * @returns Whether the controlled pattern, diameter or ordered datum references changed.
 */
export function positionChanged(before: FlangeRecipe['position'], after: FlangeRecipe['position']) {
  if (!before || !after) return before !== after
  if (before.groupId !== after.groupId || before.tolerance !== after.tolerance) return true
  return before.datums.length !== after.datums.length || before.datums.some((datum, index) => {
    const next = after.datums[index]
    return datum.label !== next?.label || datum.feature !== next.feature || datum.groupId !== next.groupId
  })
}
