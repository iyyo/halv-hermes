import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { expect, it, vi } from 'vitest'
import { conversation } from './cad-draft-conversation.fixture.ts'
import { manifest } from './cad-draft-adapter.fixture.ts'
import { cadDraftToolName } from '../src/cad-draft-tool.ts'
import { requestLocalCad } from '../src/cad-local-request.ts'
import { flangeManifest } from '../../desktop/src/cad-flange-manifest.ts'

const first = '画法兰端视图，单位 mm，外径 200、内孔 100、4 个 Ø18 通孔均布在 Ø150 分度圆上，首孔在正 X 方向，逆时针编号。'
const section = first.replace('端视图', '端视及剖视图')
const edit = '再把孔数改成 8，其他尺寸保持。'
const flange = {
  units: 'mm', outerDiameter: 200, boreDiameter: 100, holeCount: 4, holeDiameter: 18,
  pitchDiameter: 150, startAngleDegrees: 0, direction: 'counterclockwise',
} as const
const segments = [
  { length: 50, diameter: 30 }, { length: 90, diameter: 40, designation: 'k6' }, { length: 40, diameter: 24 },
]
const stem = { units: 'mm', segments }
const shaft = '画阶梯阀杆，单位 mm，从左至右长 50 直径 30、长 90 直径 40 k6、长 40 直径 24。'

it('blocks both guessed thickness and a silent end view until the user chooses the draft', async () => {
  const { submit, saved, adapter } = await conversation()
  const asked = await submit(section, manifest({ flange }), manifest({ flange: { ...flange, thickness: 22 } }), { kind: 'sample' })
  expect(asked.reminder).toContain('只询问法兰厚度')
  expect(asked.reminder).toContain('只出端视草稿')
  expect(asked.reminder).not.toMatch(/外径|孔径|编号|首孔|分度圆|参数齐全时/u)
  expect(adapter.requests[0]?.tools ?? []).toHaveLength(0)
  await submit('不要只出端视草稿', manifest({ flange }))
  await submit('继续', manifest({ flange }))
  expect(requestLocalCad).not.toHaveBeenCalled()
  const chosen = await submit('只出端视草稿', manifest({ flange: { ...flange, holeCount: 8 } }), manifest({ flange }))
  expect(chosen.reminder).toContain(JSON.stringify({ flange }))
  expect(chosen.errors).toEqual(['CAD_ROUTE_MISMATCH', undefined])
  const [parentId] = saved.keys()
  expect((await submit(edit, manifest({ flange: { parentId, holeCount: 8 } }))).errors).toEqual([undefined])
  expect(requestLocalCad).toHaveBeenCalledTimes(2)
})

it.each([
  ['4-Φ18，均布在Φ150分度圆上', '单位毫米，首孔在正X方向', '逆时针编号'],
  ['4×Ø18，PCD Ø150', 'mm，首孔 +X', '均布，方向逆时针'],
  ['4-Φ18', '毫米，均布在Φ150分度圆上', '首孔0°，逆时针'],
])('短注 %s 分三步确认，齐参后只交付一次原始孔组', async (pattern, second, third) => {
  const { submit, saved, adapter } = await conversation()
  const draw = manifest({ flange })
  const initial = await submit('画法兰，外径200，内孔100，' + pattern, draw)
  expect(initial.reminder).toContain('单位')
  expect(initial.reminder).not.toMatch(/孔数|通孔直径/u)
  const next = await submit(second, draw)
  expect(next.reminder).toContain('编号方向')
  expect(next.reminder).not.toMatch(/单位|分度圆/u)
  expect(adapter.requests.flatMap(step => step.tools ?? []).map(tool => tool.name)).not.toContain(cadDraftToolName)
  expect(requestLocalCad).not.toHaveBeenCalled()
  const done = await submit(third, manifest({ flange: { ...flange, pitchDiameter: 18 } }), draw)
  expect(done.errors).toEqual(['CAD_ROUTE_MISMATCH', undefined])
  expect([...saved.values()].map(files => files.flange?.recipe)).toEqual([flange])
  expect(requestLocalCad).toHaveBeenCalledTimes(1)
})

