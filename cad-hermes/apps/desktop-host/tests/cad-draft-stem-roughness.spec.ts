/** B104/S03 外圆粗糙度从对话到宿主参数边界的回归用例。 */
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { resolvePart } from '../../desktop/src/cad-part-version.ts'
import { drawingInstructions, drawingViolation } from '../src/cad-draft-parameters.ts'
import { drawingRoute } from '../src/cad-draft-routing.ts'
import { prepareStem, stemAnswer, stemDraftInput } from '../src/cad-draft-stem.ts'
import { stemInput, type Stem, type StemParent } from '../src/cad-draft-stem-input.ts'

const shaft = '画阶梯阀杆，单位mm，从左到右Ø30长50，Ø40k6长90，Ø24长40'
const slot = '第2段正面轴向长圆键槽宽8总长36深4距段左端20'
const finish = '第2段外圆粗糙度Ra1.6μm'
const spec = { parameter: 'Ra', value: 1.6, unit: 'μm', removal: 'unspecified', original: finish }

function ready(text: string, parent?: StemParent) {
  const plan = prepareStem(text, parent)
  if (!plan || !('expected' in plan)) throw new Error('缺少确认参数：' + text)
  expect(drawingRoute(text)).toBe(plan.route)
  expect(stemDraftInput(text, parent)).toEqual({ stem: plan.expected })
  return plan
}

function withFinish(stem: Stem, roughness: unknown) {
  const segments = stem.segments.map((item, i) => i === 1 ? { ...item, roughness } : item)
  return { stem: { ...stem, segments } }
}

function args(input: object) {
  return { kind: 'manifest', input: JSON.stringify(input) }
}

it('按验收原句保留 k6 和原注法，拦截漏项、伪造和移除', async () => {
  const plan = ready(shaft + '，' + finish)
  expect(plan.route).toBe('stem')
  expect(plan.expected.segments[1]).toEqual({ length: 90, diameter: 40, designation: 'k6', roughness: spec })
  const payload = { stem: plan.expected }
  expect(drawingInstructions(plan)).toContain(JSON.stringify(payload))
  expect(drawingViolation(plan, args(payload))).toBeUndefined()
  for (const changed of [undefined, null, { ...spec, value: 3.2 }, { ...spec, unit: 'mm' }, { ...spec, original: '改写' }]) {
    expect(drawingViolation(plan, args(withFinish(plan.expected, changed)))).toBeDefined()
  }
  const part = await resolvePart(payload, 'session', randomUUID())
  expect(part.stem?.recipe).toEqual(plan.expected)
})

it.each([slot + '，' + finish, finish + '，' + slot, slot + '，外圆粗糙度Ra1.6μm', finish + '并正面轴向长圆键槽宽8总长36深4距段左端20'])(
  '同段保留独立的外圆和键槽要求 %s', (extra) => {
    const segment = ready(shaft + '，' + extra).expected.segments[1]
    expect(segment?.slot).toMatchObject({ width: 8, totalLength: 36, depth: 4, offset: 20 })
    expect(segment?.roughness).toMatchObject({ parameter: 'Ra', value: 1.6, unit: 'μm' })
  })

it.each([
  '外圆粗糙度Ra1.6μm', '第2段粗糙度Ra1.6μm', '第2段外圆粗糙度Ra1.6', '第2段外圆粗糙度1.6μm',
  '第2段外圆Raμm', '第2段外圆粗糙度Ra1.6mm', '第2段外圆粗糙度Ra1.6µm', '第2段外圆Ra1，6μm',
  '第2段外圆Ra0.0000001μm', '第2段外圆Ra0μm', '第2段外圆Rz1000001μm', '第2段外圆Ra1.6μm，允许去除材料',
  '第2段端面粗糙度Ra1.6μm', '第2段键槽底面粗糙度Rz6.3μm', finish + '，第2段外圆粗糙度Ra3.2μm',
])('追问未确认或有冲突的要求 %s', (extra) => {
  const text = shaft + '，' + extra
  expect(drawingRoute(text)).toBe('stem-question')
  expect(stemDraftInput(text)).toBeUndefined()
})

