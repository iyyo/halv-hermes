import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { flangeEndView } from '../src/cad-draft-flange.ts'
import { installDrawingRoute } from '../src/cad-draft-routing.ts'
import { sectionQuestion } from '../src/cad-draft-section-question.ts'
import { flangeSection, sectionAnswer, sectionRecipe } from '../src/cad-draft-section.ts'

const body = '法兰端视图，单位 mm，外径 200，内孔 100，'
const layout = '4×Ø18 均布，PCD Ø150'
const orientation = '首孔在正 X 方向，逆时针编号'
const expected = {
  units: 'mm', outerDiameter: 200, boreDiameter: 100, holeCount: 4, holeDiameter: 18,
  pitchDiameter: 150, startAngleDegrees: 0, direction: 'counterclockwise',
}

function pending(request: ReturnType<typeof flangeSection>) {
  if (request?.route !== 'flange-section') throw new Error('未进入法兰追问')
  expect(sectionRecipe(request)).toBeUndefined()
  return request
}

it.each([layout, '4xφ18通孔均布，pcd=150mm', 'PCD：⌀150，4-∅18 均布', '4个Ø18通孔均布在Ø150分度圆上',
  '4×Ø18 均布于分度圆直径 150', '孔数4，孔径18，均布，PCD150'])('识别同一端视孔组 %s', (pattern) => {
  expect(flangeEndView(body + pattern + '，' + orientation)).toEqual(expected)
})

it('全剖保留已知孔径和数量，分次补分度圆、角度、编号和厚度', () => {
  const initial = pending(flangeSection(body.replace('端视图', '端视图和A-A全剖') + '4×Ø18 均布'))
  const question = sectionQuestion(initial).question
  expect(question).toContain('分度圆')
  expect(question).not.toMatch(/孔数|通孔直径|外径|内孔/u)
  const next = pending(sectionAnswer(initial, 'PCD Ø150，首孔 -22.5°'))
  expect(sectionQuestion(next).question).not.toMatch(/首孔|分度圆/u)
  const done = sectionAnswer(next, '顺时针，厚度 20')
  if (done?.route !== 'flange-section') throw new Error('丢失全剖')
  expect(sectionRecipe(done)).toEqual({ ...expected, startAngleDegrees: -22.5, direction: 'clockwise', thickness: 20 })
})

it('仅有孔组短注时仍追问分度圆与均布', () => {
  const initial = pending(flangeSection('法兰，外径200，内孔100，4×Ø18'))
  const question = sectionQuestion(initial).question
  expect(question).toContain('分度圆')
  expect(question).toContain('均布')
  expect(question).not.toMatch(/孔数|通孔直径/u)
})

it('孔数、孔径缺项逐项追问，不把 PCD 当作孔径', () => {
  const initial = pending(flangeSection(body + 'PCD Ø150，均布，' + orientation))
  expect(sectionQuestion(initial).question).toContain('孔数')
  expect(sectionQuestion(initial).question).not.toContain('分度圆')
  const count = pending(sectionAnswer(initial, '孔数 4'))
  expect(sectionQuestion(count).question).toContain('通孔直径')
  expect(sectionQuestion(count).question).not.toContain('孔数')
  expect(sectionAnswer(count, '孔径 Ø18')).toEqual({ route: 'flange-draft', flange: expected })
})

it.each(['PCD160', '孔数8', '孔径20', '首孔90°', '顺时针'])('重复或矛盾的 %s 不得直接生成', (extra) => {
  const text = body + layout + '，' + orientation + '，' + extra
  expect(flangeEndView(text)).toBeUndefined()
  expect(sectionQuestion(pending(flangeSection(text))).question).toMatch(/重复|矛盾/u)
})

it('已知 PCD 时矛盾补参不覆盖原值，仍可继续补齐', () => {
  const initial = pending(flangeSection(body + layout))
  expect(sectionAnswer(initial, 'PCD 180，首孔 0°')).toBeUndefined()
  expect(sectionAnswer(initial, '首孔 +X，逆时针')).toEqual({ route: 'flange-draft', flange: expected })
})

it('均布和单位均需明确，补齐后保留首孔负角度', () => {
  const initial = pending(flangeSection('法兰端视图，外径200，内孔100，4×Ø18，PCD150，首孔-30°逆时针'))
  const question = sectionQuestion(initial).question
  expect(question).toContain('单位')
  expect(question).toContain('均布')
  expect(question).not.toMatch(/首孔|编号|孔数|通孔直径|分度圆/u)
  expect(sectionAnswer(initial, '单位毫米，均布')).toEqual({
    route: 'flange-draft', flange: { ...expected, startAngleDegrees: -30 },
  })
})

it('孔数×孔径与锥形沉孔大径×全角分别读取', () => {
  const original = '正面锥形沉孔Ø26×90°'
  const plan = flangeSection(body + layout + '，' + orientation + '，厚度20，' + original)
  if (plan?.route !== 'flange-section') throw new Error('未识别锥形沉孔')
  expect(sectionRecipe(plan)).toEqual({ ...expected, thickness: 20,
    countersink: { original, diameter: 26, angleDegrees: 90, face: 'front' } })
})

it.each(['4×18均布', '4×Ø18盲孔均布', '4×Ø18不均布', '4×Ø18均布，倒角2×45°'])('不将 %s 简化为均布通孔', (pattern) => {
  expect(flangeEndView(body + pattern + '，PCD150，' + orientation)).toBeUndefined()
})

function chat() {
  const ctx = new Context()
  ctx.provide('tools', { get: () => ({}) } as never)
  installDrawingRoute(ctx)
  const agent = { ctx: { tools: { restrict: vi.fn(() => vi.fn()) } } }
  function send(text: string, turn: number) {
    const message = { source: { kind: 'user' }, content: [{ type: 'text', text }] }
    ctx.emit('agent/inbox/claimed', { agent, message, turn } as never)
  }
  const draw = (flange: object) => ctx.waterfall('tools/pre-execute', {
    agent, token: Symbol(), name: 'halv_cad_draft', arguments: { kind: 'manifest', input: JSON.stringify({ flange }) },
  } as never, async () => ({ kind: 'allow' as const }))
  return { send, draw }
}

it('保留空格分开的内孔、孔数和 PCD，路由拒绝模型替换尺寸', async () => {
  const { send, draw } = chat()
  send('画法兰 单位 mm 外径 200 内孔 100 4×Ø18 均布 PCD Ø150 首孔0° 逆时针', 1)
  expect(await draw({ ...expected, pitchDiameter: 18 })).toMatchObject({ kind: 'deny' })
  expect(await draw(expected)).toEqual({ kind: 'allow' })
})

it('单组法兰未给单位和方向时禁止猜测，补答后只放行原孔组', async () => {
  const { send, draw } = chat()
  send('画法兰，外径200，内孔100，4×Ø18 均布，PCD Ø150', 1)
  expect(await draw(expected)).toMatchObject({ kind: 'deny', info: { code: 'CAD_FLANGE_END_REQUIRED' } })
  send('PCD 180', 2)
  expect(await draw({ ...expected, pitchDiameter: 180 })).toMatchObject({ kind: 'deny' })
  send('单位 mm 首孔在正 X 方向 逆时针编号', 3)
  expect(await draw({ ...expected, holeCount: 8 })).toMatchObject({ kind: 'deny' })
  expect(await draw(expected)).toEqual({ kind: 'allow' })
})
