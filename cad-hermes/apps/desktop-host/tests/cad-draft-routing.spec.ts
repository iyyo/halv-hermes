import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { drawingRoute, installDrawingRoute } from '../src/cad-draft-routing.ts'
import { ballValveSchematic } from '../src/cad-ball-valve.ts'
import { parseLocalDrawing } from '../../desktop/src/cad-local-drawing.ts'

const fullSection = '绘制法兰端视图和全剖视图，外径 245.5、内径 120，单位毫米，6 个 Ø12 通孔均布在 Ø180 分度圆上，首孔位于负 Y 轴，顺时针编号。'
const endView = {
  units: 'mm', outerDiameter: 245.5, boreDiameter: 120, holeCount: 6, holeDiameter: 12,
  pitchDiameter: 180, startAngleDegrees: 270, direction: 'clockwise',
}

function sectionRoute() {
  const ctx = new Context()
  ctx.provide('tools', { get: () => ({}) } as never)
  installDrawingRoute(ctx)
  function conversation() {
    const restrict = vi.fn(() => vi.fn())
    const agent = { ctx: { tools: { restrict } } }
    let turn = 1
    function claim(text: string, source: object = { kind: 'user' }, extra: object[] = []) {
      const content = [{ type: 'text', text }, ...extra]
      ctx.emit('agent/inbox/claimed', { agent, turn, message: { source, content } } as never)
    }
    function idle() {
      ctx.emit('agent/status', { agent, status: 'idle' } as never)
      turn++
    }
    function submit(exec: object) {
      return ctx.waterfall('tools/pre-execute', { agent, ...exec } as never, async () => ({ kind: 'allow' as const }))
    }
    function draw(flange = endView) {
      return submit({ name: 'halv_cad_draft', arguments: { kind: 'manifest', input: JSON.stringify({ flange }) }, token: Symbol() })
    }
    function result(exec: object, value: object) {
      ctx.emit('tools/result', { agent, ...exec } as never, { isError: false, value } as never)
    }
    return { claim, idle, submit, draw, result, restrict }
  }
  return { chat: conversation(), conversation }
}

it.each(['端视图和全剖视图', '端视及剖视图', '端视图+全剖', '端视图/剖视图', '端视图，并要求剖视图'])(
  'keeps the full clockwise recipe after a draft choice for %s', async (views) => {
    const { chat } = sectionRoute()
    chat.claim(fullSection.replace('端视图和全剖视图', views))
    expect(chat.restrict).toHaveBeenCalledWith({ allow: ['ask_user_question'] })
    expect(await chat.draw()).toMatchObject({ kind: 'deny', info: { code: 'CAD_FLANGE_THICKNESS_REQUIRED' } })
    chat.idle()
    chat.claim('只要端视图，不需要剖视图。')
    expect(await chat.draw({ ...endView, startAngleDegrees: 0 })).toMatchObject({ kind: 'deny' })
    expect(await chat.draw()).toEqual({ kind: 'allow' })
  })

it('binds a draft choice to one conversation and clears the previous request on uploads or new parts', async () => {
  const { chat: a, conversation } = sectionRoute()
  const b = conversation()
  a.claim(fullSection)
  a.idle()
  b.claim('只出端视草稿')
  expect(await b.draw()).toMatchObject({ kind: 'deny' })
  b.claim(fullSection.replace('245.5', '255'))
  b.idle()
  a.claim('仅出端视草稿')
  expect(await a.draw()).toEqual({ kind: 'allow' })
  b.claim('先画端视图')
  expect(await b.draw()).toMatchObject({ kind: 'deny' })
  expect(await b.draw({ ...endView, outerDiameter: 255 })).toEqual({ kind: 'allow' })
  for (const type of ['file', 'image']) {
    a.claim(fullSection)
    a.idle()
    a.claim('识读附件', { kind: 'user' }, [{ type }])
    a.idle()
    a.claim('只出端视草稿')
    expect(await a.draw()).toMatchObject({ kind: 'deny' })
  }
  b.claim(fullSection)
  b.claim('画一个球阀')
  b.idle()
  b.claim('只要端视')
  expect(await b.draw()).toMatchObject({ kind: 'deny' })
})

