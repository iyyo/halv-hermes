// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { StemRecipe } from '../src/cad-stem-model.ts'
import { StemEdit } from '../src/client/cad-stem-edit.tsx'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const sessionId = 'stem-batch'
const square = { side: 14, length: 18, angleDegrees: 0, original: '□14' }
const recipe: StemRecipe = { units: 'mm', segments: [
  { length: 50, diameter: 30, square },
  { length: 90, diameter: 40, designation: 'k6' },
  { length: 40, diameter: 24 },
] }
const request = { action: 'stem-revise', sessionId, requestId: expect.any(String) as unknown }
const merge = { name: '合并生成' }
const lengthField = '段长 (mm)'
const needsAnimate = !('animate' in Element.prototype)

beforeEach(() => {
  if (needsAnimate) Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: () => ({
    cancel: vi.fn(), finish: vi.fn(), finished: Promise.resolve(), playState: 'finished', onfinish: null,
  }) })
})

afterEach(() => {
  if (needsAnimate) Reflect.deleteProperty(Element.prototype, 'animate')
})

function open(jobId: string) {
  render(<StemEdit api={{ cadDrawing }} sessionId={sessionId} jobId={jobId} recipe={recipe} busy={false} />)
  click('轴段与公差')
}

function fill(name: string, value: string) {
  fireEvent.change(screen.getByLabelText(name), { target: { value } })
}

async function choose(name: string, option: string | RegExp) {
  const trigger = screen.getByRole('combobox', { name })
  act(() => { trigger.focus() })
  fireEvent.click(trigger)
  const target = await screen.findByRole('option', { name: option })
  fireEvent.pointerDown(target, { pointerType: 'mouse', button: 0 })
  fireEvent.click(target, { detail: 1 })
  await waitFor(() => { expect(trigger.getAttribute('aria-expanded')).toBe('false') })
}

function toggleMerge() {
  fireEvent.click(screen.getByRole('checkbox', merge))
}

async function submit() {
  click('生成新版')
  await screen.findByRole('button', { name: '轴段与公差' })
}

it('逆序编辑后合并预览整轴，按轴段排序提交，失败同号重试，成功清空两段和基准草稿', async () => {
  const pending = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ jobId: 'merged' })
  open('batch-retry')
  fill(lengthField, '95.001')
  fill('轴公差代号', '')
  expect(screen.queryByRole('checkbox', merge)).toBeNull()
  await choose('选择轴段', /轴段 1/u)
  fill(lengthField, '55.002')
  fill('方头对边 (mm)', '15')
  expect(screen.getByRole('checkbox', merge)).toHaveProperty('checked', false)
  expect(screen.getByText(/总长 185.002 mm/u)).toBeDefined()
  toggleMerge()
  expect(screen.getByText(/总长 190.003 mm/u)).toBeDefined()
  await choose('测量基准', '轴肩 2')
  expect(screen.getByText('距左端 150.003 mm')).toBeDefined()
  click('生成新版')
  expect(button('生成中…')).toHaveProperty('disabled', true)
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({
    ...request, jobId: 'batch-retry', datums: { measurement: 'shoulder-2' },
    edits: [
      { index: 0, length: 55.002, diameter: 30, square: { ...square, side: 15 } },
      { index: 1, length: 95.001, diameter: 40, designation: null },
    ],
  })
  await act(async () => { pending.reject(new Error('offline')) })
  expect(screen.getByRole('alert')).toBeDefined()
  expect(screen.getByRole('checkbox', merge)).toHaveProperty('checked', true)
  await submit()
  expect(cadDrawing).toHaveBeenCalledTimes(2)
  expect(cadDrawing.mock.calls[1]).toStrictEqual(cadDrawing.mock.calls[0])
  click('轴段与公差')
  expect(screen.queryByRole('checkbox', merge)).toBeNull()
  expect(screen.getByLabelText(lengthField)).toHaveProperty('value', '90')
  expect(screen.getByLabelText('轴公差代号')).toHaveProperty('value', 'k6')
  expect(screen.getByRole('combobox', { name: '测量基准' }).textContent).toContain('未指定')
  await choose('选择轴段', /轴段 1/u)
  expect(screen.getByLabelText(lengthField)).toHaveProperty('value', '50')
  expect(screen.getByLabelText('方头对边 (mm)')).toHaveProperty('value', '14')
  expect(button('生成新版')).toHaveProperty('disabled', true)
})

it('合并时拦截其他段的无效方头，跳转修正后联动预览并提交', async () => {
  open('batch-invalid')
  await choose('选择轴段', /轴段 1/u)
  fill('方头对边 (mm)', '22')
  await choose('选择轴段', /轴段 2/u)
  fill(lengthField, '100')
  expect(button('生成新版')).toHaveProperty('disabled', false)
  toggleMerge()
  expect(button('生成新版')).toHaveProperty('disabled', true)
  click('前往轴段 1')
  expect(cadDrawing).not.toHaveBeenCalled()
  expect(screen.getByLabelText('方头对边 (mm)')).toHaveProperty('value', '22')
  fill('方头对边 (mm)', '16')
  expect(screen.getByText(/总长 190 mm/u)).toBeDefined()
  await submit()
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({
    ...request, jobId: 'batch-invalid', edits: [
      { index: 0, length: 50, diameter: 30, square: { ...square, side: 16 } },
      { index: 1, length: 100, diameter: 40 },
    ],
  })
})

it('默认仅生成当前段，保留另一段的段长和配合草稿', async () => {
  open('batch-single')
  fill(lengthField, '100')
  fill('轴公差代号', 'h7')
  await choose('选择轴段', /轴段 1/u)
  fill(lengthField, '60')
  expect(screen.getByRole('checkbox', merge)).toHaveProperty('checked', false)
  await submit()
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({
    ...request, jobId: 'batch-single', index: 0, length: 60, diameter: 30,
  })
  click('轴段与公差')
  expect(screen.getByLabelText(lengthField)).toHaveProperty('value', '100')
  expect(screen.getByLabelText('轴公差代号')).toHaveProperty('value', 'h7')
  expect(screen.queryByRole('checkbox', merge)).toBeNull()
  await submit()
  expect(cadDrawing).toHaveBeenLastCalledWith({
    ...request, jobId: 'batch-single', index: 1, length: 100, diameter: 40, designation: 'h7',
  })
})
