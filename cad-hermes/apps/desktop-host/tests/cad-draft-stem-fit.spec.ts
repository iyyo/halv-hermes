import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { drawingRoute } from '../src/cad-draft-routing.ts'
import { prepareStem, stemAnswer } from '../src/cad-draft-stem.ts'
import { checkStem, effectiveStem, type StemParent } from '../src/cad-draft-stem-input.ts'

const parent: StemParent = {
  id: randomUUID(), stem: {
    units: 'mm', datums: { design: 'left' }, segments: [
      { length: 50, diameter: 30, designation: 'h7' },
      { length: 90, diameter: 40, designation: 'k6',
        slot: { face: 'front', width: 8, totalLength: 36, depth: 4, offset: 20 } },
      { length: 40, diameter: 24 },
    ],
  },
}

it.each([
  ['第2段轴公差代号从k6改为h7', 'h7'],
  ['把中段的配合改成 js6', 'js6'],
  ['取消第二段轴公差', null],
  ['第2段去掉配合代号', null],
] as const)('对话只改指定段并保留基准和槽 %s', (text, designation) => {
  expect(drawingRoute(text)).toBe('stem-revision')
  const plan = prepareStem(text, parent)
  if (plan?.route !== 'stem-revision') throw new Error('未定位轴段')
  const stem = plan.expected
  expect(stem.segments[1]).toEqual({ ...parent.stem.segments[1], designation })
  expect(stem.parentId).toBe(parent.id)
  expect(checkStem({ stem }, text, parent, stem)).toBeUndefined()
  const result = effectiveStem(stem, parent.stem)
  expect(result.datums).toEqual(parent.stem.datums)
  expect(result.segments[1]?.designation).toBe(designation ?? undefined)
  expect(result.segments[0]).toEqual(parent.stem.segments[0])
  const altered = structuredClone(stem)
  delete altered.segments[1]?.designation
  expect(checkStem({ stem: altered }, text, parent, stem)).toBeDefined()
  expect(parent.stem.segments[1]?.designation).toBe('k6')
})

it.each(['第2段轴公差改为H7', '第二段公差从h6改成k5', '中段配合改为k6'])('核对原值和大小写后只补代号 %s', (text) => {
  const plan = prepareStem(text, parent)
  if (plan?.route !== 'stem-question') throw new Error('未要求核对')
  expect(stemAnswer(plan, 'H8')).toBe(plan)
  const revised = stemAnswer(plan, 'h8')
  if (revised?.route !== 'stem-revision') throw new Error('补参未生效')
  expect(revised.expected.segments[1]?.designation).toBe('h8')
})

it('新图和未经确认的其他轴段均不接受清除', () => {
  const blank = { ...parent.stem, segments: [{ length: 50, diameter: 30, designation: null }, ...parent.stem.segments.slice(1)] }
  expect(checkStem({ stem: blank }, '画阀杆')).toBeDefined()
  expect(checkStem({ stem: { ...blank, parentId: parent.id } }, '取消中段公差', parent)).toBeDefined()
})
