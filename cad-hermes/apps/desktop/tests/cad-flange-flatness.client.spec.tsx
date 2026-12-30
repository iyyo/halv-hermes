// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { FlangeHoleGroup, FlangeRecipe } from '../src/cad-flange.ts'
import { FlangeChanges } from '../src/client/cad-flange-changes.tsx'
import { FlangeEdit } from '../src/client/cad-flange-edit.tsx'
import { FlangeWorkspace } from '../src/client/cad-flange-workspace.tsx'
import { blocked, choose, fill } from './cad-flange-group-controls.fixture.ts'
import { button, click, first, jobId, recipe, ticketId, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const props = { api: { cadDrawing }, sessionId: 'flatness', jobId }
const requestId: unknown = expect.any(String)
const request = { action: 'flange-revise', sessionId: props.sessionId, jobId, holeCount: 4, requestId }
const face = '平面度受控面'
const tolerance = '平面度公差 (mm)'
const thickness = '基体净厚 (mm)'
const source = '平面度原注法'
const front = { face: 'front' as const, tolerance: 0.02 }
const back = { face: 'back' as const, tolerance: 0.035, original: '背面平面度 0.035' }
const base = { ...recipe, thickness: 20 }
const g2: FlangeHoleGroup = {
  id: 'g2', holeCount: 6, holeDiameter: 8, pitchDiameter: 110, startAngleDegrees: 30, direction: 'clockwise',
  blindHole: { face: 'back', depth: 8, tipDepth: 2 },
}
const multi = { ...base, boreDiameter: 60, holeDiameter: 12, pitchDiameter: 160, additionalGroups: [g2] }

function edit(part: FlangeRecipe) {
  const view = render(<FlangeEdit {...props} recipe={part} />)
  click('修改孔组')
  return view
}

function original(value: string) {
  fireEvent.change(screen.getByLabelText(source), { target: { value } })
}

async function submit(changes: object) {
  click('生成新版')
  await screen.findByRole('button', { name: '修改孔组' })
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({ ...request, ...changes })
}

it('旧端视图须明确基体面和净厚，空公差、越界及转换时可能丢失的精度都拦截', async () => {
  edit(recipe)
  expect(screen.getByRole('combobox', { name: face }).textContent).toContain('无平面度')
  expect(screen.queryByLabelText(tolerance)).toBeNull()
  await choose(face, '基体正面')
  blocked('基体净厚')
  fill(thickness, '20')
  blocked('请填写平面度公差')
  for (const value of ['0', '-0.01', '1000001']) {
    fill(tolerance, value)
    blocked('平面度公差')
  }
  for (const value of ['1e-7', '0.0000001', '0.0200000000000000001']) {
    fill(tolerance, value)
    blocked('6 位小数')
  }
  fill(tolerance, '0.02')
  original('字'.repeat(257))
  blocked('256')
  original('  正面平面度 0.02  ')
  await submit({ thickness: 20, flatness: { ...front, original: '正面平面度 0.02' } })
})

it('背面平面度支持公差边界，原注法全空时省略', async () => {
  edit(base)
  await choose(face, '基体背面')
  fill(tolerance, '1000000')
  expect(button('生成新版')).toHaveProperty('disabled', false)
  fill(tolerance, '1e-6')
  original('   ')
  await submit({ flatness: { face: 'back', tolerance: 0.000001 } })
})

it('更改受控面和公差时保留原注法，失败后按同一请求重试', async () => {
  const pending = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(pending.promise)
  const view = edit({ ...base, flatness: back })
  expect(screen.getByLabelText(source)).toHaveProperty('readOnly', true)
  expect(screen.getByLabelText(source)).toHaveProperty('value', back.original)
  await choose(face, '基体正面')
  fill(tolerance, '0.02')
  click('生成新版')
  expect(screen.getByLabelText(tolerance)).toHaveProperty('disabled', true)
  expect(screen.getByRole('combobox', { name: face })).toHaveProperty('disabled', true)
  view.rerender(<FlangeEdit {...props} jobId={ticketId} recipe={recipe} />)
  click('修改孔组')
  expect(screen.queryByLabelText(tolerance)).toBeNull()
  await act(async () => { pending.reject(new Error('改图失败')) })
  expect(screen.queryByRole('alert')).toBeNull()
  view.rerender(<FlangeEdit {...props} recipe={{ ...base, flatness: back }} />)
  expect(screen.getByRole('alert').textContent).toBe('改图失败')
  expect(screen.getByLabelText(tolerance)).toHaveProperty('value', '0.02')
  click('生成新版')
  await screen.findByRole('button', { name: '修改孔组' })
  expect(cadDrawing.mock.calls[0]?.[0]).toEqual({ ...request, flatness: { ...front, original: back.original } })
  expect(cadDrawing.mock.calls[1]).toEqual(cadDrawing.mock.calls[0])
})

it('附加组与主组共用一份平面度，清空公差仍拦截，明确选无才删除', async () => {
  edit({ ...multi, flatness: front })
  await choose('编辑孔组', 'G2')
  fill(thickness, '')
  blocked('基体净厚')
  fill(thickness, '20')
  fill(tolerance, '')
  blocked('平面度公差')
  await choose('编辑孔组', '主孔组')
  blocked('平面度公差')
  await choose(face, '无平面度')
  expect(screen.queryByLabelText(tolerance)).toBeNull()
  await submit({ flatness: null, additionalGroups: [g2] })
})

it('切面后取消恢复原图，仅改凸台高度时省略平面度', async () => {
  const raisedFace = { face: 'front' as const, diameter: 125, height: 4 }
  edit({ ...base, flatness: front, raisedFace })
  await choose(face, '基体背面')
  expect(button('生成新版')).toHaveProperty('disabled', false)
  click('取消')
  click('修改孔组')
  expect(screen.getByRole('combobox', { name: face }).textContent).toContain('基体正面')
  fill(tolerance, '0.020000')
  expect(button('生成新版')).toHaveProperty('disabled', true)
  fill('凸台高度 (mm)', '5')
  await submit({ raisedFace: { ...raisedFace, height: 5 } })
})

it('从附加孔查看整件参数和图版对比，改版直接编辑当前基体面', async () => {
  const parent = { ...first, flange: { drawingId: jobId, recipe: { ...multi, flatness: front } } }
  const child = { ...first, jobId: ticketId, flange: { drawingId: jobId, parentId: jobId, recipe: { ...multi, flatness: back } } }
  cadDrawing.mockResolvedValue({ drawingId: ticketId, rating: null })
  render(<FlangeWorkspace {...props} initial={child} versions={[parent, child]} />)
  click('查看图纸')
  fireEvent.click(await screen.findByRole('button', { name: 'G2 盲孔 2' }))
  expect(screen.getByText('基体背面平面度').nextElementSibling?.textContent).toBe('0.035 mm')
  expect(screen.getByText(source).nextElementSibling?.textContent).toBe(back.original)
  click('对比原版')
  expect(screen.getByText('平面度 基体正面 0.02 mm → 基体背面 0.035 mm')).toBeDefined()
  click('修改孔组')
  expect(screen.getByRole('combobox', { name: '编辑孔组' }).textContent).toContain('G2')
  expect(screen.getByLabelText(tolerance)).toHaveProperty('value', '0.035')
})

it('新增、删除、改值和补录原注法单列差异，旧版之间无平面度行', () => {
  const part = { ...base, flatness: front }
  const diff = (before: FlangeRecipe, after: FlangeRecipe) =>
    <FlangeChanges before={before} after={after} added={0} removed={0} />
  const view = render(diff(recipe, part))
  expect(screen.getByText('基体净厚 未指定 → 20 mm')).toBeDefined()
  expect(screen.getByText('平面度 无 → 基体正面 0.02 mm')).toBeDefined()
  view.rerender(diff(part, base))
  expect(screen.getByText('平面度 基体正面 0.02 mm → 无')).toBeDefined()
  view.rerender(diff(part, { ...base, flatness: { ...front, tolerance: 0.04 } }))
  expect(screen.getByText('平面度 基体正面 0.02 mm → 基体正面 0.04 mm')).toBeDefined()
  view.rerender(diff(part, { ...base, flatness: { ...front, original: '按图' } }))
  expect(screen.getByRole('status').textContent).toBe('平面度原注法 无 → 按图')
  view.rerender(diff(recipe, base))
  expect(screen.queryByText(/平面度/u)).toBeNull()
})