it('补答非毫米单位时保留追问，确认毫米后按负角和顺时针出图', async () => {
  const { submit, saved } = await conversation()
  const recipe = { ...flange, startAngleDegrees: -30, direction: 'clockwise' }
  const draw = manifest({ flange: recipe })
  await submit('画法兰，外径200，内孔100，4-Φ18，均布在Φ150分度圆上，首孔-30°，编号方向顺时针', draw)
  expect((await submit('英寸', draw)).reminder).toContain('单位')
  expect(requestLocalCad).not.toHaveBeenCalled()
  await submit('mm', draw)
  expect([...saved.values()].map(files => files.flange?.recipe)).toEqual([recipe])
})

it('短注跨空闲轮次依次补单位、首孔、均布和方向', async () => {
  const { submit, saved } = await conversation()
  const draw = manifest({ flange })
  await submit('画法兰端视图，外径200，内孔100，4-Φ18，PCD150', draw)
  expect((await submit('毫米', draw)).reminder).toContain('首孔')
  expect((await submit('首孔在+X轴', draw)).reminder).toContain('是否均布')
  expect((await submit('均布', draw)).reminder).toContain('编号方向')
  expect(requestLocalCad).not.toHaveBeenCalled()
  await submit('方向为逆时针', draw)
  expect([...saved.values()].map(files => files.flange?.recipe)).toEqual([flange])
})

it('普通法兰端视和全剖分两轮补齐首孔方向、厚度后才开放绘图', async () => {
  const { submit, saved, adapter } = await conversation()
  const request = '画法兰端视图和全剖视图，单位 mm，外径 200、内孔 100、4 个 Ø18 通孔均布在 Ø150 分度圆上，逆时针编号。'
  const recipe = { ...flange, thickness: 22 }
  const draw = manifest({ flange: recipe })
  const initial = await submit(request, draw)
  expect(initial.reminder).toContain('首孔')
  expect(initial.reminder).toContain('厚度')
  expect(requestLocalCad).not.toHaveBeenCalled()

  const direction = await submit('首孔在正X方向', draw)
  expect(direction.reminder).toContain('只询问法兰厚度')
  expect(direction.reminder).not.toContain('首孔')
  expect(adapter.requests.flatMap(step => step.tools ?? []).map(tool => tool.name)).not.toContain(cadDraftToolName)
  expect(requestLocalCad).not.toHaveBeenCalled()
  expect(saved.size).toBe(0)

  const next = adapter.requests.length
  const completed = await submit('厚度22', draw)
  expect(adapter.requests[next]?.tools?.map(tool => tool.name)).toContain(cadDraftToolName)
  expect(completed.reminder).toContain('A-A 全剖')
  expect(completed.errors).toEqual([undefined])
  expect(requestLocalCad).toHaveBeenCalledTimes(1)
  expect([...saved.values()].map(files => files.flange?.recipe)).toEqual([recipe])
})

it.each(['把圆柱沉孔大径改为32', '把第一组圆柱沉孔直径改为32'])('主组改版只更新圆柱沉孔直径 %s', async (text) => {
  const { submit, saved } = await conversation()
  const counterbore = { diameter: 30, depth: 6, face: 'front' }
  const recipe = { ...flange, thickness: 24, counterbore }
  await submit(section + '正面圆柱沉孔 Ø30 深 6，法兰厚度24。', manifest({ flange: recipe }))
  const [parentId] = saved.keys()
  const base = { parentId, holeCount: flange.holeCount }
  const updated = { ...counterbore, diameter: 32 }
  const result = await submit(text, manifest({ flange: base }), manifest({ flange: { ...base, holeDiameter: 32 } }),
    manifest({ flange: { ...base, counterbore: updated } }))
  expect(result.errors).toEqual(['CAD_ROUTE_MISMATCH', 'CAD_ROUTE_MISMATCH', undefined])
  expect(saved.size).toBe(2)
  expect([...saved.values()].at(-1)?.flange).toEqual({
    drawingId: parentId, parentId, recipe: { ...recipe, counterbore: updated },
  })
})

