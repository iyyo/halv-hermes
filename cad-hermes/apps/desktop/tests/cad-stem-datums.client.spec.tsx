// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { StemRecipe } from '../src/cad-stem-model.ts'
import { StemEdit } from '../src/client/cad-stem-edit.tsx'
import { StemChanges } from '../src/client/cad-stem-changes.tsx'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const api = { cadDrawing }
const original: StemRecipe = { units: 'mm', segments: [
  { length: 50, diameter: 30 }, { length: 90, diameter: 40, designation: 'k6' }, { length: 40, diameter: 24 },
] }
const datums = { design: 'left', measurement: 'shoulder-2', assembly: 'right' }
const saved = { ...original, datums }
const needsAnimate = !('animate' in Element.prototype)
beforeEach(() => {
  if (needsAnimate) Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: () => ({
    cancel: vi.fn(), finish: vi.fn(), finished: Promise.resolve(), playState: 'finished', onfinish: null,
  }) })
})
afterEach(() => {
  if (needsAnimate) Reflect.deleteProperty(Element.prototype, 'animate')
})

function editor(jobId: string, recipe: StemRecipe = original, sessionId = 'shaft') {
  return <StemEdit key={jobId} api={api} sessionId={sessionId} jobId={jobId} recipe={recipe} busy={false} />
}

function picker(name: string) {
  return screen.getByRole('combobox', { name })
}

async function choose(name: string, option: string | RegExp) {
  const trigger = picker(name)
  act(() => { trigger.focus() })
  fireEvent.click(trigger)
  const target = await screen.findByRole('option', { name: option })
  expect(screen.queryByRole('option', { name: '轴肩 3' })).toBeNull()
  fireEvent.pointerDown(target, { pointerType: 'mouse', button: 0 })
  fireEvent.click(target, { detail: 1 })
  await waitFor(() => { expect(trigger.getAttribute('aria-expanded')).toBe('false') })
}

async function submit(jobId: string, patch: object) {
  click('生成新版')
  await screen.findByRole('button', { name: '轴段与公差' })
  const requestId: unknown = expect.any(String)
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({
    action: 'stem-revise', sessionId: 'shaft', jobId, requestId, index: 1, length: 90, diameter: 40, ...patch,
  })
}

it('整轴基准跨轴段共享，单独设置后可以生成新版', async () => {
  render(editor('add'))
  click('轴段与公差')
  expect(picker('设计基准').textContent).toContain('未指定')
  expect(button('生成新版')).toHaveProperty('disabled', true)
  await choose('设计基准', '左端面')
  await choose('测量基准', '轴肩 2')
  await choose('装配基准', '右端面')
  await choose('选择轴段', /轴段 1/u)
  expect(picker('测量基准').textContent).toContain('轴肩 2')
  expect(screen.getByText('距左端 0 mm')).toBeDefined()
  expect(screen.getByText('距左端 140 mm')).toBeDefined()
  expect(screen.getByText('距左端 180 mm')).toBeDefined()
  await submit('add', { index: 0, length: 50, diameter: 30, datums })
})

it('修改段长实时更新下游坐标，未改基准从请求中省略', async () => {
  render(editor('inherit', saved))
  click('轴段与公差')
  await choose('测量基准', '轴肩 1')
  expect(screen.getByText('距左端 50 mm')).toBeDefined()
  await choose('测量基准', '轴肩 2')
  expect(button('生成新版')).toHaveProperty('disabled', true)
  fireEvent.change(screen.getByLabelText('段长 (mm)'), { target: { value: '90.125' } })
  expect(screen.getByText('距左端 140.125 mm')).toBeDefined()
  expect(screen.getByText('距左端 180.125 mm')).toBeDefined()
  await submit('inherit', { length: 90.125 })
  expect(cadDrawing.mock.calls[0]?.[0]).not.toHaveProperty('datums')
})

it('删除单项时完整替换，删除最后一项提交 null，关闭保留，取消还原', async () => {
  const view = render(editor('replace', saved))
  click('轴段与公差')
  await choose('设计基准', '未指定')
  await submit('replace', { datums: { measurement: 'shoulder-2', assembly: 'right' } })
  cadDrawing.mockClear()
  view.rerender(editor('clear', { ...original, datums: { design: 'right' } }))
  click('轴段与公差')
  await choose('设计基准', '未指定')
  click('关闭轴段编辑')
  click('轴段与公差')
  expect(picker('设计基准').textContent).toContain('未指定')
  click('取消')
  click('轴段与公差')
  expect(picker('设计基准').textContent).toContain('右端面')
  await choose('设计基准', '未指定')
  await submit('clear', { datums: null })
})

it('失败后按会话和图纸隔离基准草稿，重试沿用请求编号', async () => {
  const view = render(editor('retry'))
  click('轴段与公差')
  await choose('设计基准', '轴肩 1')
  cadDrawing.mockRejectedValueOnce(new Error('failed'))
  click('生成新版')
  await screen.findByRole('alert')
  for (const other of [editor('retry', original, 'elsewhere'), editor('other')]) {
    view.rerender(other)
    click('轴段与公差')
    expect(picker('设计基准').textContent).toContain('未指定')
    click('取消')
  }
  view.rerender(editor('retry'))
  expect(picker('设计基准').textContent).toContain('轴肩 1')
  click('生成新版')
  await screen.findByRole('button', { name: '轴段与公差' })
  expect(cadDrawing).toHaveBeenCalledTimes(2)
  expect(cadDrawing.mock.calls[1]).toEqual(cadDrawing.mock.calls[0])
})

it('版本差异同时呈现基准变更、清除以及段长导致的坐标变化', () => {
  const recipe = { ...saved, datums: { design: 'shoulder-1', measurement: 'shoulder-2' },
    segments: saved.segments.map((segment, i) => i === 1 ? { ...segment, length: 95 } : segment) }
  const parent = { jobId: 'base', summary: '阀杆', hasPdf: true, stem: { drawingId: 'base', recipe: saved } }
  render(<StemChanges current={{ drawingId: 'base', parentId: 'base', recipe }} versions={[parent]} />)
  expect(screen.getByText('设计基准 · 左端面 · 距左端 0 mm → 轴肩 1 · 距左端 50 mm')).toBeDefined()
  expect(screen.getByText('测量基准 · 轴肩 2 · 距左端 140 mm → 轴肩 2 · 距左端 145 mm')).toBeDefined()
  expect(screen.getByText('装配基准 · 右端面 · 距左端 180 mm → 未指定')).toBeDefined()
})
