/** B106 route and session contracts, isolated from the drawing engine and model providers. */
import { Context } from '@deepseek-ai/cordis'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { expect, it, vi } from 'vitest'
import { drawingRoute, installDrawingRoute } from '../src/cad-draft-routing.ts'
import { flangeSection, sectionAnswer, sectionInstructions, sectionRecipe } from '../src/cad-draft-section.ts'
import { flangeEndView } from '../src/cad-draft-flange.ts'

const sample = '画一张盲法兰端视图和A-A全剖，单位mm，外径200，4个Ø18通孔均布在Ø150分度圆上，首孔在正X轴，逆时针编号，基体厚24，正面凸台密封面Ø100高2'
const blind = {
  units: 'mm', kind: 'blind', outerDiameter: 200, boreDiameter: 0, holeCount: 4,
  holeDiameter: 18, pitchDiameter: 150, startAngleDegrees: 0, direction: 'counterclockwise',
}
const raisedFace = { diameter: 100, height: 2, face: 'front' }
const recipe = { ...blind, thickness: 24, raisedFace }
const faceClause = '正面凸台密封面Ø100高2'
const name = 'halv_cad_draft'

function section(text: string) {
  const request = flangeSection(text.replace(/^画一张/u, ''))
  if (request?.route !== 'flange-section') throw new Error('Missing section for ' + text)
  return request
}

function conversation() {
  const ctx = new Context()
  ctx.provide('tools', { get: () => ({}) } as never)
  installDrawingRoute(ctx)
  const events: object[] = []
  const restrict = vi.fn(() => vi.fn())
  const agent = {
    ctx: { tools: { restrict } },
    session: { inheritedEventCount: 0, readEvents: async () => events },
  }
  let turn = 0
  function claim(text: string) {
    turn++
    const message = { source: { kind: 'user' }, content: [{ type: 'text', text }] }
    ctx.emit('agent/inbox/claimed', { agent, turn, message } as never)
  }
  function submit(tool: string, args: object, token = Symbol()) {
    const exec = { agent, name: tool, arguments: args, token }
    return ctx.waterfall('tools/pre-execute', exec as never, async () => ({ kind: 'allow' as const }))
  }
  function draw(flange: object) {
    return submit(name, { kind: 'manifest', input: JSON.stringify({ flange }) })
  }
  function save(flange: object) {
    const id = randomUUID()
    const callId = randomUUID()
    const args = JSON.stringify({ kind: 'manifest', input: JSON.stringify({ flange }) })
    events.push({ type: 'tool/call', data: { turn, step: 1, callId, name, arguments: args } })
    const message = { toolCallId: callId, content: [{ type: 'text', text: '法兰版本 ID: ' + id }] }
    events.push({ type: 'tool/result', data: { turn, step: 1, message } })
    return id
  }
  async function revise(text: string) {
    claim(text)
    const messages = [{ source: { kind: 'user' } }]
    const signal = new AbortController().signal
    await ctx.waterfall('agent/pre-step', { agent, messages, signal } as never, async () => ({ kind: 'enter' as const, messages: [] }))
  }
  function answer(token: symbol, value: object) {
    ctx.emit('tools/result', { agent, token, name: 'ask_user_question' } as never, { isError: false, value } as never)
  }
  return { claim, draw, submit, save, revise, answer, restrict, events }
}

it('binds the literal blind RF request to a zero bore and the exact body and face', async () => {
  expect(drawingRoute(sample)).toBe('flange-section')
  expect(sectionRecipe(section(sample))).toEqual(recipe)
  const chat = conversation()
  chat.claim(sample)
  const withoutKind = { ...recipe, kind: undefined }
  for (const invalid of [blind, withoutKind, { ...recipe, boreDiameter: 50 }, { ...recipe, thickness: 26 },
    { ...recipe, raisedFace: { ...raisedFace, face: 'back' } }]) {
    expect(await chat.draw(invalid)).toMatchObject({ kind: 'deny' })
  }
  expect(await chat.draw(recipe)).toEqual({ kind: 'allow' })
})

it('preserves explicit blind end views and ordinary F01 without inferring a blind from zero', async () => {
  const text = sample.replace('和A-A全剖', '').split('，基体厚')[0] ?? ''
  const chat = conversation()
  chat.claim(text)
  expect(await chat.draw(blind)).toEqual({ kind: 'allow' })
  const bored = text.replace('盲法兰', '法兰') + '，内孔80'
  const ordinary = flangeEndView(bored.replace('画一张', ''))
  expect(ordinary).toMatchObject({ boreDiameter: 80 })
  expect(ordinary).not.toHaveProperty('kind')
  chat.claim(bored.replace('内孔80', '内孔0'))
  expect(await chat.draw(blind)).toMatchObject({ kind: 'deny' })
})

