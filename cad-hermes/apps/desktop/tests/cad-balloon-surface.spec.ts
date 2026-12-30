/** B104/S03 外圆粗糙度符号、气泡锚点及改版编号。 */
import { expect, it } from 'vitest'
import { balloonCandidates } from '../src/cad-balloon-candidates.ts'
import type { BalloonCandidate, BalloonPlan, BalloonPoint, BalloonScene } from '../src/cad-balloon-contract.ts'
import { layoutBalloons } from '../src/cad-balloon-layout.ts'
import { balloonScene } from '../src/cad-balloon-scene.ts'
import { inspectionSheet } from '../src/cad-inspection-contract.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import type { StemRoughness } from '../src/cad-stem-features.ts'
import { stemInspection, stemManifest, stemRecipe } from '../src/cad-stem-manifest.ts'
import { surfaceGeometry } from '../src/cad-surface-geometry.ts'

const drawingId = '1a5f02bc-f379-4774-88c1-8fb0e8609325'
const dimensionId = 'segment-2-roughness'
const standard = { parameter: 'Ra', value: 1.6, unit: 'μm' } as const
const vertical = { ...standard, point: [0, 0], base: [0, 20], height: 10 } as const

it('places the right-facing symbol, arrow wings, text baseline and estimated center in drawing units', () => {
  const { lines, circle, insert, text, anchor } = surfaceGeometry(vertical)
  const span = 10 / Math.sqrt(3)
  const right = 20 + 2 * span
  expect(lines).toHaveLength(8)
  expect(lines).toContainEqual([[0, 0], [0, 20]])
  expect(lines).toContainEqual([[0, 20], [20, 20]])
  for (const x of [-1.5, 1.5]) expect(lines).toContainEqual([[0, 0], [x, 8]])
  expect(lines).toContainEqual([[-1.5, 8], [1.5, 8]])
  expect(lines).toContainEqual([[20, 20], [20 - span, 30]])
  expect(lines).toContainEqual([[20, 20], [right, 40]])
  expect(lines.at(-1)?.[1][0]).toBeCloseTo(right + 56)
  expect(circle).toBeUndefined()
  expect(text).toBe('Ra 1.6')
  expect(insert).toEqual([right + 4, 45])
  expect(anchor[0]).toBeCloseTo(right + 28)
  expect(anchor[1]).toBe(50)
})

it('uses a crossbar or a circle according to material removal and prints six-place decimals', () => {
  const required = surfaceGeometry({ ...vertical, removal: 'required', parameter: 'Rz', value: 0.000001 })
  const span = 10 / Math.sqrt(3)
  expect(required.lines).toContainEqual([[20 - span, 30], [20 + span, 30]])
  expect(required.circle).toBeUndefined()
  expect(required.text).toBe('Rz 0.000001')
  const prohibited = surfaceGeometry({ ...vertical, removal: 'prohibited', value: 1e6 })
  expect(prohibited.lines).toHaveLength(8)
  expect(prohibited.circle).toEqual({ center: [20, 26], radius: 3 })
  expect(prohibited.text).toBe('Ra 1000000')
})

function source(removal?: StemRoughness['removal'], anchor?: BalloonPoint, value = 1.6) {
  const recipe = stemRecipe.parse({ units: 'mm', segments: [
    { length: 50, diameter: 30 },
    { length: 90, diameter: 40, slot: { width: 8, totalLength: 36, depth: 4, offset: 20, face: 'front' },
      ...(removal && { roughness: { ...standard, removal, value } }) },
    { length: 40, diameter: 24 },
  ] })
  const drawing = parseLocalDrawing(JSON.stringify(stemManifest(recipe, drawingId)))
  const data = stemInspection(recipe, drawingId)
  const sheet = inspectionSheet.parse({
    ...data, part: 'stem', characteristics: data.characteristics.map(item => ({
      ...item, views: [item.viewId], toleranceSource: null,
      readback: anchor && item.dimensionId === dimensionId ? { handle: 'AC', value, anchor } : null,
      positions: item.positions.map(position => ({ ...position, label: item.name })),
    })),
  })
  return { drawing, sheet, parentId: null, scene: balloonScene(drawing, sheet) }
}

