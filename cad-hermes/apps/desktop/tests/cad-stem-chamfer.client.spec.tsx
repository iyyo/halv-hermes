// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { StemRecipe } from '../src/cad-stem-model.ts'
import { StemEdit } from '../src/client/cad-stem-edit.tsx'
import { stemDelta } from '../src/client/cad-stem-delta.ts'
import { blocked, choose, fill } from './cad-flange-group-controls.fixture.ts'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const left = { length: 50, diameter: 30 }
const guide = { length: 90, diameter: 40 }
const right = { length: 40, diameter: 24 }
const chamfer = { size: 1, angleDegrees: 45, original: 'C1' } as const
const roughness = { parameter: 'Ra', value: 0.8, unit: 'μm', removal: 'required' } as const
const size = '倒角尺寸 (mm)'
const option = '外圆倒角（45°）'
const original = '原注法（可选）'

function open(jobId: string, segments: StemRecipe['segments']) {
  render(<StemEdit api={{ cadDrawing }} sessionId="stem" jobId={jobId} recipe={{ units: 'mm', segments }} busy={false} />)
  click('轴段与公差')
}

async function submit(jobId: string, changes: object) {
  click('生成新版')
  await screen.findByRole('button', { name: '轴段与公差' })
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({
    action: 'stem-revise', sessionId: 'stem', jobId, requestId: expect.any(String), ...changes,
  })
}

it('左端新增倒角，缺值、精度和边界错误时禁止提交', async () => {
  open('add', [left, guide, right])
  await choose('轴段特征', option)
  blocked('请填写倒角尺寸')
  fill(size, '1.0001')
  blocked('整微米')
  fill(size, '15')
  blocked('轴段半径')
  expect(screen.queryByRole('img')).toBeNull()
  fill(size, '1')
  fireEvent.change(screen.getByLabelText(original), { target: { value: 'C1' } })
  expect(screen.getByRole('img', { name: '左端外圆倒角剖面预览' }).querySelector('[data-layer="HATCH"]')).toBeTruthy()
  await submit('add', { index: 0, ...left, chamfer })
})

it('切段后保留倒角草稿，合并时按轴段顺序提交', async () => {
  open('draft', [{ ...left, chamfer }, guide, right])
  fill(size, '2')
  await choose('选择轴段', '轴段 2 · 原 Ø40')
  expect(screen.queryByLabelText(size)).toBeNull()
  fill('段长 (mm)', '95')
  await choose('选择轴段', '轴段 1 · 原 Ø30')
  expect(screen.getByLabelText(size)).toHaveProperty('value', '2')
  fireEvent.click(screen.getByRole('checkbox', { name: '合并生成' }))
  await submit('draft', { edits: [
    { index: 0, ...left, chamfer: { ...chamfer, size: 2 } },
    { index: 1, ...guide, length: 95 },
  ] })
})

it('右端更新倒角保留原注法，与段长一起提交，预览跟随尺寸变化', async () => {
  open('change', [left, guide, { ...right, chamfer }])
  await choose('选择轴段', '轴段 3 · 原 Ø24')
  expect(screen.getByText('原外圆倒角 1×45°')).toBeDefined()
  expect(screen.getByLabelText(original)).toHaveProperty('readOnly', true)
  expect(button('生成新版')).toHaveProperty('disabled', true)
  const section = () => screen.getByRole('img', { name: '右端外圆倒角剖面预览' })
    .querySelector('[data-layer="SECTION"]')?.getAttribute('points')
  const before = section()
  expect(before).toBeTruthy()
  fill(size, '2')
  expect(section()).not.toBe(before)
  fill('段长 (mm)', '2')
  blocked('所在段长')
  fill('段长 (mm)', '45.001')
  expect(screen.getByText(/总长 185.001 mm/u)).toBeDefined()
  await submit('change', { index: 2, diameter: 24, length: 45.001, chamfer: { ...chamfer, size: 2 } })
})

it('单改长度省略原倒角和粗糙度', async () => {
  open('inherit', [{ ...left, chamfer, roughness }, guide, right])
  fill('段长 (mm)', '55')
  await submit('inherit', { index: 0, length: 55, diameter: 30 })
})

it('移除倒角只提交 null，保留粗糙度', async () => {
  open('remove', [{ ...left, chamfer, roughness }, guide, right])
  await choose('轴段特征', '移除特征')
  expect(screen.queryByRole('img')).toBeNull()
  await submit('remove', { index: 0, ...left, chamfer: null })
})

it('替换原方头时同一请求显式清除旧特征', async () => {
  open('replace', [{ ...left, square: { side: 14, length: 18, angleDegrees: 0 } }, guide, right])
  await choose('轴段特征', option)
  fill(size, '1.5')
  await submit('replace', { index: 0, ...left, square: null, chamfer: { size: 1.5, angleDegrees: 45 } })
})

it('摘要标明端别和新旧注法，仅列直接父版的改动', () => {
  const first: StemRecipe = { units: 'mm', segments: [left, guide, right] }
  const second: StemRecipe = { units: 'mm', segments: [{ ...left, chamfer }, guide, right] }
  const third: StemRecipe = { units: 'mm', segments: [
    { ...left, chamfer: { ...chamfer, size: 2 } }, guide, { ...right, chamfer: { size: 1.5, angleDegrees: 45 } },
  ] }
  expect(stemDelta(first, second)).toEqual(['轴段 1 · 新增左端外圆倒角 1×45°', '轴段 1 · 新增原注法 “C1”'])
  expect(stemDelta(second, third)).toEqual(['轴段 1 · 左端外圆倒角 1×45° → 2×45°', '轴段 3 · 新增右端外圆倒角 1.5×45°'])
  expect(stemDelta(second, first)).toEqual(['轴段 1 · 移除左端外圆倒角 1×45°', '轴段 1 · 移除原注法 “C1”'])
})
