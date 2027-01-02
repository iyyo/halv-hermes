// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { sourceLayout, type SourceMark, type SourcePoint } from '../src/cad-source-balloon-contract.ts'
import { SourceBalloonCanvas } from '../src/client/cad-source-balloon-canvas.tsx'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

workspaceApi()
const image = { width: 800, height: 1200, data: 'iVBORw0KGgoAAA==' }
const marks: SourceMark[] = [
  { serial: 3, x: .2, y: .35, text: 'L 55', original: 'L 55', checked: false },
  { serial: 8072, x: .4, y: .45, text: 'Ø90', original: 'Ø90', checked: true, center: { x: .25, y: .5 } },
]
const first = '气泡 03 L 55'
const second = '气泡 8072 Ø90'
const down = { pointerId: 7, button: 0, isPrimary: true, clientX: 344, clientY: 404 }
const end = { pointerId: 7, clientX: 424, clientY: 364 }

function mount(sideways = false, placing = false, pageImage = image) {
  const bounds = { left: .37, top: .44, right: .43, bottom: .46 }
  const layout = sourceLayout({ image: pageImage, marks, sideways, readings: [{ x: .4, y: .45, bounds }] })
  const move = vi.fn<(index: number, point: SourcePoint) => void>()
  const select = vi.fn<(index: number) => void>()
  const place = vi.fn<(point: SourcePoint) => void>()
  const props = { image: pageImage, layout, selected: 0, placing, disabled: false, move, select, place }
  const { rerender } = render(<SourceBalloonCanvas {...props} />)
  const canvas = screen.getByRole('group', { name: '原图气泡预览' })
  const viewport = canvas.parentElement!
  const capture = vi.fn()
  const release = vi.fn()
  // jsdom lacks the SVG screen transform. Model a two-pixel scale and a scrolled, letterboxed page.
  vi.stubGlobal('DOMPoint', class {
    constructor(readonly x: number, readonly y: number) {}
    matrixTransform(offset: SourcePoint) {
      return { x: (this.x - offset.x) / 2, y: (this.y - offset.y) / 2 }
    }
  })
  Object.assign(canvas, {
    getScreenCTM: () => ({ inverse: () => ({ x: 40 - viewport.scrollLeft, y: 60 - viewport.scrollTop }) }),
    setPointerCapture: capture, hasPointerCapture: () => true, releasePointerCapture: release,
  })
  const update = (changes: Partial<typeof props>) => {
    rerender(<SourceBalloonCanvas {...props} {...changes} />)
  }
  return { canvas, viewport, layout, move, select, place, capture, release, update }
}

it('横置原图放大后拖动四位编号，滚动中保留抓取偏移，只提交行下标和新中心', () => {
  const { canvas, viewport, layout, move, select, place, capture } = mount(true)
  const mark = button(second)
  expect(Number(mark.querySelector('text')?.getAttribute('font-size'))).toBeLessThan(11)
  expect(mark.getAttribute('transform')).toContain('translate(600 600)')
  click('放大选中')
  viewport.scrollLeft = 900
  viewport.scrollTop = 850
  const anchor = { ...layout.rows[1]!.anchor }
  const line = canvas.querySelectorAll('line')[1]!
  const dot = line.parentElement!.querySelector('circle')!
  const originalTip = { ...layout.rows[1]!.tip }
  function expectTip(center: SourcePoint) {
    const tip = layout.tipFor(1, center)
    expect(layout.rows[1]!.anchor).toEqual(anchor)
    expect(layout.rows[1]!.tip).toEqual(originalTip)
    expect(line.getAttribute('x1')).toBe(String(tip.x))
    expect(line.getAttribute('y1')).toBe(String(tip.y))
    expect(dot.getAttribute('cx')).toBe(String(tip.x))
    expect(dot.getAttribute('cy')).toBe(String(tip.y))
    return tip
  }
  fireEvent.pointerDown(mark.querySelector('circle')!, down)
  expect(capture).toHaveBeenCalledWith(7)
  viewport.scrollLeft = 940
  viewport.scrollTop = 810
  fireEvent.pointerMove(canvas, { pointerId: 7, clientX: 64, clientY: 84 })
  // The sideways reading spans x = 528..552. The entire dot must clear the glyphs on either side.
  const oppositeTip = expectTip({ x: 480, y: 420 })
  expect(oppositeTip.x + layout.rows[1]!.dotRadius).toBeLessThan(528)
  fireEvent.pointerMove(canvas, end)
  expect(mark.getAttribute('transform')).toContain('translate(660 560)')
  expect(line.getAttribute('x2')).toBe('660')
  expect(line.getAttribute('y2')).toBe('560')
  const nextTip = expectTip({ x: 660, y: 560 })
  expect(nextTip.x - layout.rows[1]!.dotRadius).toBeGreaterThan(552)
  expect(move).not.toHaveBeenCalled()
  fireEvent.pointerUp(canvas, end)
  fireEvent.click(mark, { detail: 1 })
  expect(move).toHaveBeenCalledOnce()
  const [index, point] = move.mock.calls[0]!
  expect(index).toBe(1)
  expect(point.x).toBeCloseTo(.3, 8)
  expect(point.y).toBeCloseTo(.55, 8)
  expect(layout.rows[1]!.anchor).toEqual(anchor)
  expect(layout.rows[1]!.center).toEqual({ x: 600, y: 600 })
  expect(select).not.toHaveBeenCalled()
  expect(place).not.toHaveBeenCalled()
})