function protectedAt(scene: BalloonScene, [x, y]: BalloonPoint) {
  return scene.obstacles.some(box => box.left <= x && x <= box.right && box.bottom <= y && y <= box.top)
}

it('protects the finish lines, circle and full text width and anchors one balloon in each mode', () => {
  const input = source('prohibited')
  const { drawing, scene } = input
  const entity = drawing.entities.find(item => item.id === dimensionId)
  if (entity?.type !== 'surface_finish') throw new Error('缺少外圆粗糙度图元')
  const { lines, circle, anchor, insert, text } = surfaceGeometry(entity)
  if (!circle) throw new Error('缺少禁止去除材料圆')
  const path = scene.paths.find(row => row.layer === 'DIMENSIONS' && row.d.includes('M' + entity.point.join(' ') + ' L'))
  expect(path?.d.match(/ A/gu)).toHaveLength(2)
  for (const [a, b] of lines) {
    expect(path?.d).toContain('M' + a.join(' ') + ' L' + b.join(' '))
    expect(protectedAt(scene, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2])).toBe(true)
  }
  expect(protectedAt(scene, [circle.center[0] + circle.radius, circle.center[1]])).toBe(true)
  const label = scene.texts.find(row => row.text === text)
  expect(label).toMatchObject({ at: anchor, angle: 0, height: entity.height })
  expect(label?.bounds?.left).toBeLessThan(insert[0])
  expect(label?.bounds?.right).toBeGreaterThan(2 * anchor[0] - insert[0])
  expect(scene.obstacles).toContainEqual(label?.bounds)
  expect(scene.anchors[dimensionId]).toEqual(anchor)
  for (const mode of ['group', 'hole'] as const) {
    const { candidates, issues } = balloonCandidates(input, mode)
    expect(issues).toEqual([])
    const finishes = candidates.filter(row => row.item.dimensionId === dimensionId)
    expect(finishes).toHaveLength(1)
    expect(finishes[0]?.anchor).toEqual(anchor)
    expect(finishes[0]?.positions).toHaveLength(1)
    expect(layoutBalloons(scene, finishes, [], true)[0]?.issue).toBeNull()
  }
})

function saved(candidates: BalloonCandidate[]): BalloonPlan {
  const rows = candidates.map(({ key, number, signature }) => ({
    key, number, signature, center: null, locked: false, retired: false,
  }))
  return { jobId: drawingId, operation: '精加工', mode: 'group', revision: 1, rows }
}

it('preserves older signatures and rechecks only the changed surface requirement', () => {
  const legacy = source()
  const current = source('required')
  const oldPlan = saved(balloonCandidates(legacy, 'group').candidates)
  const added = balloonCandidates(current, 'group', oldPlan)
  expect(added.retired).toEqual([])
  expect(added.candidates.filter(row => row.change !== 'same').map(row => row.item.dimensionId)).toEqual([dimensionId])
  const prior = saved(added.candidates)
  expect(prior.rows.slice(0, oldPlan.rows.length)).toEqual(oldPlan.rows)
  const initial = added.candidates.find(row => row.item.dimensionId === dimensionId)
  expect(initial?.change).toBe('new')
  const anchor: BalloonPoint = [110, 36]
  const moved = source('required', anchor)
  expect(moved.scene.anchors[dimensionId]).toEqual(anchor)
  expect(moved.scene.texts.find(label => label.text === 'Ra 1.6')?.at).toEqual(anchor)
  expect(protectedAt(moved.scene, anchor)).toBe(true)
  expect(balloonCandidates(moved, 'group', prior).candidates.every(row => row.change === 'same')).toBe(true)
  for (const changed of [source('prohibited'), source('required', undefined, 3.2)]) {
    const result = balloonCandidates(changed, 'group', prior)
    expect(result.candidates.filter(row => row.change !== 'same')).toMatchObject([
      { key: initial?.key, number: initial?.number, change: 'recheck' },
    ])
  }
  expect(balloonCandidates(legacy, 'group', prior).retired.map(row => row.key)).toEqual([initial?.key])
})
