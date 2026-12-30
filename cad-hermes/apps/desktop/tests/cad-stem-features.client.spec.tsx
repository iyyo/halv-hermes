// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { StemRecipe } from '../src/cad-stem-model.ts'
import { StemEdit } from '../src/client/cad-stem-edit.tsx'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const props = { api: { cadDrawing }, sessionId: 'stem-session', busy: false }
const square = { side: 14, length: 18, angleDegrees: 0, original: '□14' }
const slot = { face: 'front' as const, width: 8, totalLength: 36, depth: 4, offset: 20 }
const thread = {
  kind: 'internal' as const, diameter: 8, pitch: 1.25, grade: '6H', hand: 'right' as const,
  length: 12, drillDiameter: 6.8, drillDepth: 16, tipDepth: 0,
}
const left = { length: 50, diameter: 30 }
const middle = { length: 90, diameter: 40, designation: 'k6' }
const right = { length: 40, diameter: 24 }
const sample: StemRecipe = { units: 'mm', segments: [{ ...left, square }, { ...middle, slot }, { ...right, thread }] }
const request = { action: 'stem-revise', sessionId: props.sessionId, requestId: expect.any(String) as unknown }
const needsAnimate = !('animate' in Element.prototype)
beforeEach(() => {
  if (needsAnimate) Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: () => ({
    cancel: vi.fn(), finish: vi.fn(), finished: Promise.resolve(), playState: 'finished', onfinish: null,
  }) })
})
afterEach(() => {
  if (needsAnimate) Reflect.deleteProperty(Element.prototype, 'animate')
})

function open(jobId: string, segments = sample.segments) {
  render(<StemEdit {...props} jobId={jobId} recipe={{ units: 'mm', segments }} />)
  click('轴段与公差')
}

function fill(name: string, value: string) {
  fireEvent.change(screen.getByLabelText(name), { target: { value } })
}

async function choose(name: string, option: string | RegExp) {
  fireEvent.click(screen.getByRole('combobox', { name }))
  const target = await screen.findByRole('option', { name: option })
  const popup = screen.getByRole('listbox')
  fireEvent.pointerDown(target, { pointerType: 'mouse', button: 0 })
  fireEvent.click(target, { detail: 1 })
  await waitFor(() => { expect(popup.isConnected).toBe(false) })
}

function blocked(reason: string) {
  expect(screen.getByRole('alert').textContent).toContain(reason)
  expect(button('生成新版')).toHaveProperty('disabled', true)
}

async function submit(changes: object) {
  click('生成新版')
  await screen.findByRole('button', { name: '轴段与公差' })
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({ ...request, ...changes })
}

