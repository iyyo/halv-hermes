// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { FlangeHoleGroup, FlangeRecipe } from '../src/cad-flange.ts'
import { FlangeEdit } from '../src/client/cad-flange-edit.tsx'
import { FlangeChanges } from '../src/client/cad-flange-changes.tsx'
import { blocked, choose, fill } from './cad-flange-group-controls.fixture.ts'
import { button, click, jobId, recipe, ticketId, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const props = { api: { cadDrawing }, sessionId: 'groups', jobId }
const requestId: unknown = expect.any(String)
const request = { action: 'flange-revise', jobId, sessionId: props.sessionId, holeCount: 4, requestId }
const base = { ...recipe, boreDiameter: 60, thickness: 20, holeDiameter: 12, pitchDiameter: 160 }
const g2: FlangeHoleGroup = {
  id: 'g2', holeCount: 6, holeDiameter: 8, pitchDiameter: 110, startAngleDegrees: 30, direction: 'clockwise',
  blindHole: { face: 'back', depth: 8, tipDepth: 2 },
}
const g7: FlangeHoleGroup = { ...g2, id: 'g7', pitchDiameter: 86 }
const multi = { ...base, additionalGroups: [g2] }
const angle = '首孔角度 (°)'
const depth = '盲孔圆柱深 (mm)'

function edit(part: FlangeRecipe) {
  const view = render(<FlangeEdit {...props} recipe={part} />)
  click('修改孔组')
  return view
}

async function submit(changes: object) {
  click('生成新版')
  await screen.findByRole('button', { name: '修改孔组' })
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({ ...request, ...changes })
}

it('端视加首孔角后超过实际图元上限时，预览和提交同时拦截', () => {
  edit({ ...recipe, pitchDiameter: 160, holeCount: 1994, holeDiameter: 0.1 })
  fill(angle, '30')
  blocked('超过 2000 个')
  expect(screen.queryByRole('button', { name: '放大预览' })).toBeNull()
  fill('新孔数', '1990')
  expect(button('放大预览')).toBeDefined()
  expect(button('生成新版')).toHaveProperty('disabled', false)
})

it('同版参数刷新保留草稿，内容相同的孔组不会误报有改动', () => {
  const view = edit(multi)
  fill(angle, '12')
  view.rerender(<FlangeEdit {...props} recipe={structuredClone(multi)} />)
  expect(screen.getByLabelText(angle)).toHaveProperty('value', '12')
  fill(angle, '0')
  expect(button('生成新版')).toHaveProperty('disabled', true)
  expect(screen.queryByRole('button', { name: '放大预览' })).toBeNull()
})

it('单组首孔角可改回零，空值和越界禁提交，方向未改时省略', async () => {
  edit({ ...base, startAngleDegrees: 15 })
  fill(angle, '')
  blocked('首孔')
  fill(angle, '-361')
  blocked('360')
  fill(angle, '0')
  await submit({ startAngleDegrees: 0 })
})

it('单独修改主组方向，角度还原后省略', async () => {
  edit(base)
  fill(angle, '15')
  fill(angle, '0')
  expect(button('生成新版')).toHaveProperty('disabled', true)
  await choose('均布方向', '顺时针')
  await submit({ direction: 'clockwise' })
})

it('单组仅改孔数沿用原请求', async () => {
  edit(base)
  fill('新孔数', '8')
  await submit({ holeCount: 8 })
})

it('主组角度参与跨组干涉校验，切组后仍提交顶层角度和方向', async () => {
  const other = { ...g2, holeCount: 1, pitchDiameter: 160 }
  edit({ ...base, additionalGroups: [other] })
  fill(angle, '30')
  blocked('重叠')
  fill(angle, '-15')
  await choose('均布方向', '顺时针')
  await choose('编辑孔组', 'G2')
  expect(screen.getByRole('spinbutton', { name: angle })).toHaveProperty('value', '30')
  await submit({ startAngleDegrees: -15, direction: 'clockwise', additionalGroups: [other] })
})

it('从单组添加背面钻尖盲孔并提交完整附加组', async () => {
  edit(base)
  click('添加孔组')
  fill('新孔数', '6')
  fill('孔径 (mm)', '8')
  fill('分度圆直径 (mm)', '110')
  fill(angle, '30')
  await choose('均布方向', '顺时针')
  await choose('孔组类型', '盲孔')
  await choose('盲孔加工面', '背面加工')
  fill(depth, '8')
  await choose('孔底形式', '钻尖')
  fill('钻尖深 (mm)', '2')
  await submit({ additionalGroups: [g2] })
})

it('切组及切版保留未填完的输入，隐藏组校验仍生效', async () => {
  const view = edit(multi)
  await choose('编辑孔组', 'G2')
  fill('钻尖深 (mm)', '')
  fill(depth, '9')
  await choose('编辑孔组', '主孔组')
  blocked('钻尖深')
  expect(screen.getByRole('spinbutton', { name: '新孔数' })).toHaveProperty('value', '4')
  await choose('编辑孔组', 'G2')
  view.rerender(<FlangeEdit {...props} jobId={ticketId} recipe={base} />)
  click('修改孔组')
  expect(screen.queryByRole('combobox', { name: '编辑孔组' })).toBeNull()
  view.rerender(<FlangeEdit {...props} recipe={base} />)
  expect(screen.getByRole('spinbutton', { name: depth })).toHaveProperty('value', '9')
  fill('钻尖深 (mm)', '2')
  await submit({ additionalGroups: [{ ...g2, blindHole: { face: 'back', depth: 9, tipDepth: 2 } }] })
})

it('附加组通孔省略盲孔字段，保留其他组和主组的独立改动', async () => {
  edit({ ...multi, additionalGroups: [g2, g7] })
  fill('新孔数', '5')
  await choose('编辑孔组', 'G2')
  await choose('孔组类型', '通孔')
  expect(screen.getByRole('combobox', { name: '沉孔加工面' }).textContent).toContain('无沉孔')
  await submit({ holeCount: 5, additionalGroups: [
    { id: 'g2', holeCount: 6, holeDiameter: 8, pitchDiameter: 110, startAngleDegrees: 30, direction: 'clockwise' }, g7,
  ] })
})

it('切组保留共用净厚，校验总孔数、角度、干涉及平底深度', async () => {
  edit(multi)
  await choose('编辑孔组', 'G2')
  expect(button('生成新版')).toHaveProperty('disabled', true)
  fill('新孔数', '1991')
  blocked('1994')
  fill('新孔数', '6')
  fill(angle, '')
  blocked('首孔')
  fill(angle, '361')
  blocked('360')
  fill(angle, '0')
  fill('分度圆直径 (mm)', '160')
  blocked('重叠')
  fill('分度圆直径 (mm)', '110')
  await choose('孔底形式', '平底')
  fill('基体净厚 (mm)', '8')
  blocked('圆柱深')
  fill('基体净厚 (mm)', '12')
  await choose('编辑孔组', '主孔组')
  expect(screen.getByRole('spinbutton', { name: '法兰厚度 (mm)' })).toHaveProperty('value', '12')
  await submit({ thickness: 12, additionalGroups: [{ ...g2, startAngleDegrees: 0, blindHole: { face: 'back', depth: 8, tipDepth: 0 } }] })
})

it('删除中间组保留后续编号，新增组不复用被删编号，全部删除显式清空', async () => {
  edit({ ...multi, additionalGroups: [g2, g7] })
  await choose('编辑孔组', 'G2')
  click('移除孔组')
  click('添加孔组')
  expect(screen.getByRole('combobox', { name: '编辑孔组' }).textContent).toContain('G8')
  click('移除孔组')
  await choose('编辑孔组', 'G7')
  click('移除孔组')
  await submit({ additionalGroups: [] })
})

it('按编号比较同孔数改版、增删和数组重排', () => {
  const before = { ...multi, additionalGroups: [g2, g7] }
  const after = { ...multi, additionalGroups: [g7, g2] }
  const view = render(<FlangeChanges before={before} after={after} added={0} removed={0} />)
  expect(screen.getByRole('status').textContent).toBe('')
  const deeper = { ...g2, blindHole: { face: 'back' as const, depth: 9, tipDepth: 2 } }
  view.rerender(<FlangeChanges before={multi} after={{ ...multi, additionalGroups: [deeper] }} added={0} removed={0} />)
  expect(screen.getByRole('status').textContent).toBe('G2 · 盲孔圆柱深 8 → 9 mm')
  const changed = { ...g2, direction: 'counterclockwise' as const, startAngleDegrees: 45,
    blindHole: { face: 'front' as const, depth: 7, tipDepth: 0 } }
  const next = { ...multi, startAngleDegrees: -15, direction: 'clockwise' as const, additionalGroups: [changed, { ...g7, id: 'g9' }] }
  view.rerender(<FlangeChanges before={before} after={next} added={6} removed={6} />)
  const text = screen.getByRole('status').textContent
  for (const value of [
    '主孔组 · 首孔角度 0° → -15°', '主孔组 · 均布方向 逆时针 → 顺时针',
    'G2 · 首孔角度 30° → 45°', 'G2 · 均布方向 顺时针 → 逆时针', 'G2 · 盲孔加工面 背面 → 正面',
    'G2 · 盲孔圆柱深 8 → 7 mm', 'G2 · 孔底形式 钻尖深 2 mm → 平底',
    '移除孔组 G7 · 6 × Ø8 mm · PCD 86 mm', '新增孔组 G9 · 6 × Ø8 mm · PCD 86 mm',
  ]) {
    expect(text).toContain(value)
  }
})
