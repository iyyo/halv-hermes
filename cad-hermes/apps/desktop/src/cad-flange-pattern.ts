import { flangeInstanceId, type FlangeRecipe } from './cad-flange.ts'
import { entityBounds } from './cad-sheet-bounds.ts'

type Point = [number, number]

/** Keep the original bearing in the note. Native three-point dimensions measure the smaller sector. */
function sector(degrees: number) {
  const signed = Math.abs(degrees) > 180 ? degrees - Math.sign(degrees) * 360 : degrees
  const expected = Number(Math.abs(signed).toFixed(8))
  if (Number(degrees.toFixed(8)) !== degrees || expected < 0.01 || expected > 179.99) return
  return { radians: signed * Math.PI / 180, expected }
}

/** Independent reference diagrams keep bolt-pattern angles clear of section cuts and countersink dimensions. */
export function flangePatternViews(recipe: FlangeRecipe, existing: readonly unknown[]) {
  const groups = [{ ...recipe, id: 'g1' }, ...recipe.additionalGroups ?? []]
    .map((group, index) => ({ group, index }))
    .filter(({ group }) => group.startAngleDegrees % 360 !== 0)
  if (!groups.length) return []
  const size = recipe.outerDiameter
  const top = Math.max(size * 0.75, ...existing.map(item => entityBounds(item)?.[3] ?? 0))
  return groups.map(({ group, index }, slot) => {
    const { id, startAngleDegrees, direction, holeCount } = group
    const prefix = 'pattern-' + id + '-'
    const source = (index ? 'flange.recipe.additionalGroups.' + String(index - 1) : 'flange.recipe') + '.startAngleDegrees'
    const first = (index ? id + '-' : '') + flangeInstanceId(0, holeCount)
    const sense = direction === 'clockwise' ? '顺时针' : '逆时针'
    const statement = id.toUpperCase() + ' 首孔 ' + String(startAngleDegrees) + '°（+X 起算）' + sense + '排孔'
    const row = Math.floor(slot / 2)
    const paired = groups.length > row * 2 + 1
    const x = paired ? (slot % 2 ? 0.32 : -0.32) * size : 0
    const y = top + (0.28 + row * 0.5) * size
    const center: Point = [x, y]
    const height = size * 0.018
    const note = {
      id: prefix + 'note', type: 'text' as const, source, text: statement, layer: 'NOTES',
      insert: [x - size * 0.2, y + size * 0.2], height: Math.min(height, size * 0.52 / statement.length),
    }
    const angle = sector(startAngleDegrees)
    const diagram = angle ? rays(prefix, source, center, size, angle) : []
    const entities = [note, ...diagram]
    const requirement = {
      id: prefix + 'angle', statement, source, scope: 'reference', entities: [first, ...entities.map(item => item.id)],
    }
    return { entities, requirement }
  })
}

function rays(prefix: string, source: string, center: Point, size: number, angle: { radians: number; expected: number }) {
  const { radians, expected } = angle
  const [x, y] = center
  const polar = (a: number, radius: number): Point => [x + radius * Math.cos(a), y + radius * Math.sin(a)]
  const zero = polar(0, size * 0.15)
  const first = polar(radians, size * 0.15)
  const line = (id: string, end: Point) => ({
    id: prefix + id, type: 'line' as const, layer: 'DIMENSIONS', source, start: center, end,
  })
  return [
    line('axis', zero), line('first', first),
    {
      id: prefix + 'angle-dimension', type: 'angular_dimension' as const, layer: 'DIMENSIONS', source,
      center, start: radians > 0 ? zero : first, end: radians > 0 ? first : zero,
      base: polar(radians / 2, size * 0.12), expected, height: size * 0.018,
    },
  ]
}
