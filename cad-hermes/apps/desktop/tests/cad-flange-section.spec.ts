/** V01 projection, machining face and material boundaries in the common drawing format. */
import { expect, it } from 'vitest'
import { flangeGeometryIssue, type FlangeRecipe } from '../src/cad-flange.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, flangeRecipe } from '../src/cad-flange-manifest.ts'
import { flangeSection } from '../src/cad-flange-section.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'

const drawingId = '6de31263-2a85-4d41-affc-2618259e944d'
const end: FlangeRecipe = {
  units: 'mm', outerDiameter: 200, boreDiameter: 100, pitchDiameter: 150, holeCount: 4,
  holeDiameter: 18, startAngleDegrees: 0, direction: 'counterclockwise',
}
const counterbore = { diameter: 28, depth: 6, face: 'front' } as const
const full = { ...end, thickness: 24, counterbore }

function draw(recipe: FlangeRecipe) {
  const manifest = flangeManifest({ drawingId, recipe: flangeRecipe.parse(recipe) })
  return parseLocalDrawing(JSON.stringify(manifest))
}

function sectionOf(recipe: FlangeRecipe) {
  const section = flangeSection(recipe)
  if (!section) throw new Error('Expected an A-A section')
  return section
}

type Drawing = ReturnType<typeof draw>

function line(drawing: Drawing, id: string) {
  const entity = drawing.entities.find(item => item.id === id)
  if (entity?.type !== 'line') throw new Error('Missing line ' + id)
  return entity
}

// Intersect each hatch independently, away from horizontal boundaries, including its implicit closing edge.
function intervals(drawing: Drawing, y: number) {
  return drawing.entities.filter(item => item.type === 'hatch').map(({ points }) => {
    const xs = []
    let previous = points.at(-1)
    for (const point of points) {
      if (previous && (previous[1] < y) !== (point[1] < y)) {
        expect(previous[0]).toBe(point[0])
        xs.push(point[0])
      }
      previous = point
    }
    expect(xs).toHaveLength(2)
    return [Math.min(...xs), Math.max(...xs)] as const
  }).sort(([a], [b]) => a - b)
}

it('keeps the single end view without thickness and adds a straight through section with thickness alone', () => {
  expect(flangeSection(end)).toBeUndefined()
  const original = draw(end)
  expect(original.entities.filter(item => item.layer !== 'CENTER')).toHaveLength(10)
  expect(original.entities.filter(item => item.layer === 'CENTER').map(item => item.id)).toEqual(['pitch-circle'])
  expect(original.requirements?.map(item => item.id)).toEqual(['outer', 'bore', 'hole', 'pitch'])
  const recipe = { ...end, thickness: 24.5 }
  const drawing = draw(recipe)
  const { frontY, backY, shoulderY } = sectionOf(recipe)
  expect(shoulderY).toBeUndefined()
  expect(intervals(drawing, (frontY + backY) / 2)).toEqual([[-100, -84], [-66, -50], [50, 66], [84, 100]])
  expect(drawing.entities.filter(item => item.type === 'linear_dimension').map(item => item.expected))
    .toEqual([200, 100, 150, 18, 24.5])
  expect(drawing.layers).not.toHaveProperty('COUNTERBORE')
})

