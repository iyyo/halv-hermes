/** S04 renderer revision summaries, including the S01 sample tolerance column. */
import { expect, it } from 'vitest'
import { stemRecipe, type StemRecipe } from '../src/cad-stem-model.ts'
import { stemDelta } from '../src/client/cad-stem-delta.ts'

const left = { diameter: 30, length: 50 }
const middle = { diameter: 40, length: 90, designation: 'k6' }
const right = { diameter: 24, length: 40 }
const square = { side: 14, length: 18, angleDegrees: 0 }
const slot = { width: 8, totalLength: 36, depth: 4, offset: 20, face: 'front' } as const
const thread = {
  kind: 'internal', diameter: 8, pitch: 1.25, grade: '6H', hand: 'right', length: 12,
  drillDiameter: 6.8, drillDepth: 16, tipDepth: 0,
} as const
const external = {
  kind: 'external', diameter: 24, pitch: 2, grade: '6g', hand: 'left', length: 16, rootDiameter: 21.5,
} as const

function recipe(...segments: StemRecipe['segments']) {
  return stemRecipe.parse({ units: 'mm', segments })
}

it('reports the new M8 hole with separate depth information, then compares only with its direct parent', () => {
  const head = { ...left, square }
  const guide = { ...middle, slot }
  const end = { ...right, thread }
  const original = recipe(head, guide, right)
  const tapped = recipe(head, guide, end)
  const resized = recipe(head, { ...guide, diameter: 42, length: 100 }, end)
  expect(stemDelta(original, tapped)).toEqual([
    '轴段 3 · 新增内螺纹 M8×1.25-6H 右旋',
    '轴段 3 · 有效深度 12 mm，底孔直径 Ø6.8 mm，底孔圆柱深度 16 mm，钻尖深度 0 mm（平底）',
  ])
  expect(stemDelta(tapped, resized)).toEqual([
    '轴段 2 · 段长 90 → 100 mm',
    '轴段 2 · 轴径 Ø40 → Ø42 mm',
    '轴段 2 · 极限尺寸（样例待核） 40.002～40.018 mm → 42.002～42.018 mm',
    '轴肩 2 · 距左端 140 → 150 mm',
    '总长（参考） 180 → 190 mm',
  ])
  expect(stemDelta(tapped, recipe(head, guide, end))).toEqual([])
})

it('uses the model chain at micrometre precision and omits stationary shoulders and unchanged total length', () => {
  const parent = recipe(left, middle, right)
  const current = recipe({ ...left, length: 50.001 }, { ...middle, length: 89.999 }, right)
  expect(stemDelta(parent, current)).toEqual([
    '轴段 1 · 段长 50 → 50.001 mm',
    '轴段 2 · 段长 90 → 89.999 mm',
    '轴肩 1 · 距左端 50 → 50.001 mm',
  ])
})

it('shows sample limits only on the matching side when the fit changes or the diameter leaves the column', () => {
  const sample = recipe(left, middle, right)
  const pending = recipe(left, { ...middle, designation: 'h6' }, right)
  expect(stemDelta(sample, pending)).toEqual([
    '轴段 2 · 配合 k6 → h6',
    '轴段 2 · 极限尺寸 40.002～40.018 mm（样例待核） → 待核',
  ])
  const plain = recipe(left, { diameter: 40, length: 90 }, right)
  expect(stemDelta(plain, sample)).toEqual([
    '轴段 2 · 配合 未指定 → k6',
    '轴段 2 · 极限尺寸 未指定配合 → 40.002～40.018 mm（样例待核）',
  ])
  const outside = recipe(left, { ...middle, diameter: 50.001 }, right)
  expect(stemDelta(sample, outside)).toEqual([
    '轴段 2 · 轴径 Ø40 → Ø50.001 mm',
    '轴段 2 · 极限尺寸 40.002～40.018 mm（样例待核） → 待核',
  ])
})

it('separates a thread callout change from a change to the cylinder, effective depth or drill tip', () => {
  const parent = recipe(left, middle, { ...right, thread })
  const changed = recipe(left, middle, {
    ...right, thread: { ...thread, diameter: 10, pitch: 1.5, grade: '5H', hand: 'left', drillDiameter: 8.5 },
  })
  expect(stemDelta(parent, changed)).toEqual([
    '轴段 3 · 内螺纹 M8×1.25-6H 右旋 → M10×1.5-5H 左旋',
    '轴段 3 · 内螺纹底孔直径 Ø6.8 mm → Ø8.5 mm',
  ])
  const deeper = recipe(left, middle, { ...right, thread: { ...thread, length: 14, drillDepth: 18, tipDepth: 2.125 } })
  expect(stemDelta(parent, deeper)).toEqual([
    '轴段 3 · 内螺纹有效深度 12 mm → 14 mm',
    '轴段 3 · 内螺纹底孔圆柱深度 16 mm → 18 mm',
    '轴段 3 · 内螺纹钻尖深度 0 mm（平底） → 2.125 mm',
  ])
})

it('replaces an internal thread with an external one and isolates subsequent minor diameter changes', () => {
  const tapped = recipe(left, middle, { ...right, thread })
  const turned = recipe(left, middle, { ...right, thread: external })
  expect(stemDelta(tapped, turned)).toEqual([
    '轴段 3 · 移除内螺纹 M8×1.25-6H 右旋',
    '轴段 3 · 原有效深度 12 mm，底孔直径 Ø6.8 mm，底孔圆柱深度 16 mm，钻尖深度 0 mm（平底）',
    '轴段 3 · 新增外螺纹 M24×2-6g 左旋',
    '轴段 3 · 有效长度 16 mm，小径 Ø21.5 mm',
  ])
  const revised = recipe(left, middle, { ...right, thread: { ...external, rootDiameter: 21.6, length: 18 } })
  expect(stemDelta(turned, revised)).toEqual([
    '轴段 3 · 外螺纹有效长度 16 mm → 18 mm',
    '轴段 3 · 外螺纹小径 Ø21.5 mm → Ø21.6 mm',
  ])
})