it.each(['背面RFØ100×2', '背面突面直径100高2', '凸台密封面直径100，凸高2，工作面为背面', '反面凸面Ø100高度2'])(
  'retains the bore, angle and working side for %s', async (label) => {
    const text = sample.replace('盲法兰', '带内孔法兰').replace('外径200', '外径200，内孔60')
      .replace('首孔在正X轴', '起始角22.5°').replace(faceClause, label)
    const expected = { ...recipe, kind: 'bored', boreDiameter: 60, startAngleDegrees: 22.5, raisedFace: { ...raisedFace, face: 'back' } }
    const chat = conversation()
    chat.claim(text)
    expect(await chat.draw(recipe)).toMatchObject({ kind: 'deny' })
    expect(await chat.draw(expected)).toEqual({ kind: 'allow' })
  })

it.each([
  ['正面凸台密封面Ø100', '凸台高度', '2'],
  ['正面RF高2', '凸台直径', '凸台直径100'],
  ['突面Ø100高2', '工作面', '正面'],
  ['正面RFØ132高2', '留有间隙', '直径100'],
])('waits for %s without allowing a template or generic downgrade', async (label, question, response) => {
  const text = sample.replace(faceClause, label)
  expect(sectionInstructions(section(text))).toContain(question)
  const chat = conversation()
  chat.claim(text)
  expect(chat.restrict).toHaveBeenLastCalledWith({ allow: ['ask_user_question'] })
  expect(await chat.draw(recipe)).toMatchObject({ kind: 'deny' })
  expect(await chat.submit(name, { kind: 'manifest', input: '{"entities":[]}' })).toMatchObject({ kind: 'deny' })
  chat.claim('继续')
  expect(await chat.draw(blind)).toMatchObject({ kind: 'deny' })
  chat.claim(response)
  expect(await chat.draw(recipe)).toEqual({ kind: 'allow' })
})

it.each(['', '总厚26', '厚度24'])('requires independent net thickness when given "%s"', async (thickness) => {
  const text = sample.replace('基体厚24', thickness)
  const pending = section(text)
  expect(sectionInstructions(pending)).toContain('基体净厚（不含凸高）')
  expect(sectionAnswer(pending, '只出端视草稿')).toBeUndefined()
  const chat = conversation()
  chat.claim(text)
  expect(await chat.draw(recipe)).toMatchObject({ kind: 'deny' })
  chat.claim('基体净厚24mm，不含凸高')
  expect(await chat.draw(recipe)).toEqual({ kind: 'allow' })
})

it('binds the working face to the actual question tool reply', async () => {
  const chat = conversation()
  chat.claim(sample.replace('正面', ''))
  const id = 'flange_raised_face'
  const item = { id, question: '凸台工作面是正面还是背面？', options: [{ label: '正面' }, { label: '背面' }] }
  const token = Symbol()
  expect(await chat.submit('ask_user_question', { questions: [item] }, token)).toEqual({ kind: 'allow' })
  chat.answer(token, { answers: [{ id, selected: ['正面'] }] })
  expect(await chat.draw(recipe)).toEqual({ kind: 'allow' })
})

it('requires a decision on contradictory bore dimensions and preserves the rest', async () => {
  const text = sample.replace('外径200', '外径200，内孔60')
  const chat = conversation()
  chat.claim(text)
  expect(sectionInstructions(section(text))).toContain('冲突')
  expect(await chat.draw(recipe)).toMatchObject({ kind: 'deny' })
  chat.claim('确认盲法兰，无中心孔')
  expect(await chat.draw(recipe)).toEqual({ kind: 'allow' })
  chat.claim(text)
  chat.claim('改为带孔法兰，内孔60')
  expect(await chat.draw({ ...recipe, kind: 'bored', boreDiameter: 60 })).toEqual({ kind: 'allow' })
})

it.each(['画一张DN50 Class150 RF盲法兰', '画盲法兰端视图，DN50/Class150', '画法兰端视图和全剖，DN80，Class300，基体厚24'])(
  'does not derive flange measurements from %s', async (text) => {
    const chat = conversation()
    chat.claim(text)
    expect(chat.restrict).toHaveBeenLastCalledWith({ allow: ['ask_user_question'] })
    expect(await chat.draw(recipe)).toMatchObject({ kind: 'deny' })
  })

it('checks the recess opening only on the working side of the raised face', () => {
  const text = sample.replace('Ø100高2', 'Ø126高2') + '，背面圆柱沉孔Ø28深6'
  expect(sectionRecipe(section(text))).toMatchObject({ raisedFace: { diameter: 126 }, counterbore: { face: 'back' } })
  expect(sectionRecipe(section(text.replace('背面', '正面')))).toBeUndefined()
  expect(sectionRecipe(section(sample.replace('盲法兰', '法兰') + '，内孔100'))).toBeUndefined()
})

it('takes all independently supplied measurements after a nominal-only prompt', async () => {
  const chat = conversation()
  chat.claim('画一张DN50 Class150 RF盲法兰')
  expect(await chat.draw(recipe)).toMatchObject({ kind: 'deny' })
  chat.claim('单位mm，外径200，4个Ø18通孔均布在Ø150分度圆上，首孔起始角0度，逆时针编号，基体净厚24，正面RFØ100高2')
  expect(await chat.draw(recipe)).toEqual({ kind: 'allow' })
})