it.each([true, false])('revises the same full section with thickness supplied initially: %s', async (initial) => {
  const { submit, saved } = await conversation()
  const request = section + '背面圆柱沉孔 Ø28 深 6。'
  if (!initial) await submit(request)
  const text = initial ? request + '法兰厚度为 22.5 mm。' : '22.5 毫米'
  const counterbore = { diameter: 28, depth: 6, face: 'back' }
  const recipe = { ...flange, thickness: 22.5, counterbore }
  const endOnly = flangeManifest({ drawingId: randomUUID(), recipe: flange })
  const response = await submit(text, manifest({ flange }), manifest(endOnly), manifest({ flange: { ...flange, thickness: 22.5 } }),
    manifest({ flange: { ...recipe, thickness: 22 } }), manifest({ flange: recipe, entities: [] }), manifest({ flange: recipe }))
  expect(response.reminder).toContain('A-A 全剖')
  expect(response.reminder).toContain('"thickness":22.5')
  expect(response.errors).toEqual([...Array.from({ length: 5 }, () => 'CAD_ROUTE_MISMATCH'), undefined])
  expect(requestLocalCad).toHaveBeenCalledTimes(1)
  const [parentId] = saved.keys()
  const change = { parentId, holeCount: 4, holeDiameter: 20 }
  expect((await submit('把通孔直径改为 Ø20，其他尺寸保持。', manifest({ flange: change }))).errors).toEqual([undefined])
  const latest = [...saved.keys()].at(-1)
  const deep = { ...counterbore, depth: 8 }
  const patch = { parentId: latest, holeCount: 4, counterbore: deep }
  const revised = await submit('再把沉孔深度改成 8 mm', manifest({ flange: { ...patch, parentId } }), manifest({ flange: patch }))
  expect(revised.errors).toEqual(['CAD_ROUTE_MISMATCH', undefined])
  expect([...saved.values()].at(-1)?.flange).toEqual({
    drawingId: parentId, parentId: latest, recipe: { ...recipe, holeDiameter: 20, counterbore: deep },
  })
})

it.each([
  { selected: ['只出端视草稿'], custom: '', expected: JSON.stringify({ flange }) },
  { selected: [], custom: '厚度 22 mm', expected: JSON.stringify({ flange: { ...flange, thickness: 22 } }) },
  { selected: [], custom: '', expected: '' },
])('uses the question service answer $selected $custom before the next model step', async ({ selected, custom, expected }) => {
  const id = 'flange_thickness'
  const { submit, adapter } = await conversation({ id, selected, ...custom ? { custom } : {} })
  adapter.question = { questions: [{ id, question: '法兰厚度是多少 mm？', options: [{ label: '只出端视草稿' }] }] }
  const input = custom ? { flange: { ...flange, thickness: 22 } } : { flange }
  const response = await submit(section, manifest(input))
  expect(adapter.detail).toBe('外径 Ø200 mm · 内孔 Ø100 mm\n4 个 Ø18 mm 通孔 · 分度圆 Ø150 mm\n首孔 0° · 逆时针编号')
  expect(adapter.requests[0]?.tools?.map(tool => tool.name)).toEqual(['ask_user_question'])
  expect(response.errors[0]).toBeUndefined()
  expect(requestLocalCad).toHaveBeenCalledTimes(expected ? 1 : 0)
  if (expected) expect(response.reminder).toContain(expected)
})

