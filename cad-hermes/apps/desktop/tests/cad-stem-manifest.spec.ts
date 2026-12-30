/** Synthetic profile dimensions for B107, with the single S01 sample column. */
import { expect, it } from 'vitest'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { stemInspection, stemManifest, stemRecipe, type StemRecipe } from '../src/cad-stem-manifest.ts'

const drawingId = '41f0c062-bb39-4c2b-8f27-0a58087852ab'
const left = { length: 25, diameter: 24 }
const middle = { id: 'guide', length: 60, diameter: 40, designation: 'k6' }
const right = { length: 35, diameter: 30 }
const recipe = stemRecipe.parse({ units: 'mm', segments: [left, middle, right] })

function draw(input: StemRecipe) {
  return parseLocalDrawing(JSON.stringify(stemManifest(input, drawingId)))
}

it('B107 produces a single mirrored profile, centerline and editable projected dimensions', () => {
  const drawing = draw(recipe)
  expect(drawing).toMatchObject({ version: 1, drawing_id: drawingId, units: 'mm' })
  expect(drawing.entities.find(item => item.type === 'polyline')).toMatchObject({
    layer: 'OUTLINE', closed: true, points: [
      [0, 12], [25, 12], [25, 20], [85, 20], [85, 15], [120, 15],
      [120, -15], [85, -15], [85, -20], [25, -20], [25, -12], [0, -12],
    ],
  })
  expect(drawing.layers?.['CENTER']?.linetype).toBe('CENTER')
  expect(drawing.entities.find(item => item.layer === 'CENTER')).toMatchObject({
    type: 'line', start: [-5, 0], end: [125, 0],
  })
  const dimensions = drawing.entities.filter(item => item.type === 'linear_dimension')
  expect(dimensions.map(item => [item.id, item.angle, item.expected])).toEqual([
    ['segment-1-length', 0, 25], ['segment-1-diameter', 90, 24],
    ['segment-guide-length', 0, 60], ['segment-guide-diameter', 90, 40],
    ['segment-3-length', 0, 35], ['segment-3-diameter', 90, 30], ['total-length', 0, 120],
  ])
  const notes = drawing.entities.filter(item => item.type === 'text').map(item => item.text)
  expect(notes).toEqual([expect.stringContaining('样例公差来源待核')])
  expect(notes[0]).not.toMatch(/Ø|k6|总长|参考/u)
  expect(drawing.requirements?.find(item => item.scope === 'reference')?.entities).toEqual(['stem-profile', 'total-length'])
})

it('B107 maps every characteristic back to its source, feature, view and dimension after parsing', () => {
  const inspection = stemInspection(recipe, drawingId)
  const drawing = draw(recipe)
  expect(inspection.characteristics).toHaveLength(7)
  expect(new Set(inspection.characteristics.map(item => item.id)).size).toBe(7)
  for (const item of inspection.characteristics) {
    expect(inspection.views.some(view => view.id === item.viewId)).toBe(true)
    expect(inspection.features.some(feature => feature.id === item.featureId)).toBe(true)
    const target = inspection.instances.find(instance => item.instanceIds.includes(instance.id))
    expect(target).toMatchObject({ featureId: item.featureId, viewId: item.viewId, entityId: 'stem-profile' })
    const requirement = drawing.requirements?.find(entry => entry.id === item.requirementId)
    expect(requirement).toMatchObject({
      entities: [target?.entityId, item.dimensionId], statement: item.statement, source: item.source,
    })
    expect(drawing.entities.find(entry => entry.id === item.dimensionId)).toMatchObject({
      type: 'linear_dimension', expected: item.nominal, source: item.source.path,
    })
    expect(item.review).toBe('待工程复核')
    expect(item.method).toBeNull()
    if (item.reference) {
      expect(item.positions).toEqual([])
      expect(item.parameter).toBe('totalLength')
    } else {
      expect(item.positions).toMatchObject([{ instanceId: target?.id }])
    }
  }
  const fit = inspection.characteristics.find(item => item.dimensionId === 'segment-guide-diameter')
  expect(fit).toMatchObject({
    source: { path: 'stem.segments[1].diameter', original: null }, designation: 'k6',
    nominal: 40, unit: 'mm', lowerLimit: 40.002, upperLimit: 40.018, lowerDeviation: 0.002, upperDeviation: 0.018,
    tolerance: {
      state: 'sample', unit: 'μm', deviations: { ei: 2, es: 18 }, width: 16,
      rules: [{
        fromExclusive: 30_000, through: 50_000, lowerInclusive: false, upperInclusive: true,
        reference: { standard: null, edition: null, tableNumber: null, sourcePage: null, reviewer: null },
      }],
    },
  })
  expect(fit?.statement).toContain('Ø40 k6')
  for (const item of inspection.characteristics.filter(entry => entry !== fit)) {
    expect(item).toMatchObject({ tolerance: null, lowerLimit: null, upperLimit: null, lowerDeviation: null, upperDeviation: null })
  }
})

