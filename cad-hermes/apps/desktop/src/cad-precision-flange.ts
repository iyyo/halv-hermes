import { z } from 'zod'
import { flangeRecipe } from './cad-flange-manifest.ts'
import { flangeRebuild, sectionThickness, viewportHandle, type FlangeChange, type PrecisionReview } from './cad-precision-contract.ts'
import { canDraftConnection, connectionBore, connectionRecipe } from './cad-connection-flange.ts'
import { groupRecipe, sourceGroups, sourceRecipe } from './cad-precision-groups.ts'
import { precisionHash } from './cad-precision-evidence.ts'

const confirmation = z.strictObject({
  action: z.literal('precision-flange-draw'), sessionId: z.string().min(1).max(256),
  jobId: precisionHash, revision: z.int().positive(), requestId: z.uuid(), confirmThrough: z.literal(true),
  thickness: sectionThickness.optional(),
})
const selection = z.strictObject({ firstHandle: viewportHandle, direction: flangeRecipe.shape.direction })
const confirmedRebuild = z.union([
  confirmation.extend(selection.shape),
  confirmation.extend({ targetIndex: z.int().min(0).max(7).optional(), selections: z.array(selection).min(2).max(8) }),
])
export const confirmedFlange = z.union([
  confirmedRebuild,
  confirmation.omit({ thickness: true }).extend({ ...selection.shape, connection: connectionBore }),
])

export function drawingRecipe(review: PrecisionReview, action: z.infer<typeof confirmedFlange>) {
  if ('connection' in action) {
    if (!review.connectionDraft || !review.connectionGeometry || review.rebuild || review.rows.length ||
      review.viewMatches?.length || review.units !== 'mm' || !canDraftConnection(review)) {
      throw new Error('连接端依据已变化，请重新读图。')
    }
    return flangeRecipe.parse(connectionRecipe(review.connectionGeometry, action))
  }
  if (!review.rebuild) throw new Error('法兰依据已变化，请重新读图。')
  return confirmedRecipe(review.rebuild, action)
}

export function confirmedRecipe(rebuild: z.infer<typeof flangeRebuild>, action: z.infer<typeof confirmedRebuild>) {
  const needsThickness = 'fullSection' in rebuild.change
  if (needsThickness && action.thickness === undefined) throw new Error('请填写法兰厚度。')
  if (!needsThickness && action.thickness !== undefined) throw new Error('请按原请求确认图纸。')
  const change = action.thickness === undefined ? rebuild.change : { thickness: action.thickness }
  if ('selections' in action) {
    return flangeRecipe.parse(groupRecipe({ ...rebuild, change }, action.targetIndex, action.selections))
  }
  const original = sourceRecipe(rebuild.candidate, [action])
  return singleTarget(original, change)
}

function singleTarget(original: ReturnType<typeof sourceRecipe>, change: FlangeChange) {
  const target = flangeRecipe.parse({ ...original, ...change })
  if ('thickness' in change) return target
  if (original.holeCount === target.holeCount && Math.abs(original.pitchDiameter - target.pitchDiameter) < 1e-7 &&
      Math.abs(original.holeDiameter - target.holeDiameter) < 1e-7) throw new Error('目标尺寸与原图一致。')
  return target
}

const collection = z.object({
  units: z.literal(4), conflictCount: z.literal(0), flangeCandidate: z.unknown().optional(), flangeGroups: z.unknown().optional(),
})

export function rebuildFromReport(input: unknown, change: FlangeChange, target?: string) {
  const report = collection.safeParse(input)
  if (!report.success) return
  const { flangeCandidate, flangeGroups } = report.data
  const multiple = flangeGroups !== undefined
  if (multiple === (flangeCandidate !== undefined)) return
  const candidate = multiple ? flangeGroups : flangeCandidate
  const parsed = flangeRebuild.safeParse({ candidate, change, ...(target !== undefined && { target }) })
  if (!parsed.success || multiple !== !!parsed.data.candidate.additionalGroups) return
  const source = parsed.data.candidate
  try {
    const groups = sourceGroups(source)
    const original = sourceRecipe(source, groups.map(group => ({
      firstHandle: group.holes[0]?.handle ?? '', direction: 'clockwise',
    })))
    if (!multiple && !('fullSection' in change)) singleTarget(original, change)
    return parsed.data
  } catch {
    // A failed geometric check must leave ordinary dimension review available.
    return
  }
}
