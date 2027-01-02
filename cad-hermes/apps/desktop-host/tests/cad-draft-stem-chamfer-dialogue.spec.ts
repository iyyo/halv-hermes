import { expect, it } from 'vitest'
import { conversation } from './cad-draft-conversation.fixture.ts'
import { manifest } from './cad-draft-adapter.fixture.ts'
import { requestLocalCad } from '../src/cad-local-request.ts'

it('中段改长后补答右端 C2，沿用同一父版且只交付合并改版', async () => {
  const { submit, saved } = await conversation()
  const left = { diameter: 30, length: 50 }
  const middle = { diameter: 40, length: 90, designation: 'k6' }
  const right = { diameter: 24, length: 40 }
  const original = { units: 'mm', segments: [left, middle, right] }
  const first = await submit('画阶梯阀杆，单位mm，从左到右Ø30长50、Ø40 k6长90、Ø24长40', manifest({ stem: original }))
  expect(first.errors).toEqual([undefined])
  const [parentId] = saved.keys()
  if (!parentId) throw new Error('缺少阀杆首版')

  const pending = await submit('第二段长度改为100，加倒角C2')
  expect(pending.reminder).toContain('倒角位置')
  expect(requestLocalCad).toHaveBeenCalledTimes(1)

  const tail = { ...right, chamfer: { size: 2, angleDegrees: 45, original: 'C2' } }
  const revised = { units: 'mm', segments: [left, { ...middle, length: 100 }, tail] }
  const result = await submit('右端C2',
    manifest({ stem: { ...original, parentId, segments: [left, middle, tail] } }),
    manifest({ stem: { ...revised, parentId } }))
  expect(result.errors).toEqual(['CAD_ROUTE_MISMATCH', undefined])
  expect(result.reminder).toContain('parentId=' + parentId)
  expect(requestLocalCad).toHaveBeenCalledTimes(2)
  expect(saved.size).toBe(2)
  expect(saved.get(parentId)?.stem?.recipe).toEqual(original)
  expect([...saved.values()].at(-1)?.stem).toEqual({ drawingId: parentId, parentId, recipe: revised })
})
