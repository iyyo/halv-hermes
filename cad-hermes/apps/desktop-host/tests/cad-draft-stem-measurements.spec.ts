import { expect, it } from 'vitest'
import { prepareStem, stemAnswer } from '../src/cad-draft-stem.ts'
import { drawingRoute } from '../src/cad-draft-routing.ts'

const shaft = '画阶梯阀杆，单位mm，从左到右Ø30长50、Ø40 k6长90、Ø24长40，'
const head = '左端方头□14长18'
const thread = '右端外螺纹M24×2-6g左旋有效长16'

it('中间段不能按轴端方头处理', () => {
  expect(drawingRoute(shaft + '第2段14×14长18')).toBe('complex-stem')
})

it.each(['转角 25 mm', '转角25毫米', '转角2 5°', '逆时针 2. 5°'])('首句方头角度拒绝 %s', (suffix) => {
  expect(drawingRoute(shaft + head + suffix)).toBe('stem-question')
})

it.each(['25mm', '确认 25 毫米', '2 5°', '转角 2 mm 5', '2. 5°'])('角度补答 %s 后可单独重填', (reply) => {
  const asked = prepareStem(shaft + head)
  if (asked?.route !== 'stem-question') throw new Error('缺少角度追问')
  const retry = stemAnswer(asked, reply)
  if (retry?.route !== 'stem-question') throw new Error('不应接收错误角度')
  const plan = stemAnswer(retry, '转角 25 °')
  if (plan?.route !== 'stem') throw new Error('缺少方头')
  expect(plan.expected.segments[0]?.square).toEqual({
    side: 14, length: 18, angleDegrees: 25, original: head + '，转角 25 °',
  })
})

it.each(['2 1', '2mm1', '2 毫米 1', '2 .1'])('外螺纹小径的数字被分隔 %s', (value) => {
  expect(drawingRoute(shaft + thread + '小径' + value)).toBe('stem-question')
  const asked = prepareStem(shaft + thread)
  if (asked?.route !== 'stem-question') throw new Error('缺少小径追问')
  const retry = stemAnswer(asked, '小径' + value)
  if (retry?.route !== 'stem-question') throw new Error('不应拼接小径')
  const plan = stemAnswer(retry, '小径 Ø21 mm')
  if (plan?.route !== 'stem') throw new Error('缺少外螺纹')
  expect(plan.expected.segments[2]?.thread).toMatchObject({ rootDiameter: 21, original: thread + '，小径 Ø21 mm' })
})
