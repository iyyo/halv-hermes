// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { FlangeHoleGroup, FlangeRecipe } from '../src/cad-flange.ts'
import { FlangeEdit } from '../src/client/cad-flange-edit.tsx'
import { blocked, choose, fill } from './cad-flange-group-controls.fixture.ts'
import { button, click, jobId, recipe, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const api = { cadDrawing }
const sessionId = 'group-recess'
const base = { ...recipe, boreDiameter: 60, thickness: 20, holeDiameter: 12, pitchDiameter: 160 }
const through: FlangeHoleGroup = {
  id: 'g2', holeCount: 6, holeDiameter: 8, pitchDiameter: 110, startAngleDegrees: 2, direction: 'clockwise',
}
const counterbore = { face: 'back' as const, diameter: 16, depth: 5 }
const countersink = { face: 'front' as const, diameter: 16, angleDegrees: 90 }
const cylinder = { ...through, counterbore }
const cone = { ...through, countersink }
const inner = { ...through, id: 'g7', pitchDiameter: 76, holeDiameter: 6,
  countersink: { ...countersink, diameter: 10, original: 'Ø10 × 90°' } }
const face = '沉孔加工面'
const type = '沉孔类型'
const diameter = '沉孔直径 (mm)'
const depth = '沉孔深度 (mm)'
const major = '锥形沉孔大径 (mm)'
const angle = '锥形沉孔全角 (°)'

function edit(additionalGroups: FlangeHoleGroup[], parent: FlangeRecipe = base) {
  render(<FlangeEdit api={api} sessionId={sessionId} jobId={jobId}
    recipe={{ ...parent, additionalGroups }} initialGroupId="g2" />)
  click('修改孔组')
}

async function submit(additionalGroups: FlangeHoleGroup[]) {
  click('生成新版')
  await screen.findByRole('button', { name: '修改孔组' })
  const requestId: unknown = expect.any(String)
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({
    action: 'flange-revise', sessionId, jobId, requestId, holeCount: 4, additionalGroups,
  })
}

it('G2 通孔增加背面圆柱沉孔，校验通孔直径和共用厚度', async () => {
  edit([through])
  await choose(face, '背面加工')
  fill(diameter, '8')
  blocked('沉孔直径')
  fill(diameter, '16')
  fill(depth, '20')
  blocked('沉孔深度')
  fill(depth, '5')
  await submit([cylinder])
})

it('G2 圆柱改正面锥形沉孔，校验全角精度及穿透，按本组孔径计算锥深', async () => {
  edit([cylinder])
  expect(button('生成新版')).toHaveProperty('disabled', true)
  expect(screen.getByLabelText(depth)).toHaveProperty('value', '5')
  await choose(type, '锥形沉孔')
  await choose(face, '正面加工')
  expect(screen.queryByLabelText(depth)).toBeNull()
  expect(screen.getByLabelText(major)).toHaveProperty('value', '16')
  fill(angle, '180')
  blocked('全角')
  fill(angle, '90.000000001')
  blocked('8 位小数')
  fill(angle, '10')
  blocked('穿透')
  fill(angle, '90')
  expect(screen.getByText('计算深度 4 mm')).toBeDefined()
  await submit([cone])
})

it('G2 和 G7 切组保留未完成的锥角、圆柱深及未改组原注法', async () => {
  edit([cylinder, inner])
  fill(depth, '6')
  await choose(type, '锥形沉孔')
  fill(angle, '90.000000001')
  await choose('编辑孔组', 'G7')
  blocked('G2')
  expect(screen.getByLabelText(angle)).toHaveProperty('value', '90')
  await choose('编辑孔组', 'G2')
  expect(screen.getByLabelText(angle)).toHaveProperty('value', '90.000000001')
  await choose(type, '圆柱沉孔')
  expect(screen.getByLabelText(depth)).toHaveProperty('value', '6')
  await submit([{ ...through, counterbore: { ...counterbore, depth: 6 } }, inner])
})

it('主组和附加组分别显示本组计算深度，仅改 G2 大径', async () => {
  edit([cone, inner], { ...base, countersink: { ...countersink, diameter: 18 } })
  expect(screen.getByText('计算深度 4 mm')).toBeDefined()
  fill(major, '18')
  expect(screen.getByText('计算深度 5 mm')).toBeDefined()
  await choose('编辑孔组', '主孔组')
  expect(screen.getByText('计算深度 3 mm')).toBeDefined()
  await choose('编辑孔组', 'G7')
  expect(screen.getByText('计算深度 2 mm')).toBeDefined()
  await submit([{ ...through, countersink: { ...countersink, diameter: 18 } }, inner])
})

it('锥形沉孔改盲孔只提交盲孔参数', async () => {
  edit([cone])
  await choose('孔组类型', '盲孔')
  expect(screen.getByText('改为盲孔将取消原沉孔。')).toBeDefined()
  expect(screen.queryByRole('combobox', { name: face })).toBeNull()
  await choose('盲孔加工面', '背面加工')
  fill('盲孔圆柱深 (mm)', '8')
  await choose('孔底形式', '平底')
  await submit([{ ...through, blindHole: { face: 'back', depth: 8, tipDepth: 0 } }])
})

it('移除附加组圆柱沉孔时保留其他组锥形沉孔', async () => {
  edit([cylinder, inner])
  await choose(face, '无沉孔')
  expect(screen.queryByLabelText(diameter)).toBeNull()
  await submit([through, inner])
})

it('G2 仅修改锥形沉孔全角可提交，还原角度后禁用生成', async () => {
  edit([cone])
  fill(angle, '60')
  expect(button('生成新版')).toHaveProperty('disabled', false)
  fill(angle, '90')
  expect(button('生成新版')).toHaveProperty('disabled', true)
  fill(angle, '120')
  await submit([{ ...through, countersink: { ...countersink, angleDegrees: 120 } }])
})

it('G2 盲孔改圆柱沉孔清除旧盲孔字段', async () => {
  edit([{ ...through, blindHole: { face: 'back', depth: 8, tipDepth: 2 } }])
  await choose('孔组类型', '通孔')
  await choose(face, '背面加工')
  fill(diameter, '16')
  fill(depth, '5')
  await submit([cylinder])
})

it('新增组从空白通孔开始，主组锥形沉孔参数独立', async () => {
  edit([], { ...base, countersink: { ...countersink, diameter: 18 } })
  click('添加孔组')
  expect(screen.getByRole('combobox', { name: face }).textContent).toContain('无沉孔')
  await choose(face, '背面加工')
  expect(screen.getByLabelText(diameter)).toHaveProperty('value', '')
  expect(screen.getByLabelText(depth)).toHaveProperty('value', '')
  await choose(type, '锥形沉孔')
  expect(screen.getByLabelText(angle)).toHaveProperty('value', '')
})

it('附加组沉孔外缘与主组相交时拦截生成', () => {
  edit([cylinder])
  fill('分度圆直径 (mm)', '136')
  blocked('重叠')
})
