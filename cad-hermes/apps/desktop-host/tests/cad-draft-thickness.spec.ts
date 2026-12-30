import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { expect, it } from 'vitest'
import { conversation } from './cad-draft-conversation.fixture.ts'
import { manifest } from './cad-draft-adapter.fixture.ts'
import { drawingRoute } from '../src/cad-draft-routing.ts'
import { requestLocalCad } from '../src/cad-local-request.ts'

const single = '画法兰端视图，单位mm，外径200，内孔60，4×Ø12均布，PCD160，首孔0°，逆时针'
const multi = '画法兰端视图，单位mm，外径200，内孔60，第一组4×Ø12均布，PCD160，首孔0°逆时针，第二组g2 6×Ø8均布，PCD110，首孔30°顺时针'
const base = { units: 'mm', outerDiameter: 200, boreDiameter: 60, holeCount: 4, holeDiameter: 12,
  pitchDiameter: 160, startAngleDegrees: 0, direction: 'counterclockwise' }
const second = { id: 'g2', holeCount: 6, holeDiameter: 8, pitchDiameter: 110, startAngleDegrees: 30, direction: 'clockwise' }
const grouped = { ...base, additionalGroups: [second] }
const draw = (flange: object) => manifest({ flange })

it.each([false, true])('端视补全剖、连续改厚度只接受最晚父版和原孔组，多组=%s', async (multiple) => {
  const { submit, saved } = await conversation()
  const recipe = multiple ? grouped : base
  const first = await submit(multiple ? multi : single, draw(recipe))
  expect(first.errors).toEqual([undefined])
  const [drawingId] = saved.keys()
  expect(drawingId).toBeTruthy()
  const edit = { parentId: drawingId, holeCount: 4, thickness: multiple ? 22 : 22.5,
    ...multiple && { additionalGroups: [second] } }
  const next = await submit(multiple ? '加个全剖，法兰厚度22' : '补厚度22.5mm，生成A-A全剖',
    draw({ ...edit, parentId: randomUUID() }), draw({ ...edit, holeCount: 8 }),
    draw({ ...edit, thickness: 21 }), draw({ ...edit, additionalGroups: [] }), draw(edit))
  expect(next.reminder).toContain('A-A 全剖')
  expect(next.errors).toEqual(['CAD_ROUTE_MISMATCH', 'CAD_ROUTE_MISMATCH', 'CAD_ROUTE_MISMATCH', 'CAD_ROUTE_MISMATCH', undefined])
  expect([...saved.values()].at(-1)?.flange).toEqual({
    drawingId, parentId: drawingId, recipe: { ...recipe, thickness: edit.thickness },
  })
  const parentId = [...saved.keys()].at(-1)
  const changed = await submit('把法兰厚度改为25mm', draw({ ...edit, thickness: 25 }), draw({ ...edit, parentId, thickness: 25 }))
  expect(changed.errors).toEqual(['CAD_ROUTE_MISMATCH', undefined])
  expect([...saved.values()].at(-1)?.flange).toEqual({ drawingId, parentId, recipe: { ...recipe, thickness: 25 } })
})

it('补全剖缺厚度时保留全部孔组，拒绝猜值、总厚及夹带编辑', async () => {
  const { submit, saved } = await conversation()
  await submit(multi, draw(grouped))
  const [parentId] = saved.keys()
  expect(parentId).toBeTruthy()
  const edit = { parentId, holeCount: 4, thickness: 22.5, additionalGroups: [second] }
  const asked = await submit('补一张A-A全剖', draw(edit))
  expect(asked.reminder).toContain('flange_thickness')
  expect(asked.reminder).not.toMatch(/只出端视草稿|修改的孔组/u)
  for (const answer of ['总厚25', '厚度2 2', '厚度22，凸台高2', '22英寸', '厚度22，半剖']) {
    expect((await submit(answer, draw(edit))).reminder).toContain('flange_thickness')
  }
  expect(requestLocalCad).toHaveBeenCalledTimes(1)
  const completed = await submit('厚度22.5毫米', draw({ ...edit, additionalGroups: [] }), draw(edit))
  expect(completed.errors).toEqual(['CAD_ROUTE_MISMATCH', undefined])
  expect([...saved.values()].at(-1)?.flange).toEqual({
    drawingId: parentId, parentId, recipe: { ...grouped, thickness: 22.5 },
  })
})