it('keeps the two user turns separate and uses only the latest saved flange for hole changes', async () => {
  const { submit, saved, adapter } = await conversation()
  const newDrawing = await submit(first, manifest({ flange }))
  expect(newDrawing.reminder).toContain(JSON.stringify({ flange }))
  expect(newDrawing.output).toContain('法兰版本 ID: ')
  const [parentId] = saved.keys()
  const revision = manifest({ flange: { holeCount: 8, parentId } })
  const revised = await submit(edit, revision, revision)
  expect(revised.reminder).toContain(JSON.stringify({ flange: { parentId, holeCount: 8 } }))
  expect(requestLocalCad).toHaveBeenCalledTimes(2)
  expect([...saved.values()].map(item => item.flange)).toEqual([
    { drawingId: parentId, recipe: flange },
    { drawingId: parentId, parentId, recipe: { ...flange, holeCount: 8 } },
  ])
  expect(adapter.requests.at(-1)?.tools ?? []).toHaveLength(0)
  const latest = [...saved.keys()].at(-1)
  const third = await submit('只把法兰孔数改为 6 个，其余不变。', manifest({ flange: { parentId: latest, holeCount: 6 } }))
  expect(third.errors).toEqual([undefined])
  expect([...saved.values()].at(-1)?.flange?.parentId).toBe(latest)
})

it('asks for a saved version even when the user pasted a plausible ID and the model tries to draw', async () => {
  const { submit } = await conversation()
  const parentId = randomUUID()
  await submit('法兰版本 ID: ' + parentId)
  const answer = await submit(edit, manifest({ flange: { parentId, holeCount: 8 } }))
  expect(answer.reminder).toContain('只询问')
  expect(answer.reminder).not.toContain(parentId)
  expect(requestLocalCad).not.toHaveBeenCalled()
})

it('derives a different clockwise flange from its clauses and keeps its last good version after an error', async () => {
  const { submit, saved } = await conversation()
  const text = '绘制法兰端视图，外径 245.5、内径 120，单位毫米，6 个 Ø12 通孔均布在 Ø180 分度圆上，首孔位于负 Y 轴，顺时针编号。'
  const other = {
    units: 'mm', outerDiameter: 245.5, boreDiameter: 120, holeCount: 6, holeDiameter: 12,
    pitchDiameter: 180, startAngleDegrees: 270, direction: 'clockwise',
  }
  const result = await submit(text, manifest({ flange: other }))
  expect(result.reminder).toContain(JSON.stringify({ flange: other }))
  const [parentId] = saved.keys()
  const failed = await submit('孔数改成100', manifest({ flange: { parentId, holeCount: 100 } }))
  expect(failed.output).toContain('重叠')
  expect((await submit(edit)).reminder).toContain(JSON.stringify({ flange: { parentId, holeCount: 8 } }))
  expect(saved.size).toBe(1)
})

it('denies recreated geometry, a wrong version, a changed count and archive delivery before IPC', async () => {
  const { submit, saved } = await conversation()
  const generic = await submit(first, manifest({ entities: [] }))
  expect(generic.errors).toEqual(['CAD_ROUTE_MISMATCH'])
  await submit(first, manifest({ flange }))
  const [parentId] = saved.keys()
  const denied = await submit(edit, manifest({ flange }), manifest({ flange: { parentId: randomUUID(), holeCount: 8 } }),
    manifest({ flange: { parentId, holeCount: 12 } }), { ...manifest({ flange: { parentId, holeCount: 8 } }), destination: 'archive' })
  expect(denied.errors).toEqual(Array(4).fill('CAD_ROUTE_MISMATCH'))
  expect(requestLocalCad).toHaveBeenCalledTimes(1)
})

it('passes the supplied stepped stem and all revised segments through the real part resolver', async () => {
  const { submit, saved } = await conversation()
  const created = await submit(shaft, manifest({ stem }))
  expect(created.output).toContain('阀杆版本 ID: ')
  const [parentId] = saved.keys()
  if (!parentId) throw new Error('Expected a saved stem version')
  const updated = segments.map((item, i) => i === 1 ? { ...item, length: 100 } : item)
  const message = '把阀杆第二段长度改成 100 mm，其他不变。'
  const revised = await submit(message, manifest({ stem: { units: 'mm', parentId, segments: updated } }))
  expect(revised.reminder).toContain('parentId=' + parentId)
  expect([...saved.values()].at(-1)?.stem).toEqual({ drawingId: parentId, parentId, recipe: { ...stem, segments: updated } })
  expect((await submit(edit)).reminder).toContain('只询问')
})

