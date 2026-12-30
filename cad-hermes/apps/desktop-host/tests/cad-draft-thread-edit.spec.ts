import { expect, it } from 'vitest'
import type { Segment } from '../src/cad-draft-stem-input.ts'
import { reviseThread } from '../src/cad-draft-thread-edit.ts'

const base = { id: 'end', length: 40, diameter: 24, designation: 'h6' }
const internal = {
  ...base, thread: {
    kind: 'internal', diameter: 8, pitch: 1.25, hand: 'right', grade: '6H',
    length: 12, drillDiameter: 6.8, drillDepth: 16, tipDepth: 2, original: '内螺纹原注',
  },
} as const
const flat = { ...internal, thread: { ...internal.thread, tipDepth: 0 } }
const external = {
  ...base, thread: {
    kind: 'external', diameter: 24, pitch: 2, hand: 'left', grade: '6g',
    length: 16, rootDiameter: 21, original: '外螺纹原注',
  },
} as const

function verify(item: Segment, text: string, patch: object) {
  const parent = structuredClone(item)
  const original = '右端' + text
  const result = reviseThread(item, text, original)
  expect(result).toEqual({ kind: 'ready', item: { ...parent, thread: { ...parent.thread, ...patch, original } } })
  expect(item).toEqual(parent)
}

it.each([
  ['内螺纹有效深从12改为14', { length: 14 }],
  ['螺纹的有效深度由12毫米改成14.001mm', { length: 14.001 }],
  ['内螺纹底孔直径从Ø6.8改为Φ6.9', { drillDiameter: 6.9 }],
  ['内螺纹底孔圆柱深改到18', { drillDepth: 18 }],
  ['内螺纹底孔圆柱段深度16→37.999', { drillDepth: 37.999 }],
  ['内螺纹钻尖深2调整为1.5', { tipDepth: 1.5 }],
  ['内螺纹钻尖深度改为0', { tipDepth: 0 }],
  ['内螺纹钻尖深从2mm改为平底', { tipDepth: 0 }],
  ['内螺纹底孔改为平底', { tipDepth: 0 }],
  ['内螺纹改为平底', { tipDepth: 0 }],
  ['螺纹螺距从1.25改至1.5mm', { pitch: 1.5 }],
  ['内螺纹精度等级改为5H6H', { grade: '5H6H' }],
  ['螺纹等级由6H换成7H', { grade: '7H' }],
  ['内螺纹旋向从右旋改为左旋', { hand: 'left' }],
] as const)('只更新内螺纹对应字段和原注：%s', (text, patch) => { verify(internal, text, patch) })

it.each(['内螺纹平底改为钻尖深2', '螺纹底孔从平底改成钻尖深度2mm', '内螺纹钻尖深0改为2'])(
  '平底明确补钻尖深度：%s', (text) => { verify(flat, text, { tipDepth: 2 }) })

it.each([
  ['外螺纹小径Ø21改为Ø22', { rootDiameter: 22 }],
  ['螺纹根径从21 mm改为21.001 mm', { rootDiameter: 21.001 }],
  ['外螺纹牙底径改为Φ20', { rootDiameter: 20 }],
  ['螺纹有效长改成17', { length: 17 }],
  ['外螺纹有效长度16改至39.999', { length: 39.999 }],
  ['外螺纹螺距改为1.75', { pitch: 1.75 }],
  ['外螺纹公差带6g换为6g6g', { grade: '6g6g' }],
  ['螺纹旋向由LH改为RH', { hand: 'right' }],
] as const)('只更新外螺纹对应字段和原注：%s', (text, patch) => { verify(external, text, patch) })

it.each([
  '外螺纹螺距改为1', '内螺纹有效深13改为14', '内螺纹有效深改为12', '内螺纹有效深改为16',
  '内螺纹底孔圆柱深改为12', '螺纹底孔圆柱深改为38', '内螺纹底孔直径改为Ø8',
  '内螺纹钻尖深改为24', '内螺纹钻尖深从3改为平底', '内螺纹平底改为钻尖深3',
  '内螺纹螺距改为8', '内螺纹螺距改为0', '内螺纹小径改为7', '内螺纹有效深改为Ø14',
  '内螺纹有效深改为14°', '内螺纹有效深从12度改为14', '内螺纹有效深改为14cm',
  '内螺纹有效深从12.0000000000000001改为14', '内螺纹有效深改为14.0000000000000001',
  '内螺纹有效深改为14.0001', '内螺纹有效深改为1 4', '内螺纹有效深改为',
  '内螺纹等级改为6g', '内螺纹等级从5H改为7H', '螺纹精度等级改为6H', '螺纹等级从改为7H',
  '内螺纹旋向左旋改为RH', '内螺纹旋向改为RH', '螺纹旋向改为顺时针', '内螺纹旋向改为左旋右旋',
  '内螺纹有效深改为14，钻尖深改为1', '内螺纹螺距改为1.5等级6H', '内螺纹公称直径改为10',
])('拒绝冲突、越界或多字段：%s', (text) => {
  expect(reviseThread(internal, text, text)?.kind).toBe('invalid')
})

it.each([
  '内螺纹有效深改为14', '外螺纹有效深改为17', '螺纹有效长改为40', '螺纹底孔直径改为8',
  '外螺纹钻尖深改为1', '螺纹改为平底', '外螺纹小径改为24', '外螺纹小径Ø20改为Ø22',
  '外螺纹小径从Ø21改为ØØ22', '外螺纹小径改为21.000', '外螺纹小径改为-1',
  '外螺纹等级改为6H', '外螺纹等级改为6g6H', '外螺纹等级改为6g6g6g', '螺纹旋向改为LH',
])('外螺纹拒绝错类型和非法参数：%s', (text) => {
  expect(reviseThread(external, text, text)?.kind).toBe('invalid')
})

it('平底必须给出正钻尖深，不能无变化或假定原有钻尖', () => {
  for (const text of ['内螺纹平底改为钻尖', '内螺纹平底改为钻尖深0', '螺纹改为平底', '螺纹钻尖深2改为3']) {
    expect(reviseThread(flat, text, text)?.kind).toBe('invalid')
  }
})

it('拒绝缺失原特征、空原注和原文中被压缩的数字，其他特征交回外层', () => {
  const text = '螺纹有效长改成17'
  expect(reviseThread(base, text, text)?.kind).toBe('invalid')
  expect(reviseThread(external, text, '  ')?.kind).toBe('invalid')
  expect(reviseThread(external, text, '右端螺纹有效长改成1 7')?.kind).toBe('invalid')
  expect(reviseThread(external, '方头转角改为25°', '右端方头转角改为25°')).toBeUndefined()
})
