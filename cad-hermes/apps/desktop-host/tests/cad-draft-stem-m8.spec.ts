/** S02 internal thread callouts through the host's new drawing and revision parser. */
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { prepareStem, stemAnswer } from '../src/cad-draft-stem.ts'

const shaft = '画阶梯阀杆，单位mm，从左到右Ø30长50、Ø40 k6长90、Ø24长40'
const request = '右端新增 M8 孔'
const dimensions = 'M8×1.25-6H 右旋，有效深 12、底孔 Ø6.8、圆柱深 16'
const thread = {
  kind: 'internal', diameter: 8, pitch: 1.25, grade: '6H', hand: 'right',
  length: 12, drillDiameter: 6.8, drillDepth: 16,
}

function pendingHole() {
  const initial = prepareStem(shaft)
  if (initial?.route !== 'stem') throw new Error('Expected the original shaft')
  const parent = { id: randomUUID(), stem: initial.expected }
  const pending = prepareStem(request, parent)
  if (pending?.route !== 'stem-question') throw new Error('Expected the M8 clarification')
  return { parent, pending }
}

it.each([
  ['平底', 0], ['另计钻尖 1.8', 1.8], ['另计钻尖深 1.8 mm', 1.8],
] as const)('按文档补答 M8 全注法和%s，保留原注法及父版轴段', (bottom, tipDepth) => {
  const { parent, pending } = pendingHole()
  const reply = dimensions + '，' + bottom
  const plan = stemAnswer(pending, reply)
  if (plan?.route !== 'stem-revision') throw new Error('Expected an M8 revision')
  const [left, middle, right] = parent.stem.segments
  expect(plan.expected).toEqual({
    units: 'mm', parentId: parent.id,
    segments: [left, middle, { ...right, thread: { ...thread, tipDepth, original: request + '，' + reply } }],
  })
})

it('新绘时独立读取圆柱深及钻尖，保留原始标注', () => {
  const original = '右端内螺纹 ' + dimensions + '，另计钻尖 1.8'
  const plan = prepareStem(shaft + '，' + original)
  if (plan?.route !== 'stem') throw new Error('Expected an internally threaded shaft')
  expect(plan.expected.segments.at(-1)?.thread).toEqual({ ...thread, tipDepth: 1.8, original })
})

it('分次补答时保留有效深和底孔直径，仅追问尚未确认的孔底形式', () => {
  const { pending } = pendingHole()
  const next = stemAnswer(pending, dimensions)
  if (next?.route !== 'stem-question') throw new Error('Expected a drill tip question')
  expect(next.fields).toEqual(['钻尖深度或明确平底'])
  const plan = stemAnswer(next, '另计钻尖 1.8')
  if (plan?.route !== 'stem-revision') throw new Error('Expected a completed M8 revision')
  expect(plan.expected.segments.at(-1)?.thread).toMatchObject({ ...thread, tipDepth: 1.8 })
})

it.each([
  dimensions.replace('M8', 'M10') + '，平底',
  dimensions.replace('M8', 'M8.5') + '，平底',
  dimensions + '，螺距 1.5，平底',
  dimensions + '，等级 7H，平底',
  dimensions + '，底孔 Ø7，平底',
  dimensions + '，平底，另计钻尖 1.8',
  dimensions + '，另计钻尖 1.8，平底',
  dimensions + '，钻尖深 2，另计钻尖 1.8',
  dimensions + '，底孔圆柱深 18，平底',
  dimensions + '，有效深 14，平底',
  dimensions + '，左旋，平底',
  dimensions.replace('有效深 12', '有效深 16') + '，平底',
  dimensions + '，另计钻尖 24',
])('冲突或越界补答保持追问，禁止生成：%s', (reply) => {
  const { pending } = pendingHole()
  const retry = stemAnswer(pending, reply)
  if (retry?.route !== 'stem-question') throw new Error('冲突后须允许重填')
  const corrected = stemAnswer(retry, dimensions + '，平底')
  if (corrected?.route !== 'stem-revision') throw new Error('补正后应生成改版')
  expect(corrected.expected.segments.at(-1)?.thread).toMatchObject({ ...thread, tipDepth: 0 })
})

it('分次补答的钻尖越界后只重填钻尖，保留已确认的底孔和有效深度', () => {
  const { pending } = pendingHole()
  const next = stemAnswer(pending, dimensions)
  if (next?.route !== 'stem-question') throw new Error('应追问钻尖')
  const retry = stemAnswer(next, '24')
  if (retry?.route !== 'stem-question') throw new Error('应拦截越界')
  expect(retry.fields).toEqual(next.fields)
  const corrected = stemAnswer(retry, '1.8')
  if (corrected?.route !== 'stem-revision') throw new Error('应接受重填值')
  expect(corrected.expected.segments.at(-1)?.thread).toMatchObject({ ...thread, tipDepth: 1.8 })
})