it.each([
  ['外圆粗糙度Ra1.6μm', '第2段'], ['第2段粗糙度Ra1.6μm', '外圆'], ['第2段外圆粗糙度Ra1.6', 'μm'],
  ['第2段外圆粗糙度1.6μm', 'Ra'], ['第2段外圆Raμm', '1.6'], ['第2段外圆粗糙度Ra1.6mm', finish],
])('补答 %s 缺项时沿用已确认参数', (extra, reply) => {
  const pending = prepareStem(shaft + '，' + extra)
  if (pending?.route !== 'stem-question') throw new Error('缺少追问')
  const plan = stemAnswer(pending, reply)
  if (plan?.route !== 'stem') throw new Error('缺少补答后的参数')
  expect(plan.expected.segments[1]?.roughness).toEqual({ ...spec, original: extra + '，' + reply })
})

it('明确禁止去除材料时，补答单位保留去除要求，其他表面须重新确认', () => {
  const pending = prepareStem(shaft + '，第2段外圆Rz6.3，禁止去除材料')
  if (pending?.route !== 'stem-question') throw new Error('缺少单位追问')
  const plan = stemAnswer(pending, 'μm')
  if (plan?.route !== 'stem') throw new Error('缺少单位补答')
  expect(plan.expected.segments[1]?.roughness).toMatchObject({ parameter: 'Rz', value: 6.3, removal: 'prohibited' })
  const other = prepareStem(shaft + '，第2段端面Ra1.6μm')
  if (other?.route !== 'stem-question') throw new Error('缺少表面追问')
  expect(stemAnswer(other, 'Ra1.6μm')?.route).not.toBe('stem')
})

it('校验 μm、数值精度、原注法长度和缺省去除方式', () => {
  const stem = ready(shaft).expected
  for (const value of [0.000001, 1000000]) {
    const data = stemInput.parse(withFinish(stem, { parameter: 'Rz', value, unit: 'μm', original: '字'.repeat(500) }))
    expect(data.stem.segments[1]?.roughness?.removal).toBe('unspecified')
  }
  for (const invalid of [{ unit: 'µm' }, { parameter: 'Rq' }, { value: 0 }, { value: 0.0000001 }, { value: 1000001 },
    { removal: 'optional' }, { original: ' ' }, { original: '字'.repeat(501) }, { surface: 'slot' }]) {
    expect(stemInput.safeParse(withFinish(stem, { ...spec, ...invalid })).success).toBe(false)
  }
  expect(stemInput.safeParse(withFinish(stem, null)).success).toBe(false)
})

it('有键槽的旧版可加标、改值，改长度时继承，明确取消时单独删除', async () => {
  const id = randomUUID()
  const old = ready(shaft + '，' + slot).expected
  const added = ready('第2段新增外圆粗糙度Ra1.6μm', { id, stem: old })
  const first = await resolvePart({ stem: old }, 'session', id)
  const parentId = randomUUID()
  const version = await resolvePart({ stem: added.expected }, 'session', parentId, async () => first)
  if (!version.stem) throw new Error('缺少父版')
  const parent = { id: parentId, stem: version.stem.recipe }
  const changed = ready('把阀杆第2段外圆粗糙度改为Rz6.3μm，要求去除材料', parent)
  expect(changed.expected.segments[1]?.roughness).toMatchObject({ parameter: 'Rz', value: 6.3, removal: 'required' })
  const length = ready('把第2段长度改为96', parent)
  const omitted = withFinish(length.expected, undefined)
  expect(drawingViolation(length, args(omitted))).toBeUndefined()
  expect(drawingViolation(length, args(withFinish(length.expected, null)))).toBeDefined()
  const inherited = await resolvePart(omitted, 'session', randomUUID(), async () => version)
  expect(inherited.stem?.recipe.segments[1]?.roughness).toEqual(parent.stem.segments[1]?.roughness)
  const removed = ready('去掉第2段外圆粗糙度', parent)
  expect(removed.expected.segments[1]?.roughness).toBeNull()
  const next = await resolvePart({ stem: removed.expected }, 'session', randomUUID(), async () => version)
  expect(next.stem?.recipe.segments[1]).toEqual(old.segments[1])
})
