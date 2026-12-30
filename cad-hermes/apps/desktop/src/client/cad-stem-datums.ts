import { stemDatumLabel, stemDatumX, type StemDatums, type StemRecipe } from '../cad-stem-model.ts'

export const datumRoles = [
  ['design', '设计基准'], ['measurement', '测量基准'], ['assembly', '装配基准'],
] as const

/** 检验与版本差异均按该版轴段长度计算位置。 */
export function datumText(recipe: StemRecipe, role: keyof StemDatums) {
  const value = recipe.datums?.[role]
  return value ? stemDatumLabel(value) + ' · 距左端 ' + String(stemDatumX(recipe, value)) + ' mm' : '未指定'
}
