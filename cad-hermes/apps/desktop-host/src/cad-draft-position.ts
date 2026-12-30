/** Host-side validation of a single, explicitly referenced flange hole pattern. */
import { z } from 'zod'
import type { FlangeSection } from './cad-draft-section.ts'

const groupId = z.string().regex(/^g[1-9]\d{0,5}$/u)
const datum = z.strictObject({
  label: z.string().regex(/^[A-Z]{1,2}$/u),
  feature: z.enum(['front', 'back', 'boreAxis', 'outerAxis', 'holeAxis']),
  groupId: groupId.optional(),
})
const fields = z.strictObject({
  groupId,
  tolerance: z.number().positive().max(1e6).refine(value => Number(value.toFixed(6)) === value),
  datums: z.array(datum).min(1).max(3),
  original: z.string().trim().min(1).max(256).optional(),
})
export type Position = z.infer<typeof fields>
export interface PositionDetails {
  position?: Partial<Position>
  positionIssue?: string
}

const groupLabel = '受控圆柱孔组的实际编号（主组 G1，附加组按原 ID）'
export const invalidTolerance = '公差带直径 Ø（mm，须大于 0 且不超过 1000000，最多 6 位小数）'
const datumLabel = '按设计依据依次列出 1～3 个基准的代号（1～2 位大写字母）和对应特征（基体正面或背面、内孔或外圆轴线、指定组的定位孔轴线）'
const role = { front: '基体端面', back: '基体端面', boreAxis: '回转轴线', outerAxis: '回转轴线', holeAxis: '定位孔轴线' }

function referenceIssue({ datums, groupId }: Partial<Position>) {
  if (!fields.shape.datums.safeParse(datums).success || !datums) return datumLabel
  const labels = new Set<string>()
  const roles = new Set<string>()
  for (const ref of datums) {
    if (labels.has(ref.label)) return '基准代号不能重复，请按顺序重新指定'
    if (roles.has(role[ref.feature])) return '最多指定一个' + role[ref.feature] + '基准，请按顺序重新指定'
    if (ref.feature === 'holeAxis') {
      if (!ref.groupId || ref.groupId === groupId) return '角向基准须指定与受控组不同的独立定位孔组'
    } else if (ref.groupId !== undefined) return '仅定位孔轴线基准可带孔组编号'
    labels.add(ref.label)
    roles.add(role[ref.feature])
  }
}

/** Strict tool fields, independent of the parent or pending geometry. */
export const positionSchema = fields.refine(value => !referenceIssue(value))

interface Pattern {
  holeCount?: number
  taperPin?: unknown
  blindHole?: unknown
  counterbore?: unknown
  countersink?: unknown
}
interface Body extends Pattern {
  boreDiameter?: number | undefined
  additionalGroups?: (Pattern & { id: string })[]
}

/** @returns The conflict with the actual saved groups or the current section. */
export function positionConflict(position: Partial<Position>, body: Body) {
  const group = (id: string) => id === 'g1' ? body : body.additionalGroups?.find(item => item.id === id)
  if (position.groupId) {
    const controlled = group(position.groupId)
    if (!controlled) return '位置度受控孔组不存在，请核对孔组编号'
    if (controlled.taperPin) return '位置度受控孔组须为圆柱孔，暂不支持锥销孔'
  }
  for (const ref of position.datums ?? []) {
    if (ref.feature === 'boreAxis' && body.boreDiameter === 0) return '盲法兰没有内孔轴线，请重新指定位置度基准'
    if (ref.feature !== 'holeAxis' || !ref.groupId) continue
    const locator = group(ref.groupId)
    if (!locator || (locator.holeCount !== undefined && locator.holeCount !== 1) ||
        locator.blindHole || locator.counterbore || locator.countersink || locator.taperPin) {
      return '位置度定位孔轴线基准须对应独立的单孔通孔组，不能有沉孔、锥度或盲孔'
    }
  }
}

function sectionBody(request: FlangeSection): Body {
  if (request.revision?.positionParent) return request.revision.positionParent
  if (request.groups) {
    const [first, ...additionalGroups] = request.groups.patterns
    return { ...first, additionalGroups, boreDiameter: request.groups.blind ? 0 : request.groups.boreDiameter }
  }
  return { ...request.flange, taperPin: request.taperPin, blindHole: request.blindHole,
    counterbore: request.counterbore, countersink: request.countersink }
}

/** @param request - Current section including unresolved hole and datum references.
 * @returns One clarification without choosing any datum or suggesting a value.
 */
export function positionQuestion(request: FlangeSection) {
  const { position, positionIssue } = request
  if (!position) return
  const missing: string[] = []
  if (positionIssue) missing.push(positionIssue)
  if (!groupId.safeParse(position.groupId).success) missing.push(groupLabel)
  if (!positionIssue && !fields.shape.tolerance.safeParse(position.tolerance).success) missing.push(invalidTolerance)
  const issue = referenceIssue(position) ?? positionConflict(position, sectionBody(request))
  if (issue) missing.push(issue)
  if (!request.thickness) missing.push('基体净厚（mm，不含凸高）')
  if (request.generic) missing.push('确认端视图和 A-A 全剖')
  if (!missing.length) return
  return { id: 'flange_position', question: '请确认法兰孔组位置度，' + missing.join('、') + '。', options: [] }
}
