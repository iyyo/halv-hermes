// @vitest-environment jsdom
import { StrictMode } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { PrecisionSheetPreview } from '../src/client/cad-precision-sheet-preview.tsx'
import { button, click } from './cad-flange-workspace.fixture.ts'
import {
  cadDrawing, createObjectURL, first, firstLabel, hotspot, jobId, preview, props, review, revokeObjectURL,
  second, secondLabel, sessionId,
} from './cad-precision-sheet-preview.fixture.ts'
import './cad-flange-group-controls.fixture.ts'

it('挂载只请求一次，使用图片隔离 SVG，按完整源圆路径和永久号选择跨图块气泡', async () => {
  cadDrawing.mockResolvedValueOnce(preview)
  const view = render(<StrictMode><PrecisionSheetPreview {...props} /></StrictMode>)
  const image = await screen.findByRole('img', { name: '检验气泡图' })
  expect(image.getAttribute('src')).toBe('blob:inspection')
  expect(createObjectURL).toHaveBeenCalledWith(expect.objectContaining({ type: 'image/svg+xml;charset=utf-8' }))
  expect(view.container.querySelector('svg text')).toBeNull()
  expect(hotspot(firstLabel).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(hotspot(secondLabel))
  expect(props.onSelect).toHaveBeenCalledExactlyOnceWith(second.id)
  view.rerender(<StrictMode><PrecisionSheetPreview {...props} selected={second.id} /></StrictMode>)
  expect(hotspot(secondLabel).getAttribute('aria-pressed')).toBe('true')
  fireEvent.keyDown(hotspot(firstLabel), { key: 'Enter' })
  fireEvent.keyDown(hotspot(firstLabel), { key: ' ' })
  expect(props.onSelect).toHaveBeenCalledTimes(3)
  expect(props.onSelect).toHaveBeenLastCalledWith(first.id)
  view.rerender(<StrictMode><PrecisionSheetPreview {...props} disabled /></StrictMode>)
  fireEvent.click(hotspot(secondLabel))
  fireEvent.keyDown(hotspot(secondLabel), { key: 'Enter' })
  expect(props.onSelect).toHaveBeenCalledTimes(3)
  expect(button('放大')).toHaveProperty('disabled', true)
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({ action: 'precision-sheet-preview', sessionId, jobId, revision: 4 })
  view.unmount()
  expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:inspection')
})

it('加载图片后保留多视口选项，按完整路径区分未选视口与图框冲突', async () => {
  const options = [
    { handle: '74', layout: 'Layout1', scale: 1.5, rotation: 0, clip: 'arc' },
    { handle: '75', layout: 'Check', scale: 1, rotation: 90, clip: 'ellipse' },
  ]
  const onIssues = vi.fn()
  cadDrawing.mockResolvedValueOnce({
    ...preview, viewportChoices: [{ path: 'FF/98', options }],
    targets: [first, second].map(target => ({ ...target, issue: 'frame', labelTop: target.top - 30 })),
  })
  render(<PrecisionSheetPreview {...props} selected={second.id} onIssues={onIssues} run={vi.fn()} />)
  const select = await screen.findByRole('combobox', { name: '出图视口 · FF/98' })
  const image = screen.getByRole('img', { name: '检验气泡图' })
  const panel = screen.getByRole('region', { name: '检验气泡图' })
  vi.spyOn(image, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 1500))
  fireEvent.load(image)
  expect(panel.scrollTop).toBe((second.top - 30) / 2)
  click('定位气泡')
  expect(panel.scrollTop).toBe(second.y / 2)
  expect(select.textContent).toContain('选择布局与视口')
  expect(onIssues).toHaveBeenCalledWith(4, [first.id, second.id])
  expect(button('气泡 7 · 图框或标题栏冲突 · 98/96')).toBeTruthy()
  expect(screen.queryByText('气泡 3 · 图框或标题栏冲突 · FF/98/96')).toBeNull()
  fireEvent.click(select)
  expect(await screen.findByRole('option', { name: 'Layout1 · #74 · 含弧 · 1.5× · 0°' })).toBeTruthy()
  expect(screen.getByRole('option', { name: 'Check · #75 · 椭圆 · 1× · 90°' })).toBeTruthy()
})