it('Esc 和关闭按钮保留草稿，明确取消再丢弃本段修改', () => {
  const field = '粗糙度值 (μm)'
  const roughness = { parameter: 'Ra', value: 1.6, unit: 'μm', removal: 'required' } as const
  open('dismiss', [left, { ...middle, roughness }, right])
  fill(field, '6.3')
  fireEvent.keyDown(screen.getByLabelText(field), { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  click('轴段与公差')
  expect(screen.getByLabelText(field)).toHaveProperty('value', '6.3')
  click('关闭轴段编辑')
  click('轴段与公差')
  expect(screen.getByLabelText(field)).toHaveProperty('value', '6.3')
  click('取消')
  click('轴段与公差')
  expect(screen.getByLabelText(field)).toHaveProperty('value', '1.6')
  expect(cadDrawing).not.toHaveBeenCalled()
})

it('rechecks the existing slot, fit and total length without resending the three original operations', async () => {
  open('k6')
  expect(screen.getByText(/原正面键槽宽 8 mm/u)).toBeDefined()
  expect(screen.getByText(/40.002～40.018 mm/u)).toBeDefined()
  fill('段长 (mm)', '56')
  blocked('槽左边距')
  fill('段长 (mm)', '100')
  fill('轴径 (mm)', '42')
  expect(screen.getByText(/轴向位置 50～150 mm.*总长 190 mm/u)).toBeDefined()
  expect(screen.getByText(/42.002～42.018 mm/u)).toBeDefined()
  await submit({ jobId: 'k6', index: 1, length: 100, diameter: 42 })
})

it('only offers a front slot on a middle segment and checks the bottom corners', async () => {
  open('slot', [left, middle, right])
  fireEvent.click(screen.getByRole('combobox', { name: '轴段特征' }))
  const option = await screen.findByRole('option', { name: '正面轴向长圆键槽' })
  expect(screen.getAllByRole('option')).toHaveLength(2)
  fireEvent.pointerDown(option, { pointerType: 'mouse', button: 0 })
  fireEvent.click(option, { detail: 1 })
  await waitFor(() => { expect(option.isConnected).toBe(false) })
  fill('槽宽 (mm)', '8')
  fill('槽总长 (mm)', '36')
  fill('槽深 (mm)', '0.1')
  fill('槽左边距 (mm)', '20')
  blocked('槽底两角')
  fill('槽深 (mm)', '4')
  await submit({ jobId: 'slot', index: 1, length: 90, diameter: 40, slot })
})

it('requires explicit zero angle, allows fractional angles and preserves the original square callout', async () => {
  open('square', [left, right])
  await choose('轴段特征', '轴端铣方')
  fill('方头对边 (mm)', '22')
  fill('方头长度 (mm)', '18')
  blocked('方头转角')
  fill('方头转角 (°)', '90')
  blocked('小于 90')
  fill('方头转角 (°)', '0')
  blocked('对角线')
  fill('方头对边 (mm)', '14')
  fill('方头转角 (°)', '20.25')
  fill('原注法（可选）', square.original)
  await submit({ jobId: 'square', index: 0, ...left, square: { ...square, angleDegrees: 20.25 } })
})

it('requires every internal thread input and keeps a flat drill bottom distinct from an empty tip depth', async () => {
  open('thread', [left, { length: 90, diameter: 40 }, right])
  await choose('选择轴段', /轴段 3/u)
  await choose('轴段特征', '内螺纹')
  fill('螺纹公称直径 (mm)', '8')
  fill('螺距 (mm)', '1.25')
  blocked('旋向')
  await choose('螺纹旋向', '右旋')
  blocked('精度')
  fill('螺纹精度', '6H')
  fill('有效深度 (mm)', '12')
  fill('底孔直径 (mm)', '6.8')
  fill('底孔圆柱深度 (mm)', '16')
  blocked('钻尖深度')
  fill('钻尖深度 (mm)', '24')
  blocked('之和')
  fill('钻尖深度 (mm)', '0')
  expect(screen.getByText('内螺纹有效深度 12 mm · 钻孔总深 16 mm')).toBeDefined()
  await submit({ jobId: 'thread', index: 2, ...right, thread })
})

it('replaces a square with a left-hand external thread and explicitly removes the square', async () => {
  open('replace', [{ ...left, square }, right])
  await choose('轴段特征', '外螺纹')
  fill('螺纹公称直径 (mm)', '24')
  fill('螺距 (mm)', '2')
  await choose('螺纹旋向', '左旋')
  fill('螺纹精度', '6g')
  fill('有效长度 (mm)', '18')
  fill('外螺纹小径 (mm)', '26')
  blocked('轴径一致')
  fill('螺纹公称直径 (mm)', '30')
  expect(screen.getByText('外螺纹有效长度 18 mm')).toBeDefined()
  await submit({ jobId: 'replace', index: 0, ...left, square: null,
    thread: { kind: 'external', hand: 'left', grade: '6g', length: 18, pitch: 2, diameter: 30, rootDiameter: 26 } })
})

it('edits a thread in micrometres and retains the supplied notation and drill geometry', async () => {
  const original = { ...thread, original: 'M8×1.25-6H', tipDepth: 1.2 }
  open('depth', [{ ...left, thread: original }, right])
  fill('有效深度 (mm)', '12.0001')
  blocked('整微米')
  fill('有效深度 (mm)', '16')
  blocked('底孔圆柱深度')
  fill('有效深度 (mm)', '12.001')
  expect(screen.getByText('内螺纹有效深度 12.001 mm · 钻孔总深 17.2 mm')).toBeDefined()
  await submit({ jobId: 'depth', index: 0, ...left, thread: { ...original, length: 12.001 } })
})

it.each([{ square }, { thread }, { slot }])('removes only the selected operation %j', async (feature) => {
  const key = Object.keys(feature).join('')
  open(key + '-remove', [{ ...middle, ...feature }, right])
  await choose('轴段特征', '移除特征')
  await submit({ jobId: key + '-remove', index: 0, length: 90, diameter: 40, [key]: null })
})

it('restores drafts after keyed version switches and scopes a late failure and retry ID to the original', async () => {
  const pending = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('offline'))
  const editor = (id: string) => <StemEdit key={id} {...props} jobId={id} recipe={sample} />
  const view = render(editor('first'))
  click('轴段与公差')
  fill('槽宽 (mm)', '9')
  await choose('选择轴段', /轴段 1/u)
  fill('方头对边 (mm)', '15')
  click('生成新版')
  expect(button('生成中…')).toHaveProperty('disabled', true)
  view.rerender(editor('second'))
  click('轴段与公差')
  fill('槽宽 (mm)', '10')
  await act(async () => { pending.reject(new Error('offline')) })
  expect(screen.queryByRole('alert')).toBeNull()
  view.rerender(editor('first'))
  expect(screen.getByRole('alert').textContent).toContain('保留输入')
  expect(screen.getByLabelText('方头对边 (mm)')).toHaveProperty('value', '15')
  await act(async () => { click('生成新版') })
  expect(cadDrawing.mock.calls[1]).toEqual(cadDrawing.mock.calls[0])
  fill('方头对边 (mm)', '16')
  click('生成新版')
  await screen.findByRole('button', { name: '轴段与公差' })
  expect(cadDrawing).toHaveBeenLastCalledWith({ ...request, jobId: 'first', index: 0, ...left, square: { ...square, side: 16 } })
  const ids = cadDrawing.mock.calls.map(([input]) => {
    if (!input || typeof input !== 'object' || !('requestId' in input)) throw new Error('Missing request ID')
    return input.requestId
  })
  expect(ids[2]).not.toBe(ids[0])
  click('轴段与公差')
  expect(screen.getByLabelText('槽宽 (mm)')).toHaveProperty('value', '9')
  click('取消')
  view.rerender(editor('second'))
  expect(screen.getByLabelText('槽宽 (mm)')).toHaveProperty('value', '10')
  click('取消')
})