it.each([2, 500])('delivers %i left-to-right stem segments with explicit IDs', async (count) => {
  const { submit, saved } = await conversation()
  const items = Array.from({ length: count }, (_, index) => ({
    id: 's' + String(index), length: 10, diameter: 10 + index % 2,
  }))
  const message = '画阶梯轴，单位 mm，从左到右分别为' + items.map(item =>
    item.id + '长' + String(item.length) + '直径' + String(item.diameter)).join('、')
  const created = await submit(message, manifest({ stem: { units: 'mm', segments: items } }))
  expect(created.reminder).toContain('stem')
  expect([...saved.values()][0]?.stem?.recipe.segments).toEqual(items)
})

it('rejects out-of-range counts, duplicate IDs, mixed-case grades and unsupported stem fields', async () => {
  const { submit } = await conversation()
  const pair = [{ length: 20, diameter: 24 }, { length: 50, diameter: 30 }]
  const invalid = [
    pair.slice(0, 1), Array.from({ length: 501 }, (_, i) => pair[i % 2]), segments.map(item => ({ ...item, length: item.length + 1 })),
    pair.map(item => ({ ...item, id: 'same' })), [{ ...pair[0], designation: 'K6' }, pair[1]],
    [{ ...pair[0], groove: 5 }, pair[1]], [{ ...pair[0], length: 5.0001 }, pair[1]],
  ]
  const result = await submit(shaft, ...invalid.map(items => manifest({ stem: { units: 'mm', segments: items } })))
  expect(result.errors).toEqual(Array(invalid.length).fill('CAD_ROUTE_MISMATCH'))
  expect(requestLocalCad).not.toHaveBeenCalled()
})

it('blocks incomplete stem edits, invented grades and simplification of threaded or grooved parts', async () => {
  const { submit, saved } = await conversation()
  const invented = await submit(shaft.replace(' k6', ''), manifest({ stem }))
  expect(invented.errors).toEqual(['CAD_ROUTE_MISMATCH'])
  await submit(shaft, manifest({ stem }))
  const [parentId] = saved.keys()
  const revised = await submit('把阀杆第二段长度改为 96', manifest({ stem: { ...stem, parentId, segments: segments.slice(1) } }),
    manifest({ stem: { ...stem, parentId: randomUUID() } }), manifest({ stem }))
  expect(revised.errors).toEqual(Array(3).fill('CAD_ROUTE_MISMATCH'))
  for (const feature of ['键槽', '螺纹', '中心孔', '方头']) {
    expect((await submit('画带' + feature + '的阶梯阀杆', manifest({ stem }))).errors).toEqual(['CAD_ROUTE_MISMATCH'])
  }
  expect(requestLocalCad).toHaveBeenCalledTimes(1)
})

it('does not reuse an older flange after switching parts or downgrade a stem edit to bare segments', async () => {
  const { submit } = await conversation()
  await submit(first, manifest({ flange }))
  expect((await submit('将阀杆第二段长度改为 100')).reminder).toContain('只询问')
  await submit(shaft, manifest({ stem }))
  expect((await submit(edit)).reminder).toContain('只询问')
  expect((await submit('给阀杆第二段增加螺纹', manifest({ stem }))).errors).toEqual(['CAD_ROUTE_MISMATCH'])
  expect(requestLocalCad).toHaveBeenCalledTimes(2)
})

it('still checks the active skill before calling Main', async () => {
  const { submit } = await conversation()
  vi.stubEnv('HALV_DESKTOP_DRAFT_DISABLED_FILE', process.execPath)
  vi.stubEnv('HALV_DESKTOP_MANAGED_SKILLS', '')
  const result = await submit(first, manifest({ flange }))
  expect(result.errors).toEqual(['TOOL_CONTEXT_UNAVAILABLE'])
  expect(requestLocalCad).not.toHaveBeenCalled()
})
