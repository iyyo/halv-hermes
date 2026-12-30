import { flangeGeometryIssue, type FlangeRecipe } from './cad-flange.ts'
import type { PrecisionReview } from './cad-precision-contract.ts'

export class GroupRecipeError extends Error {}

type Rebuild = NonNullable<PrecisionReview['rebuild']>
type Selection = { firstHandle: string; direction: FlangeRecipe['direction'] }

/** Verified G numbers take precedence over diameter when a pitch edit swaps rings. */
export function sourceGroups(candidate: Rebuild['candidate']) {
  const groups = [candidate, ...candidate.additionalGroups ?? []]
  const order = candidate.sourceOrder
  if (!order) return groups
  return groups.map((group, index) => ({ group, number: order[index] ?? 0 }))
    .sort((a, b) => a.number - b.number).map(item => item.group)
}

/** Bind every starting angle to a hole in its own source group, even for unchanged groups. */
export function sourceRecipe(candidate: Rebuild['candidate'], selections: Selection[]): FlangeRecipe {
  const groups = sourceGroups(candidate)
  if (selections.length !== groups.length) throw new GroupRecipeError('请逐组确认首孔和编号方向。')
  const [primary, ...others] = groups.map(({ holes, pitchDiameter, holeDiameter }, index) => {
    const selection = selections[index]
    const first = holes.find(hole => hole.handle === selection?.firstHandle)
    if (!selection || !first) throw new GroupRecipeError('请选择本组原图中的首孔。')
    return { pitchDiameter, holeDiameter, holeCount: holes.length,
      startAngleDegrees: first.angleDegrees, direction: selection.direction }
  })
  if (!primary) throw new GroupRecipeError('原图孔组缺失，请重新读图。')
  const { outerDiameter, boreDiameter } = candidate
  const additionalGroups = others.map((group, index) => ({ id: 'g' + String(index + 2), ...group }))
  const recipe: FlangeRecipe = { units: 'mm', outerDiameter, boreDiameter, ...primary,
    ...(additionalGroups.length && { additionalGroups }) }
  const issue = flangeGeometryIssue(recipe)
  if (issue) throw new GroupRecipeError(issue)
  return recipe
}

/** Body thickness applies to every group. Hole edits require an explicit group. */
export function groupRecipe(rebuild: Rebuild, targetIndex: number | undefined, selections: Selection[]): FlangeRecipe {
  const original = sourceRecipe(rebuild.candidate, selections)
  const groups = original.additionalGroups
  const { change } = rebuild
  if ('fullSection' in change) throw new GroupRecipeError('请填写法兰厚度。')
  if ('thickness' in change) {
    if (targetIndex !== undefined) throw new GroupRecipeError('法兰厚度适用于整个零件，请取消孔组指定。')
    const target = { ...original, ...change }
    const issue = flangeGeometryIssue(target)
    if (issue) throw new GroupRecipeError(issue)
    return target
  }
  if (!groups || targetIndex === undefined || !Number.isInteger(targetIndex) || targetIndex < 0) {
    throw new GroupRecipeError('请选择需要修改的孔组。')
  }
  const selected = targetIndex === 0 ? original : groups[targetIndex - 1]
  if (!selected) throw new GroupRecipeError('请选择需要修改的孔组。')
  const updated = { ...selected, ...change }
  if (selected.holeCount === updated.holeCount && Math.abs(selected.pitchDiameter - updated.pitchDiameter) < 1e-7 &&
      Math.abs(selected.holeDiameter - updated.holeDiameter) < 1e-7) throw new GroupRecipeError('目标尺寸与所选孔组一致。')
  const target = targetIndex === 0 ? { ...original, ...change } : {
    ...original, additionalGroups: groups.map((group, i) => i + 1 === targetIndex ? { ...group, ...change } : group),
  }
  const issue = flangeGeometryIssue(target)
  if (issue) throw new GroupRecipeError(issue)
  return target
}