it('B107 revises both shoulders, the dimension chain and S01 limits without renumbering', () => {
  const changed = stemRecipe.parse({
    units: 'mm', segments: [left, { ...middle, length: 65.125, diameter: 42.001 }, right],
  })
  const before = stemInspection(recipe, drawingId)
  const after = stemInspection(changed, drawingId)
  const drawing = draw(changed)
  expect(after.features.filter(feature => feature.type === 'shoulder')).toMatchObject([
    { name: '轴肩 1', x: 25, height: 9.0005, edgeIndices: [1, 9] },
    { name: '轴肩 2', x: 90.125, height: 6.0005, edgeIndices: [3, 7] },
  ])
  expect(drawing.entities.find(item => item.id === 'segment-3-length')).toMatchObject({
    start: [90.125, -15], end: [125.125, -15], expected: 35,
  })
  expect(drawing.entities.find(item => item.id === 'total-length')?.type).toBe('linear_dimension')
  expect(after.characteristics.at(-1)).toMatchObject({ nominal: 125.125, reference: true })
  expect(after.characteristics.find(item => item.dimensionId === 'segment-guide-diameter')).toMatchObject({
    lowerLimit: 42.003, upperLimit: 42.019,
  })
  expect(after.characteristics.map(item => item.id)).toEqual(before.characteristics.map(item => item.id))
  expect(after.characteristics.map(item => item.positions)).toEqual(before.characteristics.map(item => item.positions))
  expect(draw(recipe).entities.find(item => item.id === 'total-length')).toMatchObject({ expected: 120 })
})

it.each([
  [30, 'k6'], [50.001, 'k6'], [40, 'K6'], [40, 'k99'],
] as const)('B107 leaves Ø%s %s unresolved outside the S01 sample', (diameter, designation) => {
  const input = stemRecipe.parse({ units: 'mm', segments: [left, { length: 22, diameter, designation }] })
  const inspection = stemInspection(input, drawingId)
  expect(inspection.characteristics.find(item => item.dimensionId === 'segment-2-diameter')).toMatchObject({
    designation, lowerLimit: null, upperLimit: null, tolerance: { state: 'review' },
  })
  expect(draw(input).entities.find(item => item.type === 'text')?.text).toContain('未核定轴径公差')
})

it('B107 sums decimal lengths in μm and accepts the closed end of the sample band', () => {
  const input = stemRecipe.parse({
    units: 'mm', segments: [{ ...left, length: 0.1 }, { ...middle, length: 0.2, diameter: 50 }],
  })
  expect(draw(input).entities.find(item => item.id === 'total-length')).toMatchObject({ expected: 0.3 })
  expect(stemInspection(input, drawingId).characteristics.find(item => item.designation)).toMatchObject({
    lowerLimit: 50.002, upperLimit: 50.018,
  })
})

it('B107 rejects ambiguous segment identities, missing dimensions and unsupported precision or units', () => {
  for (const segments of [
    [], [left], [left, { length: 12 }], [left, { ...middle, length: 0 }], [left, { ...middle, diameter: -1 }],
    [left, { ...middle, diameter: 30.0001 }], [left, { ...middle, length: 0.00001 }],
    [left, { ...middle, length: 1e6 }], [left, { ...middle, diameter: left.diameter }],
    [left, { ...middle, id: '1' }], [left, { ...middle, id: 'a/b' }], [left, { ...middle, designation: ' ' }],
    [left, { ...middle, status: 'approved' }], [left, { ...middle, lowerDeviation: 0 }],
  ]) {
    expect(stemRecipe.safeParse({ units: 'mm', segments }).success).toBe(false)
  }
  expect(stemRecipe.safeParse({ ...recipe, units: 'inch' }).success).toBe(false)
  expect(stemRecipe.safeParse({ ...recipe, table: [] }).success).toBe(false)
})

it('B107 keeps the largest supported chain inside the parser limits', () => {
  const segments = Array.from({ length: 500 }, (_, index) => index % 2 === 0 ? left : right)
  const full = stemRecipe.parse({ units: 'mm', segments })
  expect(draw(full).requirements).toHaveLength(1001)
  expect(stemRecipe.safeParse({ units: 'mm', segments: [...segments, left] }).success).toBe(false)
})