it('keeps the RF working face independent from the counterbore machining side', async () => {
  const chat = conversation()
  const expected = { ...recipe, counterbore: { diameter: 28, depth: 6, face: 'back' } }
  chat.claim(sample.replace('正面', '') + '，圆柱沉孔Ø28深6')
  chat.claim('正面')
  expect(await chat.draw(expected)).toMatchObject({ kind: 'deny' })
  chat.claim('工作面正面')
  expect(await chat.draw(expected)).toMatchObject({ kind: 'deny' })
  chat.claim('背面')
  expect(await chat.draw(expected)).toEqual({ kind: 'allow' })
})

it('never takes overall thickness as body thickness while also awaiting the machining side', async () => {
  const chat = conversation()
  const expected = { ...recipe, counterbore: { diameter: 28, depth: 6, face: 'back' } }
  chat.claim(sample.replace('基体厚24，', '') + '，圆柱沉孔Ø28深6')
  chat.claim('总厚24')
  chat.claim('背面')
  expect(await chat.draw(expected)).toMatchObject({ kind: 'deny' })
  chat.claim('基体厚24')
  expect(await chat.draw(expected)).toEqual({ kind: 'allow' })
})

it('requires a net thickness when adding a raised face to a saved end view', async () => {
  const chat = conversation()
  const parentId = chat.save(blind)
  const edit = { parentId, holeCount: 4, raisedFace, thickness: 24 }
  await chat.revise('给上一版盲法兰增加正面凸台密封面Ø100高2')
  expect(await chat.draw(edit)).toMatchObject({ kind: 'deny' })
  chat.claim('基体厚24')
  expect(await chat.draw(recipe)).toMatchObject({ kind: 'deny' })
  expect(await chat.draw(edit)).toEqual({ kind: 'allow' })
  await chat.revise('基体净厚24，新增正面RFØ100高2')
  expect(await chat.draw({ parentId, holeCount: 4, raisedFace })).toMatchObject({ kind: 'deny' })
  expect(await chat.draw(edit)).toEqual({ kind: 'allow' })
})

it('binds a working-side reply to the saved revision with inherited body thickness', async () => {
  const chat = conversation()
  const parentId = chat.save({ ...blind, thickness: 24 })
  await chat.revise('添加突面Ø100高2')
  const edit = { parentId, holeCount: 4, raisedFace }
  expect(await chat.draw(edit)).toMatchObject({ kind: 'deny' })
  const id = 'flange_raised_face'
  const item = { id, question: '请确认凸台工作面是正面还是背面？', options: [{ label: '正面' }, { label: '背面' }] }
  const token = Symbol()
  expect(await chat.submit('ask_user_question', { questions: [item] }, token)).toEqual({ kind: 'allow' })
  chat.answer(token, { answers: [{ id, selected: ['正面'] }] })
  expect(await chat.draw({ ...edit, parentId: randomUUID() })).toMatchObject({ kind: 'deny' })
  expect(await chat.draw(edit)).toEqual({ kind: 'allow' })
})

it('inherits the last successful RF through hole edits, clears only on request and stops on upload', async () => {
  const chat = conversation()
  const original = chat.save(recipe)
  const holes = chat.save({ parentId: original, holeCount: 6 })
  await chat.revise('把凸台高度改成3，其他尺寸保持。')
  const edit = { parentId: holes, holeCount: 6, raisedFace: { ...raisedFace, height: 3 } }
  expect(await chat.draw({ ...edit, raisedFace: null })).toMatchObject({ kind: 'deny' })
  expect(await chat.draw(edit)).toEqual({ kind: 'allow' })
  const next = chat.save(edit)
  await chat.revise('再把RF直径改为Ø110')
  const width = { parentId: next, holeCount: 6, raisedFace: { ...edit.raisedFace, diameter: 110 } }
  expect(await chat.draw(width)).toEqual({ kind: 'allow' })
  const latest = chat.save(width)
  await chat.revise('把凸台工作面改为背面')
  expect(await chat.draw({ ...width, parentId: latest, raisedFace: { ...width.raisedFace, face: 'back' } })).toEqual({ kind: 'allow' })
  await chat.revise('取消凸台密封面')
  const remove = { parentId: latest, holeCount: 6, raisedFace: null }
  expect(await chat.draw(remove)).toEqual({ kind: 'allow' })
  const cleared = chat.save(remove)
  await chat.revise('凸台高度改成4')
  expect(await chat.draw({ ...edit, parentId: cleared })).toMatchObject({ kind: 'deny' })
  chat.events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'file' }] } })
  await chat.revise('再把孔数改成8')
  expect(await chat.draw({ parentId: cleared, holeCount: 8 })).toMatchObject({ kind: 'deny' })
})