it('正向原图拖动自动排布项，松手时按气泡半径限制图框边界', () => {
  const { canvas, layout, move } = mount()
  fireEvent.pointerDown(button(first), down)
  fireEvent.pointerMove(canvas, end)
  fireEvent.pointerUp(canvas, { pointerId: 7, clientX: -900, clientY: 4000 })
  expect(move).toHaveBeenCalledOnce()
  const [index, point] = move.mock.calls[0]!
  expect(index).toBe(0)
  expect(point.x).toBeCloseTo(layout.radius / image.width, 8)
  expect(point.y).toBeCloseTo(1 - layout.radius / image.height, 8)
  expect(layout.rows[0]!.row.center).toBeUndefined()
})

it('轻微手抖只选一次，键盘方向键、回车和空格仍能操作编号', async () => {
  const { canvas, move, select, place } = mount()
  const mark = button(second)
  fireEvent.pointerDown(mark, down)
  fireEvent.pointerUp(canvas, { ...down, clientX: down.clientX + 2 })
  fireEvent.click(canvas, { detail: 1 })
  expect(select).toHaveBeenCalledExactlyOnceWith(1)
  act(() => { mark.focus() })
  fireEvent.keyDown(mark, { key: 'ArrowLeft' })
  await waitFor(() => { expect(document.activeElement).toBe(button(first)) })
  fireEvent.keyDown(button(first), { key: 'Enter' })
  fireEvent.keyDown(button(first), { key: 'ArrowRight' })
  await waitFor(() => { expect(document.activeElement).toBe(mark) })
  fireEvent.keyDown(mark, { key: ' ' })
  fireEvent.keyUp(mark, { key: ' ' })
  expect(select.mock.calls).toEqual([[1], [0], [1]])
  expect(move).not.toHaveBeenCalled()
  expect(place).not.toHaveBeenCalled()
})

it.each(['Escape', 'pointercancel', 'lostpointercapture', 'disabled', 'blur'])('%s 中断拖动，撤销预览并拦截后续误点', (reason) => {
  const { canvas, move, select, place, update, release } = mount()
  const mark = button(first)
  const before = mark.getAttribute('transform')
  fireEvent.pointerDown(mark, down)
  fireEvent.pointerMove(canvas, end)
  expect(mark.getAttribute('transform')).not.toBe(before)
  if (reason === 'Escape') expect(fireEvent.keyDown(window, { key: 'Escape' })).toBe(false)
  if (reason === 'pointercancel') fireEvent.pointerCancel(canvas, end)
  if (reason === 'lostpointercapture') fireEvent.lostPointerCapture(canvas, end)
  if (reason === 'disabled') update({ disabled: true })
  if (reason === 'blur') fireEvent.blur(window)
  expect(release).toHaveBeenCalledWith(7)
  expect(mark.getAttribute('transform')).toBe(before)
  fireEvent.pointerUp(canvas, end)
  fireEvent.click(mark, { detail: 1 })
  expect(move).not.toHaveBeenCalled()
  expect(select).not.toHaveBeenCalled()
  expect(place).not.toHaveBeenCalled()
})