it.each([true, false])('waits for shaft and center-hole dimensions, separate replies: %s', async (separate) => {
  const { chat } = sectionRoute()
  const original = '2×B2.5/8 中心孔，工作锥大径6.3，端面至圆柱末端深7，钻尖深0.75'
  const centerHole = { form: 'B', diameter: 2.5, outerDiameter: 8, seatDiameter: 6.3, depth: 7, tipDepth: 0.75, original }
  const stem = { units: 'mm', segments: [
    { diameter: 30, length: 50, centerHole }, { diameter: 40, length: 90 }, { diameter: 24, length: 40, centerHole },
  ] }
  const draw = () => chat.submit({ name: 'halv_cad_draft', token: Symbol(),
    arguments: { kind: 'manifest', input: JSON.stringify({ stem }) } })
  chat.claim('画带中心孔的阶梯阀杆')
  expect(await draw()).toMatchObject({ kind: 'deny' })
  chat.idle()
  const sizes = '单位mm，从左到右Ø30长50、Ø40长90、Ø24长40'
  if (separate) {
    chat.claim(sizes)
    expect(await draw()).toMatchObject({ kind: 'deny' })
    chat.idle()
  }
  chat.claim(separate ? original : sizes + '，' + original)
  expect(await draw()).toEqual({ kind: 'allow' })
})

it('accepts only a single thickness question and a reply tied to its own call', async () => {
  const { chat } = sectionRoute()
  chat.claim(fullSection)
  const id = 'thickness_1'
  const item = { id, question: '法兰厚度是多少 mm？', options: [{ label: '只出端视草稿' }] }
  const ask = { name: 'ask_user_question', callId: 'ask1', token: Symbol(), arguments: { questions: [item] } }
  for (const questions of [[item, item], [{ ...item, question: '厚度 22 mm 可以吗？' }], [{ ...item, question: '厚度和外径？' }]]) {
    expect(await chat.submit({ ...ask, arguments: { questions } })).toMatchObject({ kind: 'deny' })
  }
  expect(await chat.submit(ask)).toEqual({ kind: 'allow' })
  const sibling = { ...ask, token: Symbol() }
  expect(await chat.submit(sibling)).toMatchObject({ kind: 'deny' })
  const answer = { answers: [{ id, selected: ['只出端视草稿'] }] }
  chat.result(sibling, answer)
  expect(await chat.draw()).toMatchObject({ kind: 'deny' })
  chat.result(ask, { pending: true, callId: ask.callId })
  chat.idle()
  const source = { kind: 'user-question-reply', outcome: 'answered', callId: ask.callId }
  chat.claim(JSON.stringify(answer), { ...source, callId: 'different' })
  expect(chat.restrict).toHaveBeenCalledTimes(1)
  chat.claim(JSON.stringify(answer), source)
  expect(await chat.draw()).toEqual({ kind: 'allow' })
})

it('recovers a fully specified recess only from the matching late thickness answer', async () => {
  const { chat } = sectionRoute()
  chat.claim(fullSection + '正面圆柱沉孔Ø20深5。')
  const id = 'flange_thickness'
  const item = { id, question: '法兰厚度是多少 mm？', options: [{ label: '只出端视草稿' }] }
  const ask = { name: 'ask_user_question', callId: 'thickness', token: Symbol(), arguments: { questions: [item] } }
  expect(await chat.submit(ask)).toEqual({ kind: 'allow' })
  chat.result(ask, { pending: true, callId: ask.callId })
  chat.idle()
  const source = { kind: 'user-question-reply', outcome: 'answered', callId: ask.callId }
  const answer = JSON.stringify({ answers: [{ id, selected: [], custom: '厚度22' }] })
  const confirmed = { ...endView, thickness: 22, counterbore: { diameter: 20, depth: 5, face: 'front' } }
  chat.claim(answer, { ...source, callId: 'other' })
  expect(await chat.draw(confirmed)).toMatchObject({ kind: 'deny' })
  chat.claim(answer, source)
  expect(await chat.draw()).toMatchObject({ kind: 'deny' })
  expect(await chat.draw(confirmed)).toEqual({ kind: 'allow' })
})