it('分段坐标按实际图片宽度缩放，分别定位气泡、源圆，切换选择同步移动', async () => {
  cadDrawing.mockResolvedValueOnce(preview)
  const view = render(<PrecisionSheetPreview {...props} selected={second.id} />)
  const image = await screen.findByRole('img', { name: '检验气泡图' })
  const panel = screen.getByRole('region', { name: '检验气泡图' })
  Object.defineProperties(panel, { clientWidth: { value: 500 }, clientHeight: { value: 200 } })
  const bounds = vi.spyOn(image, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 1500))
  fireEvent.load(image)
  expect(hotspot(secondLabel).getAttribute('coords')).toBe('400,1300,8')
  expect(panel.scrollTop).toBe(1200)
  click('定位源圆')
  expect(panel.scrollTop).toBe(1000)
  bounds.mockReturnValue(new DOMRect(0, 0, 750, 2250))
  click('放大')
  expect(screen.getByText('150%')).toBeTruthy()
  expect(hotspot(secondLabel).getAttribute('coords')).toBe('600,1950,12')
  click('定位气泡')
  expect(panel.scrollTop).toBe(1850)
  expect(panel.scrollLeft).toBe(350)
  click('定位源圆')
  expect(panel.scrollTop).toBe(1550)
  expect(panel.scrollLeft).toBe(50)
  view.rerender(<PrecisionSheetPreview {...props} />)
  expect(panel.scrollTop).toBeLessThan(100)
  click('适合宽度')
  expect(screen.getByText('100%')).toBeTruthy()
  expect(cadDrawing).toHaveBeenCalledOnce()
})

it.each([
  { reason: '编号错配', targets: [{ ...first, number: 3 }, { ...second, number: 7 }] },
  { reason: '路径错配', targets: [first, { ...second, id: 'AA/96' }] },
  { reason: '重复目标', targets: [first, first] },
  { reason: '分段缺失', targets: [first] },
  { reason: '坐标越界', targets: [first, { ...second, y: 3001 }] },
])('$reason 时拒绝预览并允许重试', async ({ targets }) => {
  cadDrawing.mockResolvedValueOnce({ ...preview, targets }).mockResolvedValueOnce(preview)
  render(<PrecisionSheetPreview {...props} />)
  await screen.findByRole('alert')
  expect(screen.queryByRole('img', { name: '检验气泡图' })).toBeNull()
  click('重试')
  expect(await screen.findByRole('img', { name: '检验气泡图' })).toBeTruthy()
  expect(cadDrawing).toHaveBeenCalledTimes(2)
})

it('请求和图片加载失败可重试，错误文案隐藏原路径', async () => {
  cadDrawing.mockRejectedValueOnce(new Error('private path')).mockResolvedValue(preview)
  render(<PrecisionSheetPreview {...props} />)
  expect((await screen.findByRole('alert')).textContent).not.toContain('private path')
  click('重试')
  fireEvent.error(await screen.findByRole('img', { name: '检验气泡图' }))
  click('重试')
  expect(await screen.findByRole('img', { name: '检验气泡图' })).toBeTruthy()
  expect(cadDrawing).toHaveBeenCalledTimes(3)
})

it('旧版本卸载后的迟到回执不会创建图片或覆盖新版本', async () => {
  const pending = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(preview)
  const view = render(<PrecisionSheetPreview {...props} />)
  await screen.findByText('正在读取气泡图')
  view.rerender(<PrecisionSheetPreview {...props} review={{ ...review, revision: 5 }} />)
  await screen.findByRole('img', { name: '检验气泡图' })
  await act(async () => { pending.resolve(preview); await pending.promise })
  expect(createObjectURL).toHaveBeenCalledOnce()
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'precision-sheet-preview', sessionId, jobId, revision: 5 })
})

