// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { FlangeRecipe } from '../src/cad-flange.ts'
import { flangeSection } from '../src/cad-flange-section.ts'
import { FlangeEdit } from '../src/client/cad-flange-edit.tsx'
import { blocked, fill } from './cad-flange-group-controls.fixture.ts'
import { button, click, jobId, recipe, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const sectioned = { ...recipe, thickness: 24 }
const angle = '首孔角度 (°)'
const diameter = '孔径 (mm)'
const thickness = '法兰厚度 (mm)'
const previewName = { name: '改图预览' }
const sectionName = { name: 'A-A 全剖' }
const holes = 'circle[data-feature-id="holes"]'

function endView(dialog: HTMLElement) {
  return within(dialog).getByRole('img', { name: '改图预览 · 端视图' })
}

function edit(part: FlangeRecipe) {
  render(<FlangeEdit api={{ cadDrawing }} sessionId="draft-preview" jobId={jobId} recipe={part} />)
  click('修改孔组')
}

function unavailable() {
  const preview = screen.queryByRole('button', { name: '放大预览' })
  if (preview) expect(preview).toHaveProperty('disabled', true)
  expect(screen.queryByRole('dialog', previewName)).toBeNull()
}

async function openPreview() {
  click('放大预览')
  const dialog = await screen.findByRole('dialog', previewName)
  const view = within(dialog)
  expect(view.queryByRole('toolbar', { name: '孔组' })).toBeNull()
  expect(view.queryByRole('button', { name: /^通孔 /u })).toBeNull()
  expect(view.queryByRole('spinbutton')).toBeNull()
  expect(view.queryByRole('button', { name: '生成新版' })).toBeNull()
  expect(cadDrawing).not.toHaveBeenCalled()
  return dialog
}

async function back(dialog: HTMLElement) {
  fireEvent.click(within(dialog).getByRole('button', { name: '返回修改' }))
  await waitFor(() => { expect(screen.queryByRole('dialog', previewName)).toBeNull() })
  expect(cadDrawing).not.toHaveBeenCalled()
}

it('单组通孔按草稿孔数和孔径绘制，未填厚度只显示端视图，返回后可以继续修改', async () => {
  edit(recipe)
  unavailable()
  fill('新孔数', '6')
  fill(diameter, '20')
  const dialog = await openPreview()
  const circles = endView(dialog).querySelectorAll(holes)
  expect(circles).toHaveLength(6)
  for (const circle of circles) expect(circle.getAttribute('r')).toBe('10')
  expect(within(dialog).queryByRole('img', sectionName)).toBeNull()
  expect(dialog.querySelector('.halv-flange-cut')).toBeNull()
  await back(dialog)
  expect(screen.getByRole('spinbutton', { name: '新孔数' })).toHaveProperty('value', '6')
  expect(screen.getByRole('spinbutton', { name: diameter })).toHaveProperty('value', '20')
  fill('新孔数', '8')
  const next = await openPreview()
  expect(endView(next).querySelectorAll(holes)).toHaveLength(8)
  await back(next)
  expect(button('生成新版')).toHaveProperty('disabled', false)
})

it('仅改首孔角时端视首孔和剖切线同步转动，放大缩小后保留草稿', async () => {
  edit(sectioned)
  fill(angle, '-90')
  const dialog = await openPreview()
  const view = within(dialog)
  const end = endView(dialog)
  const first = end.querySelector('circle[data-hole-id="hole-0-of-1"]')
  const transform = first?.parentElement?.getAttribute('transform') ?? ''
  const position = /^translate\((\S+) (\S+)\)$/u.exec(transform)
  expect(Number(position?.[1])).toBeCloseTo(0)
  expect(Number(position?.[2])).toBeCloseTo(75)
  expect(end.querySelector('g[transform="rotate(90)"]')?.querySelectorAll('text')).toHaveLength(2)
  expect(view.getByRole('img', sectionName).querySelectorAll('polygon').length).toBeGreaterThan(0)
  const zoom = () => Number.parseInt(view.getByText(/^\d+%$/u).textContent ?? '', 10)
  const initial = zoom()
  fireEvent.click(view.getByRole('button', { name: '放大' }))
  expect(zoom()).toBeGreaterThan(initial)
  fireEvent.click(view.getByRole('button', { name: '缩小' }))
  expect(zoom()).toBe(initial)
  await back(dialog)
  expect(screen.getByRole('spinbutton', { name: angle })).toHaveProperty('value', '-90')
})

it('补填厚度后按草稿生成 A-A 全剖，返回再取消时恢复原版', async () => {
  render(<FlangeEdit api={{ cadDrawing }} sessionId="draft-preview" jobId={jobId} recipe={recipe} />)
  click('补厚度出全剖')
  expect(document.activeElement).toBe(screen.getByRole('spinbutton', { name: thickness }))
  expect(button('生成新版')).toHaveProperty('disabled', true)
  fill(thickness, '25.5')
  fill('新孔数', '5')
  const dialog = await openPreview()
  const cut = within(dialog).getByRole('img', sectionName)
  const expected = flangeSection({ ...recipe, thickness: 25.5, holeCount: 5 })
  if (!expected) throw new Error('缺少草稿剖面')
  expect(Array.from(cut.querySelectorAll('polygon'), polygon => polygon.getAttribute('points')))
    .toEqual(expected.regions.map(region => region.points.map(point => point.join(',')).join(' ')))
  await back(dialog)
  expect(screen.getByRole('spinbutton', { name: thickness })).toHaveProperty('value', '25.5')
  click('取消')
  click('修改孔组')
  expect(document.activeElement).toBe(screen.getByRole('spinbutton', { name: '新孔数' }))
  expect(screen.getByRole('spinbutton', { name: thickness })).toHaveProperty('value', '')
  expect(screen.getByRole('spinbutton', { name: '新孔数' })).toHaveProperty('value', '4')
  unavailable()
  expect(cadDrawing).not.toHaveBeenCalled()
})

it('厚度超出原生标注精度时保留输入，修正到八位小数后允许出图', () => {
  edit(recipe)
  fill(thickness, '22.123456789')
  expect(screen.getByRole('alert').textContent).toContain('法兰厚度最多支持 8 位小数')
  expect(screen.getByRole('spinbutton', { name: thickness })).toHaveProperty('value', '22.123456789')
  expect(button('生成新版')).toHaveProperty('disabled', true)
  expect(screen.queryByRole('button', { name: '放大预览' })).toBeNull()
  fill(thickness, '22.0000000000000001')
  expect(screen.getByRole('alert').textContent).toContain('法兰厚度最多支持 8 位小数')
  fill(thickness, '22.1234567800')
  expect(button('生成新版')).toHaveProperty('disabled', false)
  expect(button('放大预览')).toBeTruthy()
})

it('待生成时禁用补厚度入口，已有厚度只提供原修改入口', () => {
  const props = { api: { cadDrawing }, sessionId: 'draft-preview', jobId }
  const { rerender } = render(<FlangeEdit {...props} recipe={recipe} drawing />)
  expect(button('补厚度出全剖')).toHaveProperty('disabled', true)
  click('补厚度出全剖')
  expect(screen.queryByRole('spinbutton')).toBeNull()
  rerender(<FlangeEdit {...props} recipe={sectioned} />)
  expect(screen.queryByRole('button', { name: '补厚度出全剖' })).toBeNull()
  expect(button('修改孔组')).toHaveProperty('disabled', false)
})

it('角度越界、孔重叠或还原原值时不能打开上一次的有效预览', async () => {
  edit(sectioned)
  fill(angle, '30')
  await back(await openPreview())
  fill(angle, '361')
  blocked('360')
  unavailable()
  fill(angle, '0')
  unavailable()
  fill('新孔数', '32')
  blocked('重叠')
  unavailable()
  expect(cadDrawing).not.toHaveBeenCalled()
})
