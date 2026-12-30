/** Pattern instances shared by flange inspection, comparison and previews. */
import { flangeBatches, flangeInstanceId, taperPinDiameters, type FlangeRecipe } from '../cad-flange.ts'
import { taperCopy } from './cad-flange-taper.tsx'

/** Both drill depths belong to the same selectable circle in the end view. */
export function endViewFeature(feature?: string) {
  return feature?.replace(/blind-(?:tip-)?depth$/u, 'holes')
}

/** Use the same centres and stable angular identities as the exported drawing. */
export function holesOf(recipe: FlangeRecipe) {
  const operations = flangeBatches(recipe, 1994).find(batch => batch.id === 'holes')?.operations
  if (!operations?.length) throw new Error('法兰缺少孔组数据。')
  const circles = operations.filter(op => op.type === 'circle')
  const groups = [undefined, ...(recipe.additionalGroups ?? [])]
  let offset = 0
  return groups.flatMap((group) => {
    const { holeCount, holeDiameter, blindHole, countersink, counterbore, taperPin: pin } = group ?? recipe
    const name = pin ? taperCopy().type : blindHole ? '盲孔' : '通孔'
    const prefix = group ? group.id.toUpperCase() + ' ' : ''
    const diameter = countersink?.diameter ?? counterbore?.diameter ??
      taperPinDiameters({ holeDiameter, taperPin: pin, thickness: recipe.thickness }).large
    const batch = circles.slice(offset, offset + holeCount)
    if (batch.length !== holeCount) throw new Error('法兰缺少孔组数据。')
    offset += holeCount
    return batch.map((hole, index) => ({
      id: group ? hole.id : flangeInstanceId(index, holeCount),
      group, diameter, innerRadius: hole.radius, center: hole.center, number: index + 1,
      label: prefix + name + ' ' + String(index + 1),
    }))
  })
}