it('多组补厚度和连续改版均禁止擅自舍入，用户更正后沿用对应父版', async () => {
  const { submit, saved } = await conversation()
  await submit(multi, draw(grouped))
  const [parentId] = saved.keys()
  const edit = { parentId, holeCount: 4, additionalGroups: [second], thickness: 1.12345679 }
  const rejected = await submit('补厚度1.123456789mm，生成A-A全剖', draw(edit))
  expect(rejected.reminder).toContain('8 位小数，请重新输入')
  expect(requestLocalCad).toHaveBeenCalledTimes(1)
  const corrected = { ...edit, thickness: 1.12345678 }
  expect((await submit('1.123456780 mm', draw(edit), draw(corrected))).errors).toEqual(['CAD_ROUTE_MISMATCH', undefined])
  const latest = [...saved.keys()].at(-1)
  const next = { ...edit, parentId: latest, thickness: 22 }
  const blocked = await submit('把法兰厚度改为22.000000000000000001mm', draw(next))
  expect(blocked.reminder).toContain('8 位小数')
  expect(requestLocalCad).toHaveBeenCalledTimes(2)
  expect((await submit('厚度22', draw(next))).errors).toEqual([undefined])
  expect([...saved.values()].at(-1)?.flange).toEqual({ drawingId: parentId, parentId: latest, recipe: { ...grouped, thickness: 22 } })
})

it('全剖追问通过工具和聊天连续收到超精度厚度，等待用户确认合法值', async () => {
  const id = 'flange_thickness'
  const { submit, adapter, saved } = await conversation({ id, selected: [], custom: '1.123456789 mm' })
  await submit(single, draw(base))
  const [parentId] = saved.keys()
  const edit = draw({ parentId, holeCount: 4, thickness: 1.12345678 })
  adapter.question = { questions: [{ id, question: '原版法兰的厚度是多少 mm？用于补画 A-A 全剖。', options: [] }] }
  const asked = await submit('补一张 A-A 全剖', edit)
  expect(asked.reminder).toContain('8 位小数')
  expect((await submit('厚度1.123456789毫米', edit)).reminder).toContain('8 位小数')
  expect(requestLocalCad).toHaveBeenCalledTimes(1)
  expect((await submit('1.12345678', edit)).errors).toEqual([undefined])
  expect([...saved.values()].at(-1)?.flange?.recipe).toEqual({ ...base, thickness: 1.12345678 })
})

it('单组追问通过问答工具补厚度后继续原版', async () => {
  const id = 'flange_thickness'
  const { submit, adapter, saved } = await conversation({ id, selected: [], custom: '22.5 mm' })
  await submit(single, draw(base))
  const [parentId] = saved.keys()
  adapter.question = { questions: [{ id, question: '原版法兰的厚度是多少 mm？用于补画 A-A 全剖。', options: [] }] }
  const done = await submit('补一张 A-A 全剖', draw({ parentId, holeCount: 4, thickness: 22.5 }))
  expect(done.errors).toEqual([undefined, undefined])
  expect([...saved.values()].at(-1)?.flange).toEqual({
    drawingId: parentId, parentId, recipe: { ...base, thickness: 22.5 },
  })
})

it('缺少已交付父版时不允许新绘或指定任意父版', async () => {
  const { submit, saved } = await conversation()
  for (const text of ['补一张A-A全剖', '补厚度22.5mm，生成A-A全剖', '把法兰厚度改为25mm']) {
    const result = await submit(text, draw(base), draw({ parentId: randomUUID(), holeCount: 4, thickness: 25 }))
    expect(result.reminder).toContain('已保存的法兰版本')
  }
  expect(requestLocalCad).not.toHaveBeenCalled()
  expect(saved.size).toBe(0)
})

it('凸台父版要求明确基体净厚，不能按总厚或普通厚度修改', async () => {
  const { submit, saved } = await conversation()
  const raisedFace = { diameter: 100, height: 2, face: 'front' }
  const recipe = { ...base, thickness: 24, raisedFace }
  const initial = single.replace('端视图', '端视图和A-A全剖') + '，基体厚24，正面凸台密封面Ø100高2'
  expect((await submit(initial, draw(recipe))).errors).toEqual([undefined])
  const [parentId] = saved.keys()
  const edit = draw({ parentId, holeCount: 4, thickness: 25 })
  const blocked = await submit('把法兰厚度改为25mm', edit)
  expect(blocked.reminder).toContain('基体净厚')
  expect((await submit('把法兰基体净厚改为25.000000001mm', edit)).reminder).toContain('8 位小数')
  expect(saved.size).toBe(1)
  expect((await submit('把法兰基体净厚改为25mm', edit)).errors).toEqual([undefined])
  expect([...saved.values()].at(-1)?.flange?.recipe).toEqual({ ...recipe, thickness: 25 })
})

it.each(['把法兰总厚改为25', '补厚度22，含凸台', '把垫片厚度改为25mm', '给阀体加个全剖，厚度22',
  '把法兰加厚2mm', '法兰加厚2mm，生成A-A全剖', '加个全剖，法兰厚度22，孔数改为6',
  '补一张A-A半剖', '加个B-B全剖，法兰厚度22', '补厚度22，生成A-A全剖并加密封槽',
  '补厚度22mm，厚度23mm', '补厚度2 2mm，生成A-A全剖', '加个全剖，法兰厚度0',
  '把法兰厚度改为1000001mm', '把法兰厚度改为25英寸', '不要补一张A-A全剖'])(
  '不将其他意图或不明确的尺寸套用为全局厚度：%s', (text) => {
    expect(drawingRoute(text)).not.toBe('flange-revision')
  })