it.each(['front', 'back'] as const)('cuts the step from the %s face and leaves both diameters and the bore empty', (face) => {
  const recipe = { ...full, counterbore: { ...counterbore, face } }
  const drawing = draw(recipe)
  const { regions, frontY, backY, shoulderY } = sectionOf(recipe)
  const faceY = face === 'front' ? frontY : backY
  const sign = face === 'front' ? 1 : -1
  expect(shoulderY).toBe(faceY + sign * 6)
  expect(intervals(drawing, faceY + sign * 3)).toEqual([[-100, -89], [-61, -50], [50, 61], [89, 100]])
  expect(intervals(drawing, faceY + sign * 15)).toEqual([[-100, -84], [-66, -50], [50, 66], [84, 100]])
  expect(drawing.layers?.COUNTERBORE?.linetype).toBe(face === 'front' ? 'CONTINUOUS' : 'DASHED')
  const holes = drawing.entities.filter(item => item.type === 'circle').filter(item => item.layer === 'HOLES')
  const recesses = drawing.entities.filter(item => item.layer === 'COUNTERBORE')
  expect(recesses).toHaveLength(4)
  expect(recesses).toMatchObject(holes.map((hole) => {
    if (!hole.id) throw new Error('Missing through-hole identity')
    return { id: 'counterbore-' + hole.id, center: hole.center, radius: 14 }
  }))
  expect(drawing.entities.find(item => item.id === 'counterbore-depth-dimension')).toMatchObject({
    start: [89, faceY], end: [89, shoulderY], angle: 90, expected: 6,
  })
  expect(drawing.entities.filter(item => item.type === 'linear_dimension').map(item => item.expected))
    .toEqual([200, 100, 150, 18, 24, 28, 6])
  expect(regions).toHaveLength(4)
  for (const { id, hatchId, points } of regions) {
    expect(points).toHaveLength(6)
    expect(drawing.entities.find(item => item.id === id)).toMatchObject({ type: 'polyline', closed: true, layer: 'SECTION', points })
    expect(drawing.entities.find(item => item.id === hatchId)).toMatchObject({ type: 'hatch', layer: 'HATCH', points })
  }
  for (const id of ['thickness', 'hole', 'pitch', 'counterbore-diameter', 'counterbore-depth']) {
    const linked = drawing.requirements?.find(item => item.id === id)?.entities
    expect(linked).toContain(id + '-dimension')
    expect(linked).toContain('section-right-outer')
    expect(linked).toContain('hatch-left-inner')
    if (id.startsWith('counterbore')) expect(linked).toContain('counterbore-hole-0-of-1')
  }
})

it.each([
  { holeCount: 1, startAngleDegrees: 90, direction: 'clockwise' },
  { holeCount: 5, startAngleDegrees: -37, direction: 'counterclockwise' },
  { holeCount: 6, startAngleDegrees: 210, direction: 'clockwise' },
  { holeCount: 8, startAngleDegrees: 360, direction: 'counterclockwise' },
] as const)('projects only pierced holes with parallel normal arrows for $holeCount holes at $startAngleDegrees degrees', (pattern) => {
  const recipe = { ...full, ...pattern }
  const drawing = draw(recipe)
  const { axes, frontY } = sectionOf(recipe)
  const angle = pattern.startAngleDegrees * Math.PI / 180
  const x = Math.cos(angle)
  const y = Math.sin(angle)
  const cut = line(drawing, 'cut-axis')
  expect(cut.end[0]).toBeCloseTo(105 * x)
  expect(cut.end[1]).toBeCloseTo(105 * y)
  for (const id of ['outer-dimension', 'pitch-dimension']) {
    const dimension = drawing.entities.find(item => item.id === id)
    if (dimension?.type !== 'linear_dimension') throw new Error('Missing end-view diameter ' + id)
    const radians = dimension.angle * Math.PI / 180
    expect(Math.abs(Math.cos(radians) * x + Math.sin(radians) * y)).toBeCloseTo(1)
    expect(dimension.base[1]).toBeGreaterThanOrEqual(0)
    expect(Math.hypot(...dimension.base)).toBeGreaterThan(100)
    for (const [px, py] of [dimension.start, dimension.end]) {
      expect(px * y - py * x).toBeCloseTo(0)
      expect(Math.abs(px * x + py * y)).toBeLessThan(105)
    }
  }
  for (const side of ['left', 'right']) {
    const arrow = line(drawing, 'cut-' + side + '-arrow')
    expect(arrow.end[0] * y - arrow.end[1] * x).toBeCloseTo(0)
    expect(arrow.end[0] - arrow.start[0]).toBeCloseTo(15 * y)
    expect(arrow.end[1] - arrow.start[1]).toBeCloseTo(-15 * x)
  }
  for (const axis of axes) {
    const hole = drawing.entities.find(item => item.id === axis.holeId)
    if (hole?.type !== 'circle') throw new Error('Expected a through hole')
    expect(hole.center[0] * x + hole.center[1] * y).toBeCloseTo(axis.x)
    expect(hole.center[0] * y - hole.center[1] * x).toBeCloseTo(0)
    expect(line(drawing, 'section-axis-' + axis.holeId).start[0]).toBe(axis.x)
  }
  if (pattern.holeCount % 2) {
    expect(axes).toEqual([{ holeId: 'hole-0-of-1', x: 75 }])
    expect(intervals(drawing, frontY + 1)).toEqual([[-100, -50], [50, 61], [89, 100]])
    expect(drawing.requirements?.find(item => item.id === 'hole')?.entities).not.toContain('section-left-solid')
  } else {
    expect(axes).toEqual([{ holeId: 'hole-1-of-2', x: -75 }, { holeId: 'hole-0-of-1', x: 75 }])
  }
})