it('点选移动或补标沿用原图坐标，排除空白边、拖动、点中编号和禁用态', () => {
  const { canvas, viewport, place, move, select, update } = mount(true, true)
  viewport.scrollLeft = 100
  viewport.scrollTop = 200
  fireEvent.click(canvas, { clientX: 540, clientY: 260 })
  expect(place).toHaveBeenCalledExactlyOnceWith({ x: .75, y: .25 })
  fireEvent.click(canvas, { clientX: 2500, clientY: 100 })
  fireEvent.pointerDown(canvas, down)
  fireEvent.pointerMove(canvas, end)
  fireEvent.pointerUp(canvas, end)
  fireEvent.click(canvas, end)
  click(second)
  expect(select).toHaveBeenCalledExactlyOnceWith(1)
  update({ disabled: true })
  fireEvent.click(canvas, end)
  click(first)
  expect(select).toHaveBeenCalledOnce()
  expect(place).toHaveBeenCalledOnce()
  expect(move).not.toHaveBeenCalled()
})

it('放大选中后居中，保留手动缩放，查看全图恢复初始倍率和滚动位置', () => {
  const { canvas, viewport } = mount(true)
  Object.defineProperties(viewport, { clientWidth: { value: 600 }, clientHeight: { value: 400 } })
  button(first).getBoundingClientRect = () => new DOMRect(700 - viewport.scrollLeft, 500 - viewport.scrollTop, 20, 20)
  click('放大选中')
  expect(canvas.getAttribute('width')).toBe('300%')
  expect([viewport.scrollLeft, viewport.scrollTop]).toEqual([410, 310])
  click('放大')
  expect(canvas.getAttribute('width')).toBe('325%')
  click('查看全图')
  expect(canvas.getAttribute('width')).toBe('100%')
  expect([viewport.scrollLeft, viewport.scrollTop]).toEqual([0, 0])
})

it('弹窗入场缩放期间按纸面实际滚动单位定位，结束后选中项仍居中', () => {
  const { viewport } = mount(true)
  Object.defineProperties(viewport, {
    clientWidth: { value: 600 }, clientHeight: { value: 400 },
    offsetWidth: { value: 600 }, offsetHeight: { value: 400 },
  })
  viewport.getBoundingClientRect = () => new DOMRect(30, 40, 480, 320)
  button(first).getBoundingClientRect = () =>
    new DOMRect(30 + (700 - viewport.scrollLeft) * .8, 40 + (500 - viewport.scrollTop) * .8, 16, 16)
  click('放大选中')
  expect([viewport.scrollLeft, viewport.scrollTop]).toEqual([410, 310])
})

it('引线和编号能同时放下时居中整条引线，超出视口时优先定位原图读数', () => {
  const { canvas, viewport, layout } = mount(true, false, { ...image, width: 2000, height: 2400 })
  Object.defineProperties(viewport, { clientWidth: { value: 600 }, clientHeight: { value: 400 } })
  const leader = canvas.querySelector('[data-selected-leader]')!
  const dot = leader.querySelector('circle')!
  expect(dot.getAttribute('r')).toBe(String(layout.rows[0]!.dotRadius))
  const bounds = (x: number, y: number, width: number, height: number) =>
    new DOMRect(x - viewport.scrollLeft, y - viewport.scrollTop, width, height)
  let length = 540
  leader.getBoundingClientRect = () => bounds(400, 300, length, 160)
  dot.getBoundingClientRect = () => bounds(400, 300, 8, 8)
  button(first).getBoundingClientRect = () => bounds(400 + length - 10, 450, 20, 20)
  click('放大选中')
  expect([viewport.scrollLeft, viewport.scrollTop]).toEqual([370, 180])
  length = 620
  click('放大')
  expect([viewport.scrollLeft, viewport.scrollTop]).toEqual([104, 104])
})