it('拖动时保留抓取偏移，按整图宽度和所在段高度保存，取消及普通点选不写入', async () => {
  const onPosition = vi.fn().mockResolvedValue(true)
  cadDrawing.mockResolvedValueOnce(preview)
  const view = render(<PrecisionSheetPreview {...props} onPosition={onPosition} />)
  const image = await screen.findByRole('img', { name: '检验气泡图' })
  vi.spyOn(image, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, -1100, 500, 1500))
  fireEvent.load(image)
  const area = hotspot(secondLabel)
  const capture = vi.fn()
  area.setPointerCapture = capture
  const start = { pointerId: 1, button: 0, isPrimary: true, clientX: 424, clientY: 202 }
  const end = { pointerId: 1, clientX: 324, clientY: 102 }
  fireEvent.pointerDown(area, start)
  fireEvent.pointerUp(area, start)
  fireEvent.click(area)
  expect(props.onSelect).toHaveBeenCalledExactlyOnceWith(second.id)
  for (const cancel of ['escape', 'capture']) {
    fireEvent.pointerDown(area, start)
    fireEvent.pointerMove(area, end)
    if (cancel === 'escape') fireEvent.keyDown(window, { key: 'Escape' })
    else fireEvent.lostPointerCapture(area, { pointerId: 1 })
    fireEvent.pointerUp(area, end)
  }
  expect(onPosition).not.toHaveBeenCalled()
  fireEvent.pointerDown(area, start)
  fireEvent.pointerMove(area, end)
  expect(capture).toHaveBeenCalledWith(1)
  expect(view.container.querySelector<HTMLElement>('.halv-flange-marker')?.style.left).toBe('58.4%')
  fireEvent.pointerUp(area, end)
  fireEvent.click(area)
  expect(onPosition).toHaveBeenCalledExactlyOnceWith(second.id, { x: 0.6, y: 0.5 })
  expect(props.onSelect).toHaveBeenCalledTimes(2)
})

it.each([
  { issue: 'leader', label: '引线冲突' },
  { issue: 'annotation', label: '遮挡原图标注' },
  { issue: 'frame', label: '图框或标题栏冲突' },
])('报告 $label 并点选，恢复自动后切换修订立即隐藏旧图，保留缩放并清空冲突', async ({ issue, label }) => {
  const onIssues = vi.fn()
  const onPosition = vi.fn().mockResolvedValue(true)
  const locked = { ...review, inspectionPositions: { [second.id]: { x: 0.8, y: 0.75 } } }
  cadDrawing.mockResolvedValueOnce({ ...preview, targets: [{ ...second, issue }, first] })
  const handlers = { onIssues, onPosition }
  const view = render(<PrecisionSheetPreview {...props} {...handlers} review={locked} selected={second.id} />)
  await screen.findByText('已锁定')
  expect(onIssues).toHaveBeenCalledExactlyOnceWith(4, [second.id])
  click('气泡 3 · ' + label + ' · FF/98/96')
  expect(props.onSelect).toHaveBeenCalledWith(second.id)
  click('放大')
  click('恢复自动排布')
  expect(onPosition).toHaveBeenCalledExactlyOnceWith(second.id, null)
  cadDrawing.mockResolvedValueOnce(preview)
  view.rerender(<PrecisionSheetPreview {...props} {...handlers} review={{ ...review, revision: 5 }} />)
  expect(screen.queryByRole('img', { name: '检验气泡图' })).toBeNull()
  await screen.findByText('150%')
  expect(screen.queryByText('已锁定')).toBeNull()
  expect(onIssues).toHaveBeenLastCalledWith(5, [])
  expect(onIssues).toHaveBeenCalledTimes(2)
})
