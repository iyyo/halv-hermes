// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { FlangeHoleGroup, FlangeRecipe } from '../src/cad-flange.ts'
import { FlangeEdit } from '../src/client/cad-flange-edit.tsx'
import { blocked, choose, fill } from './cad-flange-group-controls.fixture.ts'
import { button, click, jobId, recipe, ticketId, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const props = { api: { cadDrawing }, jobId, sessionId: 'position' }
const group = '位置度受控孔组'
const tolerance = '位置度公差带直径 (mm)'
const source = '位置度原注法'
const front = { label: 'A', feature: 'front' as const }
const bore = { label: 'B', feature: 'boreAxis' as const }
const position = { groupId: 'g1', tolerance: 0.1, datums: [front, bore] }
const g7: FlangeHoleGroup = {
  id: 'g7', holeCount: 1, holeDiameter: 8, pitchDiameter: 110, startAngleDegrees: 30, direction: 'clockwise',
}
const base = { ...recipe, boreDiameter: 60, thickness: 24, additionalGroups: [g7] }

function edit(part: FlangeRecipe) {
  const view = render(<FlangeEdit {...props} recipe={part} />)
  click('修改孔组')
  return view
}

function input(name: string, value: string) {
  fireEvent.change(screen.getByLabelText(name), { target: { value } })
}

async function submit(changes: object) {
  click('生成新版')
  await screen.findByRole('button', { name: '修改孔组' })
  const requestId: unknown = expect.any(String)
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({
    action: 'flange-revise', sessionId: props.sessionId, jobId, holeCount: 4, requestId, ...changes,
  })
}

it('旧图明示受控组、净厚、基准代号与特征后才能提交，保留原文', async () => {
  edit(recipe)
  expect(screen.getByRole('combobox', { name: group }).textContent).toContain('无位置度')
  await choose(group, 'G1')
  blocked('基体净厚')
  fill('基体净厚 (mm)', '24')
  blocked('位置度公差带直径')
  fill(tolerance, '0.1')
  blocked('基准代号')
  input('基准 1 代号', 'a')
  blocked('大写')
  input('基准 1 代号', 'A')
  blocked('基准特征')
  await choose('基准 1 特征', '基体正面')
  input(source, '  按原图  ')
  await submit({ thickness: 24, position: { ...position, datums: [front], original: '按原图' } })
})

it('第二格基准需要独立的代号，新增与原基准按输入顺序提交', async () => {
  edit({ ...recipe, thickness: 24, position: { ...position, datums: [front] } })
  click('添加基准')
  input('基准 2 代号', 'A')
  await choose('基准 2 特征', '内孔轴线')
  blocked('重复')
  input('基准 2 代号', 'B')
  await submit({ position })
})

it('限制位置度公差、原文长度并拦截转换丢精度', () => {
  edit({ ...base, position })
  for (const value of ['0', '-1', '1000001']) {
    fill(tolerance, value)
    blocked('位置度公差带直径')
  }
  for (const value of ['1e-7', '0.10000000000000000001']) {
    fill(tolerance, value)
    blocked('6 位小数')
    expect(screen.queryByText('放大预览')).toBeNull()
  }
  fill(tolerance, '0.1')
  input(source, '长'.repeat(257))
  blocked('256')
})

it('平面度与位置度共用图版，按稳定组号选定位孔，调整格序并核对实际预览', async () => {
  edit({ ...base, flatness: { face: 'front', tolerance: 0.02 }, position })
  click('添加基准')
  expect(screen.queryByText('添加基准')).toBeNull()
  input('基准 3 代号', 'CC')
  await choose('基准 3 特征', 'G7 定位孔轴线')
  click('上移基准 3')
  const check = (scope: ParentNode) => {
    const frame = scope.querySelector('[data-entity-id="position-dimension"]')
    expect(Array.from(frame!.querySelectorAll('text'), node => node.textContent)).toEqual(['Ø0.1', 'A', 'CC', 'B'])
    expect(scope.querySelector('[data-entity-id="flatness-dimension"]')).toBeTruthy()
    expect(scope.querySelector('[data-entity-id="position-datum-CC"]')?.getAttribute('data-target-id')).toBe('position-extension-CC')
    expect(scope.querySelector('[data-entity-id="g7-hole-dimension"]')).toBeTruthy()
    expect(scope.querySelectorAll('circle[data-feature-id="holes"][stroke-width="3"]')).toHaveLength(4)
  }
  check(document)
  click('放大预览')
  const preview = await screen.findByRole('dialog', { name: '改图预览' })
  check(preview)
  fireEvent.click(within(preview).getByRole('button', { name: '返回修改' }))
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  await choose('编辑孔组', 'G7')
  expect(document.querySelector('[data-entity-id="position-dimension"]')).toBeNull()
  fill('新孔数', '2')
  blocked('单孔通孔组')
  fill('新孔数', '1')
  await choose('编辑孔组', '主孔组')
  check(document)
  await submit({ additionalGroups: [g7], position: { ...position, datums: [
    front, { label: 'CC', feature: 'holeAxis', groupId: 'g7' }, bore,
  ] } })
})

it('切受控组不会把原基准改成别的孔，删除受控组后须明确移除位置度', async () => {
  const locating = { label: 'C', feature: 'holeAxis' as const, groupId: 'g7' }
  edit({ ...base, position: { ...position, datums: [front, locating] } })
  await choose(group, 'G7')
  blocked('独立')
  click('移除基准 2')
  expect(button('生成新版')).toHaveProperty('disabled', false)
  click('移除孔组')
  blocked('受控孔组')
  expect(screen.getByRole('combobox', { name: group }).textContent).toContain('G7')
  await choose(group, '无位置度')
  await submit({ position: null, additionalGroups: [] })
})

it('保留首版原文和改图失败的请求，切换图版后可按原请求重试', async () => {
  const original = '按图'
  const part = { ...base, position: { ...position, original } }
  const view = edit(part)
  expect(screen.getByLabelText(source)).toHaveProperty('readOnly', true)
  fill(tolerance, '1000000')
  expect(button('生成新版')).toHaveProperty('disabled', false)
  fill(tolerance, '1e-6')
  const request = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(request.promise)
  click('生成新版')
  expect(screen.getByLabelText(tolerance)).toHaveProperty('disabled', true)
  expect(button('上移基准 2')).toHaveProperty('disabled', true)
  view.rerender(<FlangeEdit {...props} jobId={ticketId} recipe={recipe} />)
  click('修改孔组')
  await act(async () => { request.reject(new Error('位置度改图失败')) })
  expect(screen.queryByLabelText(tolerance)).toBeNull()
  view.rerender(<FlangeEdit {...props} recipe={part} />)
  expect(screen.getByRole('alert').textContent).toContain('位置度改图失败')
  expect(screen.getByLabelText(tolerance)).toHaveProperty('value', '1e-6')
  click('生成新版')
  await screen.findByRole('button', { name: '修改孔组' })
  expect(cadDrawing.mock.calls[0]?.[0]).toMatchObject({ position: { ...position, original, tolerance: 0.000001 } })
  expect(cadDrawing.mock.calls[1]).toEqual(cadDrawing.mock.calls[0])
})

it('同类基准冲突阻止提交，取消后修改其他参数省略位置度', async () => {
  edit({ ...base, position })
  await choose('基准 2 特征', '基体背面')
  blocked('基体端面')
  click('取消')
  click('修改孔组')
  fill(tolerance, '0.1000')
  expect(button('生成新版')).toHaveProperty('disabled', true)
  fill('孔径 (mm)', '16')
  await submit({ holeDiameter: 16, additionalGroups: [g7] })
})

it('盲法兰隐藏内孔轴线，锥销孔既不能受控也不能作定位孔', async () => {
  const taperPin = { face: 'front', datum: 'small', ratio: 20, specification: '按图' } as const
  edit({ ...base, kind: 'blind', boreDiameter: 0, additionalGroups: [{ ...g7, taperPin }] })
  fireEvent.click(screen.getByRole('combobox', { name: group }))
  const groups = await screen.findByRole('listbox')
  expect(within(groups).queryByRole('option', { name: 'G7' })).toBeNull()
  fireEvent.keyDown(groups, { key: 'Escape' })
  await waitFor(() => { expect(screen.queryByRole('listbox')).toBeNull() })
  await choose(group, 'G1')
  fireEvent.click(screen.getByRole('combobox', { name: '基准 1 特征' }))
  const list = await screen.findByRole('listbox')
  expect(within(list).getByRole('option', { name: '外圆轴线' })).toBeDefined()
  expect(within(list).queryByRole('option', { name: '内孔轴线' })).toBeNull()
  expect(within(list).queryByRole('option', { name: 'G7 定位孔轴线' })).toBeNull()
})
