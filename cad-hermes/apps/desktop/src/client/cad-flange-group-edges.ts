import { sectionCenters, taperPinDiameters } from '../cad-flange-groups.ts'
import { additionalCuts } from '../cad-flange-section-cuts.ts'
import type { FlangeRecipe } from '../cad-flange.ts'
import type { FlangeSectionView } from './cad-flange-section-preview.tsx'

type Section = NonNullable<FlangeSectionView['section']>
type Point = Section['regions'][number]['points'][number]

export function groupEdges(recipe: FlangeRecipe, section: Section, feature: string, holeId: string) {
  const { frontY, backY } = section
  const group = recipe.additionalGroups?.find(row => holeId.startsWith(row.id + '-hole-'))
  if (!group || !feature.startsWith(group.id + '-')) return ''
  const kind = feature.slice(group.id.length + 1)
  const recess = group.countersink ?? group.counterbore
  const through = kind === 'holes'
  if (group.taperPin) {
    if (!through && kind !== 'taper-other') return ''
    const smallEnd = through ? group.taperPin.datum === 'small' : group.taperPin.datum === 'large'
    if (smallEnd) {
      const { small } = taperPinDiameters({ ...group, thickness: recipe.thickness })
      const hits = sectionCenters({ ...group, holeDiameter: small }, recipe.startAngleDegrees)
      if (!hits.some(hit => hit.holeId === holeId)) return ''
    }
  } else if (!through) {
    const depth = group.blindHole && (kind === 'blind-depth' || (kind === 'blind-tip-depth' && group.blindHole.tipDepth))
    if (!depth && (!recess || kind !== (group.countersink ? 'countersinks' : 'counterbores'))) return ''
  }
  const cut = additionalCuts(recipe, frontY, backY).find(row => row.holeId === holeId)
  if (!cut) return ''
  if (cut.drill) {
    // A blind drill or an eccentric cut missing the pilot indents just one face.
    if (recess && through) return ''
    const front = (group.blindHole ?? group.taperPin ?? recess)?.face === 'front'
    const face = front ? frontY : backY
    const edge = (front ? 1 : -1) * recipe.outerDiameter / 2
    const profile = cut.drill.trace([[-edge, face], [edge, face]]).slice(1, -1)
    const path = (points: Point[]) => 'M' + points.map(point => point.join(' ')).join('L')
    if (kind === 'blind-depth') return path(profile.slice(0, 2)) + path(profile.slice(-2))
    if (kind === 'blind-tip-depth') return path(profile.slice(1, -1))
    return path(profile)
  }
  return [cut.left, cut.right].map((wall) => {
    const path: Point[] = [[wall.front, frontY], ...(wall.transition ?? []), [wall.back, backY]]
    if (group.taperPin) return 'M' + path.map(point => point.join(' ')).join('L')
    if (recess?.face === 'back') path.reverse()
    const points = through ? path.slice(-2) : path.slice(0, -1)
    return 'M' + points.map(point => point.join(' ')).join('L')
  }).join(' ')
}
