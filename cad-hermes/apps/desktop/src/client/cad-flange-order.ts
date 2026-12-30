import type { FlangeRecipe } from '../cad-flange.ts'

/** Show the numbering change even when reversing the order leaves the same geometry. */
export function flangeOrder(recipe: FlangeRecipe, index: number, zh: boolean) {
  const group = index === 0 ? recipe : recipe.additionalGroups?.[index - 1]
  if (!group) return
  const clockwise = group.direction === 'clockwise'
  const start = group.startAngleDegrees
  const next = start + (clockwise ? -360 : 360) / group.holeCount
  const angle = (degrees: number) => Number(((degrees % 360 + 360) % 360).toFixed(4)) % 360
  const id = 'G' + String(index + 1)
  return zh
    ? `${id} · ${clockwise ? '顺时针' : '逆时针'} · 首孔（双圈）${angle(start)}° → 第 2 孔 ${angle(next)}°`
    : `${id} · ${clockwise ? 'Clockwise' : 'Counterclockwise'} · First (double ring) ${angle(start)}° → Second ${angle(next)}°`
}