it('retains countersink spacing through a face reply and rejects a guessed depth', async () => {
  const { chat } = sectionRoute()
  const original = '⌵ Ø12.8 × 90°'
  chat.claim(fullSection + '厚度22，' + original + '。')
  expect(chat.restrict).toHaveBeenLastCalledWith({ allow: ['ask_user_question'] })
  expect(await chat.draw()).toMatchObject({ kind: 'deny', info: { code: 'CAD_FLANGE_COUNTERSINK_REQUIRED' } })
  chat.idle()
  chat.claim('深度 5 mm')
  expect(await chat.draw()).toMatchObject({ kind: 'deny' })
  chat.idle()
  chat.claim('背面')
  const countersink = { face: 'back', diameter: 12.8, angleDegrees: 90, original }
  const confirmed = { ...endView, thickness: 22, countersink }
  const wrong = { ...confirmed, countersink: { ...countersink, original: '⌵Ø12.8×90°' } }
  expect(await chat.draw(wrong)).toMatchObject({ kind: 'deny' })
  expect(await chat.draw(confirmed)).toEqual({ kind: 'allow' })
})

it('keeps drawing blocked until the same turn confirms the machining face', async () => {
  const { chat } = sectionRoute()
  chat.claim(fullSection + '厚度22，圆柱沉孔Ø20深5。')
  const recipe = { ...endView, thickness: 22, counterbore: { diameter: 20, depth: 5, face: 'back' } }
  expect(chat.restrict).toHaveBeenCalledWith({ allow: ['ask_user_question'] })
  expect(await chat.draw(recipe)).toMatchObject({ kind: 'deny', info: { code: 'CAD_FLANGE_COUNTERBORE_REQUIRED' } })
  const id = 'flange_counterbore'
  const item = { id, question: '沉孔加工面是正面还是背面？', options: [{ label: '正面' }, { label: '背面' }] }
  const ask = { name: 'ask_user_question', callId: 'face', token: Symbol(), arguments: { questions: [item] } }
  expect(await chat.submit(ask)).toEqual({ kind: 'allow' })
  chat.result(ask, { answers: [{ id, selected: ['背面'] }] })
  expect(await chat.draw(recipe)).toEqual({ kind: 'allow' })
})

it.each(['给我画一个球阀', '请绘制一张手动法兰球阀结构示意图。', '画个球阀'])('uses the schematic for %s', (request) => {
  expect(drawingRoute(request)).toBe('ball-valve')
})

it.each(['画一个 DN50 PN16 球阀', '画个球阀，长度 120mm', '给我画一个电动球阀', '绘制一张法兰零件图'])(
  'keeps custom drafting requirements for %s', (request) => { expect(drawingRoute(request)).toBe('manifest') })

it.each(['画三维球阀', '给我画一个球阀的 Python 脚本', '怎么画一个球阀？', '画一个球阀参考附件', '画球阀并导出 DXF',
  '画一个球阀的流程图', '生成原图的DWG', '给我画一个球阀3D', '画一个球阀，使用卖鱼佬'])(
  'leaves other workflows available for %s', (request) => { expect(drawingRoute(request)).toBeUndefined() })

it.each(['再把孔数改成 8，其他尺寸保持。', '请将上一版法兰的螺栓孔数量改为12个，其余尺寸保持不变',
  '改成 6 个孔', '只改孔数为 10', '把通孔数调整至 16，其它参数不改'])(
  'recognizes an isolated count revision in %s', (request) => {
    expect(drawingRoute(request)).toBe('flange-revision')
  })

it.each(['再把孔数改成8，孔径改成20', '改成 8 孔并加剖视图', '孔数改成8会重叠吗？', '把内孔径改成8', '把孔数改成8.5',
  '把连接板孔数改成 8', '画法兰端视图，再把孔数改成8', '把附件中法兰的孔数改为8', '怎么把孔数改成8',
  '画阶梯轴3D模型', '参考附件修改阀杆', '画阶梯阀杆，输出 DXF ZIP', '画阀杆的 Python 程序', '画阀杆', '阀杆改进建议'])(
  'does not force parameterized drafting for %s', (request) => { expect(drawingRoute(request)).toBeUndefined() })