it('compares square and slot additions, individual changes and removals without repeating unchanged values', () => {
  const plain = recipe(left, middle, right)
  const machined = recipe({ ...left, square }, { ...middle, slot }, right)
  expect(stemDelta(plain, machined)).toEqual([
    '轴段 1 · 新增方头 对边 □14 mm，长度 18 mm，转角 0°',
    '轴段 2 · 新增正面轴向长圆键槽 宽 8 mm，总长 36 mm，深 4 mm，左边距 20 mm',
  ])
  const adjusted = recipe(
    { ...left, square: { ...square, side: 15, angleDegrees: 22.5 } },
    { ...middle, slot: { ...slot, totalLength: 38, offset: 21.25 } },
    right,
  )
  expect(stemDelta(machined, adjusted)).toEqual([
    '轴段 1 · 方头对边 □14 mm → □15 mm',
    '轴段 1 · 方头转角 0° → 22.5°',
    '轴段 2 · 正面轴向长圆键槽总长 36 mm → 38 mm',
    '轴段 2 · 正面轴向长圆键槽左边距 20 mm → 21.25 mm',
  ])
  expect(stemDelta(machined, plain)).toEqual([
    '轴段 1 · 移除方头 对边 □14 mm，长度 18 mm，转角 0°',
    '轴段 2 · 移除正面轴向长圆键槽 宽 8 mm，总长 36 mm，深 4 mm，左边距 20 mm',
  ])
})

it('外圆粗糙度的增删、改值、去除方式和原注法与同段键槽分别对比', () => {
  const guide = { ...middle, slot: { ...slot, original: '槽宽 8' } }
  const roughness = { parameter: 'Ra', value: 1.6, unit: 'μm', removal: 'unspecified', original: 'Ra1.60' } as const
  const plain = recipe(left, guide, right)
  const added = recipe(left, { ...guide, roughness }, right)
  const changed = recipe(left, { ...guide, slot: { ...guide.slot, width: 9 },
    roughness: { parameter: 'Rz', value: 6.123456, unit: 'μm', removal: 'required' } }, right)
  expect(stemDelta(plain, added)).toEqual([
    '轴段 2 · 新增外圆粗糙度 Ra 1.6 μm · 材料去除方式未指定',
    '轴段 2 · 新增外圆粗糙度原注法 “Ra1.60”',
  ])
  expect(stemDelta(added, changed)).toEqual([
    '轴段 2 · 正面轴向长圆键槽宽 8 mm → 9 mm',
    '轴段 2 · 外圆粗糙度 Ra 1.6 μm · 材料去除方式未指定 → Rz 6.123456 μm · 要求去除材料',
    '轴段 2 · 移除外圆粗糙度原注法 “Ra1.60”',
  ])
  expect(stemDelta(added, plain)).toEqual([
    '轴段 2 · 移除外圆粗糙度 Ra 1.6 μm · 材料去除方式未指定',
    '轴段 2 · 移除外圆粗糙度原注法 “Ra1.60”',
  ])
  const prohibited = recipe(left, { ...guide, roughness: { ...roughness, removal: 'prohibited' } }, right)
  expect(stemDelta(added, prohibited)).toEqual([
    '轴段 2 · 外圆粗糙度 Ra 1.6 μm · 材料去除方式未指定 → Ra 1.6 μm · 禁止去除材料',
  ])
})

it('preserves user notation independently of geometry, including adding or clearing it', () => {
  const base = recipe({ ...left, square }, { ...middle, slot }, { ...right, thread: { ...thread, original: 'M8' } })
  const revised = recipe(
    { ...left, square: { ...square, original: '□14 × 18' } },
    { ...middle, slot: { ...slot, original: '正面槽 8×36' } },
    { ...right, thread: { ...thread, original: 'M8 深12' } },
  )
  expect(stemDelta(base, revised)).toEqual([
    '轴段 1 · 新增原注法 “□14 × 18”',
    '轴段 2 · 新增原注法 “正面槽 8×36”',
    '轴段 3 · 原注法 “M8” → “M8 深12”',
  ])
  expect(stemDelta(revised, base)).toEqual([
    '轴段 1 · 移除原注法 “□14 × 18”',
    '轴段 2 · 移除原注法 “正面槽 8×36”',
    '轴段 3 · 原注法 “M8 深12” → “M8”',
  ])
})

it('stops before producing misleading partial rows if counts, order or explicit IDs differ', () => {
  const first = { ...left, id: 'head' }
  const second = { ...middle, id: 'guide' }
  const parent = recipe(first, second, right)
  expect(stemDelta(parent, recipe(first, right))).toEqual(['轴段数量 3 → 2，无法与父版逐段对应。'])
  expect(stemDelta(parent, recipe(second, first, right))).toEqual(['轴段 1 的编号或顺序与父版不一致，无法逐段对应。'])
  expect(stemDelta(parent, recipe({ ...first, length: 42 }, second, { ...right, id: '3' })))
    .toEqual(['轴段 3 的编号或顺序与父版不一致，无法逐段对应。'])
  expect(stemDelta(parent, recipe(first, second, { ...right, diameter: 25 }))).toEqual(['轴段 3 · 轴径 Ø24 → Ø25 mm'])
})
