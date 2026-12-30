// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { stemRecipe } from '../src/cad-stem-model.ts'
import { StemEdit } from '../src/client/cad-stem-edit.tsx'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const field = '轴公差代号'
const needsAnimate = !('animate' in Element.prototype)

beforeEach(() => {
  if (needsAnimate) Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: () => ({
    cancel: vi.fn(), finish: vi.fn(), finished: Promise.resolve(), playState: 'finished', onfinish: null,
  }) })
})
afterEach(() => {
  if (needsAnimate) Reflect.deleteProperty(Element.prototype, 'animate')
})

function open(jobId: string, designation?: string) {
  const recipe = stemRecipe.parse({ units: 'mm', segments: [
    { length: 90, diameter: 40, designation }, { length: 50, diameter: 24 },
  ] })
  render(<StemEdit api={{ cadDrawing }} sessionId="fit" jobId={jobId} recipe={recipe} busy={false} />)
  click('轴段与公差')
}

function fill(value: string, name = field) {
  fireEvent.change(screen.getByLabelText(name), { target: { value } })
}

async function submit(jobId: string, changes: object) {
  click('生成新版')
  await screen.findByRole('button', { name: '轴段与公差' })
  const requestId: unknown = expect.any(String)
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({
    action: 'stem-revise', sessionId: 'fit', jobId, requestId,
    index: 0, length: 90, diameter: 40, ...changes,
  })
}

async function selectSegment(name: RegExp) {
  const trigger = screen.getByRole('combobox', { name: '选择轴段' })
  act(() => { trigger.focus() })
  fireEvent.click(trigger)
  const option = await screen.findByRole('option', { name })
  fireEvent.pointerEnter(option, { pointerType: 'mouse' })
  fireEvent.pointerDown(option, { pointerType: 'mouse', button: 0 })
  fireEvent.click(option, { detail: 1 })
  await waitFor(() => {
    expect(trigger.textContent).toMatch(name)
    expect(screen.queryByRole('listbox')).toBeNull()
  })
}

it('新增代号按当前轴径预览样例极限，提交时去除首尾空白', async () => {
  open('add')
  expect(screen.getByLabelText(field)).toHaveProperty('placeholder', '选填，如 k6')
  fill('   ')
  expect(button('生成新版')).toHaveProperty('disabled', true)
  fill(' k6 ')
  expect(screen.getByText(/40\.002～40\.018 mm/u)).toBeDefined()
  fill('42', '轴径 (mm)')
  expect(screen.getByText(/42\.002～42\.018 mm/u)).toBeDefined()
  await submit('add', { diameter: 42, designation: 'k6' })
})

it('新代号拒绝孔代号和错误格式，合法但无表项时提示待核', async () => {
  open('change', 'k6')
  for (const value of ['H7', 'k', 'abc6', 'k123', 'h 6', '6g']) {
    fill(value)
    expect(screen.getByRole('alert').textContent).toContain('1～2 个小写英文字母加 1～2 位数字')
    expect(button('生成新版')).toHaveProperty('disabled', true)
    expect(screen.queryByText(/40\.002～40\.018/u)).toBeNull()
  }
  fill('js12')
  expect(screen.getByText(/Ø40 js12 的公差待核，极限尺寸留空/u)).toBeDefined()
  await submit('change', { designation: 'js12' })
})

it('清空原代号提示移除，恢复原值撤销，空白提交 null', async () => {
  open('clear', 'k6')
  fill('')
  expect(screen.getByText(/将移除原轴公差代号 k6/u)).toBeDefined()
  expect(screen.queryByText(/40\.002～40\.018/u)).toBeNull()
  fill(' k6 ')
  expect(screen.queryByText(/将移除/u)).toBeNull()
  expect(button('生成新版')).toHaveProperty('disabled', true)
  fill('   ')
  await submit('clear', { designation: null })
})

it('旧代号沿用时可单改长度，提交省略代号', async () => {
  open('legacy', 'H7')
  expect(screen.getByLabelText(field)).toHaveProperty('value', 'H7')
  fill('h6')
  fill('H7')
  fill('91', '段长 (mm)')
  await submit('legacy', { length: 91 })
})

it('切段保留各段代号草稿，取消仅撤销当前段', async () => {
  open('switch', 'k6')
  fill('h6')
  await selectSegment(/轴段 2/u)
  expect(screen.getByLabelText(field)).toHaveProperty('value', '')
  fill('g7')
  await selectSegment(/轴段 1/u)
  expect(screen.getByLabelText(field)).toHaveProperty('value', 'h6')
  click('取消')
  click('轴段与公差')
  expect(screen.getByLabelText(field)).toHaveProperty('value', 'g7')
  await selectSegment(/轴段 1/u)
  expect(screen.getByLabelText(field)).toHaveProperty('value', 'k6')
  expect(button('生成新版')).toHaveProperty('disabled', true)
  expect(cadDrawing).not.toHaveBeenCalled()
})
