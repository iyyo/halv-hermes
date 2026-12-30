/** One controlled hole pattern, with ordered, explicitly identified datum features. */
import { z } from 'zod'
import type { FlangeRecipe } from './cad-flange.ts'

const groupId = z.string().regex(/^g[1-9]\d{0,5}$/u, '请按 G1、G2 等孔组编号选择实际孔组。')
const datum = z.strictObject({
  label: z.string().regex(/^[A-Z]{1,2}$/u, '基准代号须为一至两个大写英文字母。'),
  feature: z.enum(['front', 'back', 'boreAxis', 'outerAxis', 'holeAxis']),
  groupId: groupId.optional(),
})

export const flangePosition = z.strictObject({
  groupId,
  tolerance: z.number({ error: '请填写位置度公差带直径（mm）。' }),
  datums: z.array(datum).min(1, '请按原图顺序指定位置度基准。').max(3, '位置度最多支持三个独立基准。'),
  original: z.string().trim().min(1).max(256).optional(),
})

export type FlangePosition = z.infer<typeof flangePosition>
export const positionSource = 'flange.recipe.position.tolerance'

export function positionGroup<T extends Partial<FlangeRecipe>>(recipe: T, id: string) {
  return id === 'g1' ? recipe : recipe.additionalGroups?.find(group => group.id === id)
}

const features = {
  front: '基体正面', back: '基体背面', boreAxis: '内孔轴线', outerAxis: '外圆轴线',
}

export function positionStatement(spec: FlangePosition) {
  const title = `${spec.groupId.toUpperCase()} 孔组位置度 Ø${spec.tolerance} mm`
  const refs = spec.datums.map(({ label, feature, groupId }) => {
    const name = feature === 'holeAxis' ? `${groupId?.toUpperCase()} 定位孔轴线` : features[feature]
    return label + ' ' + name
  })
  return [title, ...refs].join(' · ')
}

type Requirement = { id: string; entities: string[] }

/** 同版孔径要求已关联逐孔圆、投影和详图，位置度复用同一组图元。 */
export function positionRequirement(spec: FlangePosition, requirements: Requirement[],
  annotations: readonly { id: string; targetId?: string | undefined }[]) {
  const holeKey = (id: string) => id === 'g1' ? 'hole' : id + '-hole'
  const targets = (key: string) => {
    const row = requirements.find(item => item.id === key)
    if (!row) throw new Error('位置度缺少对应的尺寸要求：' + key)
    return row.entities
  }
  const links = new Set(targets(holeKey(spec.groupId)))
  for (const { feature, groupId } of spec.datums) {
    if (feature === 'front' || feature === 'back') {
      links.add('section-' + feature)
      continue
    }
    const key = feature === 'holeAxis' ? holeKey(groupId ?? '') : feature === 'boreAxis' ? 'bore' : 'outer'
    for (const id of targets(key)) links.add(id)
  }
  for (const { id, targetId } of annotations) {
    if (targetId) links.add(targetId)
    links.add(id)
  }
  return { id: 'position', statement: positionStatement(spec), source: positionSource, scope: 'required', entities: [...links] }
}

export function positionIssue(recipe: Partial<FlangeRecipe>): string | undefined {
  if (!recipe.position) return
  const parsed = flangePosition.safeParse(recipe.position)
  if (!parsed.success) return parsed.error.issues[0]?.message ?? '请核对位置度要求。'
  const { tolerance, groupId, datums } = parsed.data
  if (recipe.thickness === undefined) return '请补充法兰基体净厚，核对位置度基准和 A-A 全剖。'
  if (!(tolerance > 0 && tolerance <= 1e6 && Number(tolerance.toFixed(6)) === tolerance)) {
    return '位置度公差带直径须大于 0 且不超过 1000000 mm，最多六位小数。'
  }
  const group = positionGroup(recipe, groupId)
  if (!group) return '位置度受控孔组不存在，请重新选择或移除位置度。'
  if (group.taperPin) return '位置度暂支持圆柱孔组，锥销孔请单独核对。'
  const labels = new Set<string>()
  const roles = new Set<string>()
  for (const ref of datums) {
    if (labels.has(ref.label)) return '位置度基准代号不能重复。'
    labels.add(ref.label)
    const face = ref.feature === 'front' || ref.feature === 'back'
    const role = face ? '基体端面' : ref.feature === 'holeAxis' ? '定位孔轴线' : '回转轴线'
    if (roles.has(role)) return '位置度请仅指定一个' + role + '基准。'
    roles.add(role)
    if (ref.feature === 'boreAxis' && !recipe.boreDiameter) return '盲法兰没有内孔轴线，请核对位置度基准。'
    if (ref.feature !== 'holeAxis') {
      if (ref.groupId !== undefined) return '仅定位孔轴线基准可指定孔组。'
      continue
    }
    if (!ref.groupId || ref.groupId === groupId) return '请为角向基准指定独立于受控孔组的定位孔。'
    const locating = positionGroup(recipe, ref.groupId)
    if (locating?.holeCount !== 1 || locating.taperPin || locating.counterbore || locating.countersink || locating.blindHole) {
      return '定位孔轴线基准须关联一个独立的单孔通孔组。'
    }
  }
}
