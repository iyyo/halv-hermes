import { expect, it } from 'vitest'
import { stemRecipe } from '../src/cad-stem-model.ts'
import {
  editedIndices, previewSegment, previewSegments, segmentValues, type SegmentValues,
} from '../src/client/cad-stem-edit-values.ts'

const recipe = stemRecipe.parse({
  units: 'mm', datums: { design: 'left' },
  segments: [
    { length: 50, diameter: 30 },
    { id: 'guide', length: 90, diameter: 40, designation: 'k6',
      slot: { face: 'front', width: 8, totalLength: 36, depth: 4, offset: 20 },
      roughness: { parameter: 'Ra', value: 1.6, unit: 'μm', removal: 'required', original: 'Ra1.6' } },
    { length: 40, diameter: 24, thread: {
      kind: 'internal', diameter: 8, pitch: 1.25, grade: '6H', hand: 'right', length: 12,
      drillDiameter: 6.8, drillDepth: 16, tipDepth: 0, original: 'M8×1.25-6H',
    } },
  ],
})

function draft(index: number, patch: Partial<SegmentValues> = {}): SegmentValues {
  const segment = recipe.segments[index]
  if (!segment) throw new Error('缺少轴段')
  return { ...segmentValues(segment), ...patch }
}

it('相邻段互换轴径按最终整轴校验，排序后只提交改动，当前段可未修改', () => {
  const first = draft(0, { diameter: '40', length: '50.001' })
  const middle = draft(1, { diameter: '30', length: '98' })
  const edits = { 2: draft(2), 1: middle, 0: first }
  const original = structuredClone({ recipe, edits })
  expect(previewSegment(recipe, 0, first).error).toContain('相邻轴段等径')
  expect(previewSegment(recipe, 1, middle).error).toContain('相邻轴段等径')
  const result = previewSegments(recipe, 2, edits, { measurement: 'shoulder-2' })
  expect(result.error).toBeUndefined()
  expect(result.segment).toMatchObject({ start: 148.001, end: 188.001, diameter: 24 })
  expect(result.total).toBe(188.001)
  expect(result.recipe?.segments[1]).toMatchObject({ id: 'guide', designation: 'k6', diameter: 30 })
  expect(result.recipe?.datums).toEqual({ measurement: 'shoulder-2' })
  expect(result.changes).toStrictEqual({
    edits: [{ index: 0, length: 50.001, diameter: 40 }, { index: 1, length: 98, diameter: 30 }],
    datums: { measurement: 'shoulder-2' },
  })
  expect(editedIndices(recipe, edits)).toEqual([0, 1])
  expect(previewSegments(recipe, 1, edits).tolerance).toMatchObject({ state: 'review', designation: 'k6' })
  expect({ recipe, edits }).toEqual(original)
})

it('移除代号和加工特征明确传 null，改单段时保持原扁平结构', () => {
  const middle = draft(1, { choice: 'none', designation: ' ', roughnessParameter: 'none' })
  const edits = { 2: draft(2, { choice: 'none' }), 1: middle }
  const patch = { index: 1, length: 90, diameter: 40, designation: null, slot: null, roughness: null }
  const result = previewSegments(recipe, 1, edits, null)
  expect(result.changes).toStrictEqual({ edits: [patch, { index: 2, length: 40, diameter: 24, thread: null }], datums: null })
  expect(result.tolerance).toBeNull()
  expect(result.recipe?.datums).toBeUndefined()
  expect(result.recipe?.segments[2]?.thread).toBeUndefined()
  expect(previewSegment(recipe, 1, middle, null).changes).toStrictEqual({ ...patch, datums: null })
})

it('还原数值、等价圆心距与无关输入不计入改动，仅改基准保留当前段', () => {
  const slot = { width: '8', centerDistance: '28', depth: '4.00', offset: '20' }
  const edits = {
    0: undefined,
    1: draft(1, { inputs: { slot, square: { side: '' } }, designation: ' k6 ', roughnessValue: '1.600' }),
    2: draft(2, { length: '40.000' }),
  }
  expect(editedIndices(recipe, edits)).toEqual([])
  const result = previewSegments(recipe, 1, edits, { design: 'left' })
  expect(result.changes).toBeUndefined()
  expect(result.tolerance).toMatchObject({ lower: 40002, upper: 40018 })
  expect(previewSegments(recipe, 2, edits, null).changes).toStrictEqual({
    edits: [{ index: 2, length: 40, diameter: 24 }], datums: null,
  })
  expect(previewSegments(recipe, 0, {}, { assembly: 'right' }).changes).toStrictEqual({
    edits: [{ index: 0, length: 50, diameter: 30 }], datums: { assembly: 'right' },
  })
})

it('跨段更新保留螺纹原注，重新计算当前段公差并独立提交加工补丁', () => {
  const last = draft(2)
  const inputs = { internal: { ...last.inputs.internal, length: '14' } }
  const edits = { 2: { ...last, inputs }, 1: draft(1, { diameter: '42' }), 0: draft(0, { designation: ' h7 ' }) }
  const result = previewSegments(recipe, 1, edits)
  expect(result.changes).toStrictEqual({ edits: [
    { index: 0, length: 50, diameter: 30, designation: 'h7' },
    { index: 1, length: 90, diameter: 42 },
    { index: 2, length: 40, diameter: 24, thread: { ...recipe.segments[2]?.thread, length: 14 } },
  ] })
  expect(result.tolerance).toMatchObject({ lower: 42002, upper: 42018 })
  expect(result.recipe?.datums).toEqual(recipe.datums)
})

it.each([
  [0, { diameter: '40' }, '相邻轴段等径'],
  [0, { length: '1000000' }, '总长'],
  [1, { length: '' }, '正数'],
  [1, { length: '56' }, '槽左边距'],
  [1, { designation: 'H7' }, '轴公差代号'],
  [1, { inputs: { slot: { width: '8', centerDistance: '' } } }, '圆心距'],
  [1, { roughnessValue: '' }, '粗糙度'],
  [2, { diameter: '8' }, '内螺纹公称直径'],
  [2, { length: '40.0001' }, '整微米'],
] as const)('无效草稿定位原段 %i，问题为 %o，禁止部分提交', (index, fields, message) => {
  const edits = { 0: draft(0), 1: draft(1), 2: draft(2), [index]: draft(index, fields) }
  expect(editedIndices(recipe, edits)).toEqual([index])
  const result = previewSegments(recipe, (index + 1) % 3, edits)
  expect(result.errorIndex).toBe(index)
  expect(result.error).toContain('轴段 ' + String(index + 1) + '：')
  expect(result.error).toContain(message)
  expect(result.error?.match(/轴段 \d+：/gu)).toHaveLength(1)
  expect(result.changes).toBeUndefined()
})

it('未完成段优先提示，补齐后恢复所有段改动，越界草稿拒绝提交', () => {
  const edits = { 2: draft(2, { length: '45' }), 0: draft(0, { choice: 'square' }) }
  expect(editedIndices(recipe, edits)).toEqual([0, 2])
  expect(previewSegments(recipe, 2, edits)).toEqual({ errorIndex: 0, error: '轴段 1：请填写方头对边。' })
  edits[0].inputs.square = { side: '14', length: '18', angleDegrees: '0' }
  expect(previewSegments(recipe, 2, edits).changes?.edits.map(item => item.index)).toEqual([0, 2])
  expect(previewSegments(recipe, 2, { ...edits, 3: draft(0) }).errorIndex).toBe(3)
})
