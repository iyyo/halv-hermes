import { expect, it } from 'vitest'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { resolvePart } from '../../desktop/src/cad-part-version.ts'
import { drawingRoute } from '../src/cad-draft-routing.ts'
import { prepareStem, stemAnswer, stemDraftInput } from '../src/cad-draft-stem.ts'
import { checkStem } from '../src/cad-draft-stem-input.ts'

const shaft = '画阶梯阀杆，单位mm，从左到右Ø30长50、Ø40 k6长90、Ø24长40'
const sample = shaft + '，左端方头□14长18转角0°，第2段正面轴向长圆键槽宽8总长36深4距段左端20，右端内螺纹M8×1.25-6H右旋有效深12底孔Ø6.8深16平底'
const first = stemDraftInput(sample)
if (!first) throw new Error('缺少阀杆首版')
const parent = { id: randomUUID(), stem: first.stem }

it('同一图号逐版修改方头转角、槽宽和内外螺纹，保留其余轴段', async () => {
  let part = await resolvePart(first, 'session', parent.id)
  let prior = parent
  for (const [text, index, patch] of [
    ['把阀杆左端方头转角由0°改为25°，其他不变。', 0, { square: { angleDegrees: 25, side: 14, length: 18 } }],
    ['把第2段键槽宽8改为9.001 mm', 1, { slot: { width: 9.001, totalLength: 36, depth: 4, offset: 20 } }],
    ['右端内螺纹改为外螺纹M24×2-6g左旋，小径21，有效长16', 2,
      { thread: { kind: 'external', diameter: 24, grade: '6g', pitch: 2, rootDiameter: 21, hand: 'left', length: 16 } }],
  ] as const) {
    expect(drawingRoute(text)).toBe('stem-revision')
    const result = stemDraftInput(text, prior)
    if (!result) throw new Error(text)
    expect(result.stem.parentId).toBe(prior.id)
    expect(result.stem.segments[index]).toMatchObject(patch)
    const unchanged = (_: unknown, i: number) => i !== index
    expect(result.stem.segments.filter(unchanged)).toEqual(prior.stem.segments.filter(unchanged))
    expect(checkStem(first, text, prior, result.stem)).toBeTruthy()
    const id = randomUUID()
    const previous = part
    part = await resolvePart(result, 'session', id, async () => previous)
    expect(part.stem).toMatchObject({ drawingId: parent.id, parentId: prior.id, recipe: { segments: result.stem.segments } })
    prior = { id, stem: result.stem }
  }
})

it.each(['左端方头转角从10°改为25°', '左端方头转角改为25mm', '左端方头转角改为90°',
  '第2段键槽宽7改为9', '第2段键槽深改为20', '第2段键槽宽改为9.0001', '第2段键槽宽改为9mm001',
  '第2段键槽总长改为70', '左端方头对边改为25', '第2段键槽宽改为9，深改为5',
])('拒绝原值不符、单位错误、干涉或未解析的额外改动 %s', (text) => {
  expect(prepareStem(text, parent)?.route).toBe('stem-question')
})

it('更换外螺纹只补缺失的小径，不继承内螺纹底孔', () => {
  const request = prepareStem('右端内螺纹改为外螺纹M24×2-6g左旋有效长16', parent)
  if (request?.route !== 'stem-question') throw new Error('应当追问小径')
  const result = stemAnswer(request, '21')
  if (result?.route !== 'stem-revision') throw new Error('补答后应改版')
  const thread = result.expected.segments[2]?.thread
  expect(thread).toMatchObject({ kind: 'external', rootDiameter: 21 })
  expect(thread).not.toHaveProperty('drillDiameter')
})
