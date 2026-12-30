import { expect, it } from 'vitest'
import { stemModel, stemRecipe } from '../src/cad-stem-model.ts'
import { stemProjection } from '../src/cad-stem-views.ts'

const centerHole = {
  form: 'B', diameter: 2.5, outerDiameter: 8, seatDiameter: 6.3, depth: 7, tipDepth: 0.75,
  original: '2×B2.5/8 中心孔，工作锥大径6.3，端面至圆柱末端深7，钻尖深0.75',
}

function project(end = 'both', length = 30) {
  const segments = [
    { diameter: 20, length, centerHole: end === 'right' ? undefined : centerHole },
    { diameter: 28, length: 90 },
    { diameter: 24, length, centerHole: end === 'left' ? undefined : centerHole },
  ]
  return stemProjection(stemModel(stemRecipe.parse({ units: 'mm', segments })))
}

it('projects the two included angles, cylindrical walls and tip inwards from each end', () => {
  const { views, totalLength } = project()
  expect(views.map(view => view.id)).toEqual(['stem-detail-1-centerHole', 'stem-detail-3-centerHole'])
  for (const view of views) {
    const main = view.entities.find(item => item.id === view.id + '-main-drill')
    if (main?.type !== 'polyline') throw new Error('Missing bore projection')
    expect(main).toMatchObject({ layer: 'HIDDEN', closed: false })
    const points = main.points.map(([x, y]) => [view.index === 0 ? x : totalLength - x, y])
    expect(points.map(point => point[1])).toEqual([4, 3.15, 1.25, 1.25, 0, -1.25, -1.25, -3.15, -4])
    expect(points[0]).toEqual([0, 4])
    expect(points.slice(3, 6)).toEqual([[7, 1.25], [7.75, 0], [7, -1.25]])
    const stations = points.map(point => point[0])
    expect(stations).toEqual(stations.toReversed())
    expect(stations[1]).toBeCloseTo(0.85 / Math.tan(Math.PI / 3), 10)
    expect(stations[2]! - stations[1]!).toBeCloseTo(1.9 / Math.tan(Math.PI / 6), 10)
  }
})

it.each(['left', 'right'])('binds five real dimensions to the %s section and retains the source', (end) => {
  const { views } = project(end)
  expect(views).toHaveLength(1)
  const view = views[0]!
  expect(view.index).toBe(end === 'left' ? 0 : 2)
  expect(view.source.original).toBe(centerHole.original)
  expect(view.values.map(value => value.parameter)).toEqual(['diameter', 'outerDiameter', 'seatDiameter', 'depth', 'tipDepth'])
  const section = view.entities.find(item => item.id === view.id + '-section')
  if (section?.type !== 'polyline') throw new Error('Missing section')
  expect(section.closed).toBe(true)
  expect(view.entities.find(item => item.id === view.id + '-material')).toMatchObject({
    type: 'hatch', points: section.points,
  })
  for (const value of view.values) {
    const dim = view.entities.find(item => item.id === value.dimensionId)
    if (dim?.type !== 'linear_dimension') throw new Error('Missing editable dimension')
    expect(section.points).toContainEqual(dim.start)
    expect(section.points).toContainEqual(dim.end)
    const axis = dim.angle === 90 ? 1 : 0
    expect(Math.abs(dim.end[axis] - dim.start[axis])).toBeCloseTo(value.nominal, 10)
    expect(dim.id).toBe(view.id + '-' + value.parameter + '-dimension')
  }
})

it('keeps the section break and shaft diameter station in the last micrometre of stock', () => {
  const { views, dimensions, totalLength } = project('both', 7.751)
  for (const view of views) {
    const section = view.entities.find(item => item.id === view.id + '-section')
    if (section?.type !== 'polyline') throw new Error('Missing section')
    const left = view.index === 0
    const points = left ? section.points : section.points.toReversed()
    const tip = points[12]!
    for (const [x] of points.slice(1, 7)) expect(left ? x - tip[0] : tip[0] - x).toBeGreaterThan(0)
    const shaft = dimensions.find(item => item.featureId === view.segment.id && item.parameter === 'diameter')
    expect(shaft?.start[0]).toBeCloseTo(left ? 7.7505 : totalLength - 7.7505, 10)
  }
})
