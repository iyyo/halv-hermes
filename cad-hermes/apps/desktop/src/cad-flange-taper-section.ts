/** Through taper-pin holes projected onto the first-hole section. */
import { taperPinDiameters, type FlangeHoleGroup, type FlangeRecipe } from './cad-flange.ts'

type TaperRecipe = Pick<FlangeRecipe, 'holeDiameter' | 'thickness' | 'taperPin'>
type Point = [number, number]

/** Resolve the two mouths in drawing order and identify the operator's nominal end. */
export function taperSection(recipe: TaperRecipe) {
  const pin = recipe.taperPin
  if (!pin) return undefined
  const { large, small } = taperPinDiameters(recipe)
  const largeFront = pin.face === 'front'
  const largeDatum = pin.datum === 'large'
  return {
    frontRadius: (largeFront ? large : small) / 2,
    backRadius: (largeFront ? small : large) / 2,
    nominalFront: largeFront === largeDatum,
    otherDiameter: largeDatum ? small : large,
  }
}

/** Axial section of an additional taper hole. The nominal diameter can refer to either face. */
export function taperDetail(group: FlangeHoleGroup, scale: number, x: number, top: number, thickness: number) {
  const section = taperSection({ ...group, thickness })
  if (!section) return
  const { frontRadius, backRadius } = section
  const bottom = top - thickness
  const width = Math.max(frontRadius, backRadius) + 10 * scale
  function wall(sign: 1 | -1): Point[] {
    const edge = x + sign * width
    const points: Point[] = [[edge, bottom], [x + sign * frontRadius, bottom], [x + sign * backRadius, top], [edge, top]]
    return sign === 1 ? points.reverse() : points
  }
  return { ...section, width, bottom, left: wall(-1), right: wall(1) }
}

/** Both inspection statements retain the same reference end, orientation and specification as the drawing. */
export function taperLabels(recipe: TaperRecipe & { holeCount: number }, pin: NonNullable<FlangeRecipe['taperPin']>) {
  const face = pin.face === 'front' ? '正面' : '背面'
  const datum = pin.datum === 'small' ? '小端' : '大端'
  const ends = taperPinDiameters(recipe)
  const other = pin.datum === 'small' ? 'large' : 'small'
  const title = `${recipe.holeCount}×锥销孔 ${face}大端`
  const prefix = `${title} 1:${pin.ratio} ${pin.specification}`
  return {
    note: `${title} ${datum}基准 Ø${recipe.holeDiameter} 锥度1:${pin.ratio} 规格${pin.specification}`,
    nominal: `${prefix} ${datum}基准 Ø${recipe.holeDiameter} mm`,
    other: `${prefix} ${other === 'large' ? '大端' : '小端'} Ø${Number(ends[other].toPrecision(12))} mm`,
  }
}

/** Keep the specification verbatim and rebuild the callout from the current revision. */
export function taperPinNote(recipe: FlangeRecipe, pin: NonNullable<FlangeRecipe['taperPin']>, lowestRow: number) {
  const text = taperLabels(recipe, pin).note
  const scale = recipe.outerDiameter / 200
  const height = Math.min(5, 200 / Array.from(text).length) * scale
  const insert: [number, number] = [-100 * scale, lowestRow - 24 * scale]
  return { id: 'taper-pin-note', layer: 'NOTES', type: 'text' as const, text, insert, height, source: 'flange.recipe.taperPin' }
}