it('links the inspection positions to the pierced holes, their steps and the body across both views', () => {
  const recipe = { ...full, holeCount: 5, startAngleDegrees: -37 }
  const drawing = draw(recipe)
  const inspection = flangeInspection(drawingId, { drawingId, recipe }, drawing)
  expect(inspection.views.map(view => view.id)).toEqual(['end-view', 'section-aa'])
  expect(inspection.instances).toHaveLength(12)
  expect(inspection.characteristics.map(item => [item.requirementId, item.viewId])).toEqual([
    ['outer', 'end-view'], ['bore', 'section-aa'], ['hole', 'section-aa'], ['pitch', 'end-view'],
    ['thickness', 'section-aa'], ['counterbore-diameter', 'section-aa'], ['counterbore-depth', 'section-aa'],
  ])
  const step = inspection.instances.find(item => item.id === 'counterbore-hole-0-of-1')
  expect(step?.throughHoleId).toBe('hole-0-of-1')
  expect(step?.sectionEntityIds).toEqual(['section-right-inner', 'hatch-right-inner', 'section-right-outer', 'hatch-right-outer'])
})

it('updates the V01 floor and through diameter while keeping the cutting marks, recess circles and all IDs', () => {
  const first = draw(full)
  const second = draw({ ...full, holeDiameter: 20, counterbore: { ...counterbore, depth: 9 } })
  const { frontY } = sectionOf(full)
  expect(first.entities.map(item => item.id)).toEqual(second.entities.map(item => item.id))
  expect(first.requirements?.map(item => item.entities)).toEqual(second.requirements?.map(item => item.entities))
  for (const layer of ['OUTLINE', 'CENTER', 'COUNTERBORE', 'CUT']) {
    expect(first.entities.filter(item => item.layer === layer)).toEqual(second.entities.filter(item => item.layer === layer))
  }
  expect(second.entities.filter(item => item.layer === 'HOLES')).toMatchObject(Array(4).fill({ radius: 10 }))
  expect(intervals(first, frontY + 7)).toEqual([[-100, -84], [-66, -50], [50, 66], [84, 100]])
  expect(intervals(second, frontY + 7)).toEqual([[-100, -89], [-61, -50], [50, 61], [89, 100]])
  expect(intervals(second, frontY + 10)).toEqual([[-100, -85], [-65, -50], [50, 65], [85, 100]])
  expect(second.entities.filter(item => item.type === 'linear_dimension').map(item => item.expected))
    .toEqual([200, 100, 150, 20, 24, 28, 9])
})

it('requires an explicit machining face, positive thickness and a complete cylindrical step', () => {
  for (const invalid of [
    { ...end, counterbore }, { ...full, thickness: 0 }, { ...full, thickness: Infinity },
    { ...full, counterbore: { diameter: 28, depth: 6 } }, { ...full, counterbore: { ...counterbore, face: 'both' } },
    { ...full, counterbore: { ...counterbore, depth: 0 } }, { ...full, counterbore: { ...counterbore, depth: 24 } },
    { ...full, counterbore: { ...counterbore, diameter: 18 } }, { ...full, counterbore: { ...counterbore, angle: 90 } },
  ]) expect(flangeRecipe.safeParse(invalid).success).toBe(false)
})

it.each([
  { changes: { pitchDiameter: 128 }, conflict: '内孔' },
  { changes: { pitchDiameter: 172 }, conflict: '外缘' },
  { changes: { holeCount: 18 }, conflict: '相邻孔' },
])('checks the larger diameter against $conflict and reports the shared issue', ({ changes, conflict }) => {
  const recipe = { ...full, ...changes }
  const issue = flangeGeometryIssue(recipe)
  expect(flangeGeometryIssue({ ...recipe, counterbore: undefined })).toBeUndefined()
  expect(issue).toContain(conflict)
  expect(flangeRecipe.safeParse(recipe).success).toBe(false)
  expect(() => flangeManifest({ drawingId, recipe })).toThrow(issue)
})
