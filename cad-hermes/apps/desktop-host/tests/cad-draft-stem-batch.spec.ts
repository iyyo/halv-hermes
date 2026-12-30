import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { drawingRoute } from '../src/cad-draft-routing.ts'
import { prepareStem } from '../src/cad-draft-stem.ts'
import { checkStem, type StemParent } from '../src/cad-draft-stem-input.ts'

const parent: StemParent = {
  id: randomUUID(),
  stem: { units: 'mm', datums: { design: 'left' }, segments: [
    { length: 50, diameter: 30 },
    { length: 90, diameter: 40, designation: 'k6', slot: { face: 'front', width: 8, totalLength: 36, depth: 4, offset: 20 } },
    { length: 40, diameter: 24 },
  ] },
}

function revision(text: string) {
  expect(drawingRoute(text)).toBe('stem-revision')
  const result = prepareStem(text, parent)
  if (result?.route !== 'stem-revision') throw new Error(JSON.stringify(result))
  expect(result.expected.parentId).toBe(parent.id)
  expect(checkStem({ stem: result.expected }, text, parent, result.expected)).toBeUndefined()
  return result.expected
}

it('合并改段长、配合直径和测量基准，检查原版和丢项', () => {
  const text = '把第一段段长从50改为55.001，第二段轴径改为Ø42，测量基准轴肩2'
  const stem = revision(text)
  expect(stem.segments[0]).toEqual({ length: 55.001, diameter: 30 })
  expect(stem.segments[1]).toEqual({ ...parent.stem.segments[1], diameter: 42 })
  expect(stem.datums).toEqual({ design: 'left', measurement: 'shoulder-2' })
  const partial = structuredClone(stem)
  partial.segments[0] = { length: 50, diameter: 30 }
  expect(checkStem({ stem: partial }, text, parent, stem)).toBeDefined()
  expect(parent.stem.segments[1]?.diameter).toBe(40)
})

it('交换相邻轴径只校验最终轴肩，支持不同字段修改', () => {
  const stem = revision('中段直径改成30并把首段轴径改为40，取消第二段公差')
  expect(stem.segments.map(item => item.diameter)).toEqual([40, 30, 24])
  expect(stem.segments[1]?.designation).toBeNull()
  expect(revision('第1段长55，第二段Ø42h7').segments[1]?.designation).toBe('h7')
})

it.each([
  '第一段长度从51改为55，第二段直径改为42',
  '首段长度改成55，第1段长度改成60',
  '第1段长55，第2段长10改为20',
  '第1段长55，第2段直径改为30',
  '第1段长55，第4段直径改为42',
  '第1段长55，第二段配合改为H7',
  '第1段长55，第二段直径改为42，另加5',
])('多项中有疑点先询问，不生成部分修改 %s', (text) => {
  expect(prepareStem(text, parent)?.route).toBe('stem-question')
})
