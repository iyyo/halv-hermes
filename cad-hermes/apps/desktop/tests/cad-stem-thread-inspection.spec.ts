import { expect, it } from 'vitest'
import { balloonCandidates } from '../src/cad-balloon-candidates.ts'
import { balloonPlan } from '../src/cad-balloon-contract.ts'
import { balloonScene } from '../src/cad-balloon-scene.ts'
import { inspectionSheet } from '../src/cad-inspection-contract.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import type { StemThread } from '../src/cad-stem-features.ts'
import { stemInspection, stemManifest, stemRecipe } from '../src/cad-stem-manifest.ts'

const drawingId = '6de31263-2a85-4d41-affc-2618259e944d'
const revisionId = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
const inner = {
  kind: 'internal', diameter: 8, pitch: 1.25, grade: '6H', hand: 'right', length: 12,
  drillDiameter: 6.8, drillDepth: 16, tipDepth: 1.8, original: 'M8×1.25-6H 右旋',
} as const
const outer = {
  kind: 'external', diameter: 24, pitch: 2, grade: '6g', hand: 'left', length: 16,
  rootDiameter: 21, original: 'M24×2-6g 左旋',
} as const

function recipeFor(left: StemThread, right: StemThread) {
  return stemRecipe.parse({ units: 'mm', segments: [
    { diameter: 30, length: 50, thread: left },
    { diameter: 40, length: 90, designation: 'k6' },
    { diameter: 24, length: 40, thread: right },
  ] })
}

it('完整注法与等级只保留在螺距项，旧清单按原图要求和等级精确复现', () => {
  const recipe = recipeFor(inner, outer)
  const drawing = stemManifest(recipe, drawingId)
  const current = stemInspection(recipe, drawingId)
  const historical = stemInspection(recipe, drawingId, undefined, true)
  const requirements = new Map(drawing.requirements.map(row => [row.id, row.statement]))
  const expected = current.characteristics.map((item) => {
    if (!item.featureId.includes('-thread-')) return item
    const internal = item.featureId.endsWith('-internal')
    const thread = internal ? inner : outer
    const title = internal ? '轴段 1 · 左端内螺纹' : '轴段 3 · 右端外螺纹'
    const size = item.name + ' ' + String(item.nominal) + ' mm'
    const full = title + ' ' + thread.original + ' · ' + size
    expect(requirements.get(item.requirementId)).toBe(full)
    const pitch = item.parameter === 'pitch'
    expect(item.designation).toBe(pitch ? thread.grade : null)
    expect(item.statement).toBe(pitch ? full : title + ' · ' + size)
    expect(item.source.original).toBe(thread.original)
    return { ...item, statement: full, designation: thread.grade }
  })
  expect(historical).toStrictEqual({ ...current, characteristics: expected })
  expect(current.characteristics.filter(row => row.designation).map(row => row.designation)).toEqual(['k6', '6H', '6g'])
})

function source(left: StemThread, right: StemThread, versionId: string) {
  const recipe = recipeFor(left, right)
  const drawing = parseLocalDrawing(JSON.stringify(stemManifest(recipe, drawingId)))
  const data = stemInspection(recipe, drawingId)
  const sheet = inspectionSheet.parse({
    ...data, part: 'stem', versionId, characteristics: data.characteristics.map(item => ({
      ...item, views: [item.viewId], toleranceSource: null, readback: null,
      positions: item.positions.map(point => ({ ...point, label: item.name })),
    })),
  })
  return { sheet, scene: balloonScene(drawing, sheet), parentId: versionId === drawingId ? null : drawingId }
}

it.each([
  ['内螺纹等级', { ...inner, grade: '5H' }, outer, '1-thread-note-1'],
  ['内螺纹旋向', { ...inner, hand: 'left' }, outer, '1-thread-note-1'],
  ['外螺纹等级', inner, { ...outer, grade: '5g' }, '3-thread-note-1'],
  ['外螺纹旋向', inner, { ...outer, hand: 'right' }, '3-thread-note-1'],
  ['有效深度', { ...inner, length: 14 }, outer, '1-thread-length-dimension'],
  ['底孔圆柱深度', { ...inner, drillDepth: 17 }, outer, '1-thread-drillDepth-dimension'],
  ['钻尖深度', { ...inner, tipDepth: 2 }, outer, '1-thread-tipDepth-dimension'],
  ['外螺纹小径', inner, { ...outer, rootDiameter: 20 }, '3-thread-rootDiameter-dimension'],
] as const)('新图只改%s，原气泡保号且仅对应项复验', (name, left, right, changed) => {
  const previous = source(inner, outer, drawingId)
  const revised = source(left === inner ? left : { ...left, original: name },
    right === outer ? right : { ...right, original: name }, revisionId)
  const { candidates } = balloonCandidates(previous, 'group')
  const plan = balloonPlan.parse({
    mode: 'group', jobId: drawingId, operation: '车削', revision: 1,
    rows: candidates.map(({ key, signature, number }) => ({ key, signature, number, center: null, locked: false, retired: false })),
  })
  const next = balloonCandidates(revised, 'group', plan)
  expect(next.issues).toEqual([])
  expect(next.retired).toEqual([])
  expect(next.candidates.map(row => [row.key, row.number])).toEqual(candidates.map(row => [row.key, row.number]))
  expect(next.candidates.filter(row => row.change !== 'same')).toMatchObject([
    { change: 'recheck', item: { dimensionId: 'stem-detail-' + changed } },
  ])
})
