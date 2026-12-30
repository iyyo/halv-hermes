import { flangeGeometryIssue, type FlangeRecipe } from '../cad-flange.ts'
import { flangeDrawingViews } from '../cad-flange-manifest.ts'
import { groupRecipe, GroupRecipeError } from '../cad-precision-groups.ts'
import { sectionThickness, type PrecisionReview } from '../cad-precision-contract.ts'
import { thicknessPrecisionIssue } from './cad-flange-edit-groups.ts'
import { flangeSectionViews, type FlangeSectionView } from './cad-flange-section-preview.tsx'

type Rebuild = NonNullable<PrecisionReview['rebuild']>
export type Selection = Parameters<typeof groupRecipe>[2][number]
type Preview = {
  recipe?: FlangeRecipe
  view?: FlangeSectionView | undefined
  payload?: (Selection | { selections: Selection[]; targetIndex?: number }) & { thickness?: number }
  issue?: string | undefined
}

/** Null denotes a pending group choice. Global thickness has no target index. */
export function rebuildPreview(rebuild: Rebuild, targetIndex: number | null | undefined,
  inputs: Partial<Selection>[], zh: boolean, thicknessText: string): Preview | undefined {
  if ('fullSection' in rebuild.change) {
    if (!thicknessText) return
    const issue = thicknessPrecisionIssue(thicknessText)
    if (issue) return { issue: zh ? issue : 'Flange thickness supports up to 8 decimal places.' }
    const parsed = sectionThickness.safeParse(Number(thicknessText))
    if (!parsed.success) return { issue: zh ? '法兰厚度须大于 0 且不超过 1000000 mm。'
      : 'Flange thickness must be greater than 0 and at most 1000000 mm.' }
    const thickness = parsed.data
    const preview = previewChange({ ...rebuild, change: { thickness } }, undefined, inputs, zh)
    if (!preview?.payload) return preview
    return { ...preview, payload: { ...preview.payload, thickness } }
  }
  return previewChange(rebuild, targetIndex, inputs, zh)
}

function previewChange(rebuild: Rebuild, targetIndex: number | null | undefined,
  inputs: Partial<Selection>[], zh: boolean): Preview | undefined {
  if (targetIndex === null) return
  const selections: Selection[] = []
  for (const { firstHandle, direction } of inputs) {
    if (!firstHandle || !direction) return
    selections.push({ firstHandle, direction })
  }
  try {
    const result = selections.length > 1 ? {
      recipe: groupRecipe(rebuild, targetIndex, selections),
      payload: targetIndex === undefined ? { selections } : { targetIndex, selections },
      issue: undefined,
    } : singleGroup(rebuild, selections[0])
    if (!result || result.issue) return { issue: result?.issue }
    const view = result.recipe.thickness
      ? flangeSectionViews(result.recipe, undefined, undefined, flangeDrawingViews(result.recipe).section).current
      : undefined
    return { ...result, view }
  } catch (error) {
    if (zh && error instanceof GroupRecipeError) return { issue: error.message }
    if ('thickness' in rebuild.change) return { issue: zh ? '无法生成 A-A 全剖，请核对法兰厚度和孔组参数。'
      : 'Cannot generate section A-A. Check flange thickness and hole groups.' }
    return { issue: zh ? '无法重建端视图，请核对目标孔组、各组首孔及改动后的孔距和孔径。'
      : 'Check the target group, first holes, spacing and diameters before rebuilding.' }
  }
}

function singleGroup(rebuild: Rebuild, selection: Selection | undefined) {
  const { outerDiameter, boreDiameter, holes, pitchDiameter, holeDiameter } = rebuild.candidate
  const first = holes.find(hole => hole.handle === selection?.firstHandle)
  if (!selection || !first) return
  const recipe: FlangeRecipe = {
    units: 'mm', outerDiameter, boreDiameter, pitchDiameter, holeDiameter, holeCount: holes.length,
    ...rebuild.change, startAngleDegrees: first.angleDegrees, direction: selection.direction,
  }
  return { recipe, payload: selection, issue: flangeGeometryIssue(recipe) }
}