it('keeps attachments and unavailable drafting tools out of the direct route', () => {
  const ctx = new Context()
  const restrict = vi.fn()
  const get = vi.fn()
  ctx.provide('tools', { get } as never)
  installDrawingRoute(ctx)
  const agent = { ctx: { tools: { restrict } } }
  const block = { type: 'text', text: '再把孔数改成 8，其他尺寸保持。' }
  const claim = (content: object[]) => {
    ctx.emit('agent/inbox/claimed', { agent, turn: 1, message: { source: { kind: 'user' }, content } } as never)
  }
  claim([block])
  get.mockReturnValue({})
  claim([block, { type: 'file' }])
  expect(restrict).not.toHaveBeenCalled()
})

it('ignores a denied sibling result while the first call is pending and releases a failed call', async () => {
  const ctx = new Context()
  ctx.provide('tools', { get: () => ({}) } as never)
  const agent = { ctx: { tools: { restrict: () => vi.fn() } } }
  installDrawingRoute(ctx)
  ctx.emit('agent/inbox/claimed', { agent, turn: 1, message: {
    source: { kind: 'user' }, content: [{ type: 'text', text: '画一张法兰零件图' }],
  } } as never)
  const call = () => ({ agent, name: 'halv_cad_draft', arguments: { kind: 'manifest' }, token: Symbol() })
  const submit = (exec: object) => ctx.waterfall('tools/pre-execute', exec as never, async () => ({ kind: 'allow' as const }))
  const first = call()
  const duplicate = call()
  expect(await submit(first)).toEqual({ kind: 'allow' })
  expect(await submit(duplicate)).toMatchObject({ kind: 'deny', info: { code: 'CAD_DUPLICATE_DRAFT' } })
  ctx.emit('tools/result', duplicate as never, { isError: true } as never)
  expect(await submit(call())).toMatchObject({ kind: 'deny' })
  ctx.emit('tools/result', first as never, { isError: true } as never)
  expect(await submit(call())).toEqual({ kind: 'allow' })
})

it('validates the generated geometry with the real desktop parser', () => {
  const drawing = parseLocalDrawing(ballValveSchematic())
  expect(drawing.title).toContain('未校准')
  expect(drawing.entities.filter(item => item.layer === 'HOLES')).toHaveLength(8)
  expect(drawing.entities.some(item => item.type === 'linear_dimension')).toBe(false)
})

it('restricts one drafting turn, removes the tool after delivery and releases it on steering or idle', () => {
  const ctx = new Context()
  const release = vi.fn()
  const restrict = vi.fn(() => release)
  ctx.provide('tools', { get: () => ({}) } as never)
  const agent = { ctx: { tools: { restrict } } }
  installDrawingRoute(ctx)
  const claim = (text: string, kind = 'user') => {
    ctx.emit('agent/inbox/claimed', { agent, turn: 1, message: {
      content: [{ type: 'text', text }], source: { kind },
    } } as never)
  }
  claim('画个球阀', 'agent-message')
  expect(restrict).not.toHaveBeenCalled()
  claim('画个球阀')
  expect(restrict).toHaveBeenCalledWith({ allow: ['halv_cad_draft', 'ask_user_question'] })
  ctx.emit('tools/result', { agent, name: 'halv_cad_draft' } as never, { isError: true } as never)
  expect(restrict).toHaveBeenCalledTimes(1)
  ctx.emit('tools/result', { agent, name: 'halv_cad_draft' } as never, { isError: false } as never)
  expect(restrict).toHaveBeenLastCalledWith({ allow: [] })
  claim('改为三维建模')
  expect(release).toHaveBeenCalledTimes(2)
  claim('画个法兰')
  ctx.emit('agent/status', { agent, status: 'idle' } as never)
  expect(release).toHaveBeenCalledTimes(3)
})
