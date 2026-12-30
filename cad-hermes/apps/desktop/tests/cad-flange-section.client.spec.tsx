// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flangeSection } from '../src/cad-flange-section.ts'
import { FlangeEdit } from '../src/client/cad-flange-edit.tsx'
import { FlangeSectionPreview } from '../src/client/cad-flange-section-preview.tsx'
import { FlangeWorkspace } from '../src/client/cad-flange-workspace.tsx'
import { button, click, first, jobId, recipe, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const props = { api: { cadDrawing }, sessionId: 'demo', jobId }
const counterbore = { face: 'front' as const, diameter: 30, depth: 6 }
const original = { ...recipe, thickness: 24, counterbore }
const requestId: unknown = expect.any(String)
const request = { action: 'flange-revise', jobId, sessionId: 'demo', holeCount: 4, requestId }

// Animate UI highlights the selected face with the Web Animations API, absent in jsdom.
const needsAnimate = !('animate' in Element.prototype)
beforeEach(() => {
  if (needsAnimate) Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: () => ({
    cancel: vi.fn(), finish: vi.fn(), finished: Promise.resolve(), playState: 'finished', onfinish: null,
  }) })
})
afterEach(() => {
  if (needsAnimate) Reflect.deleteProperty(Element.prototype, 'animate')
})

function change(name: string, value: string) {
  fireEvent.change(screen.getByRole('spinbutton', { name }), { target: { value } })
}

function face() {
  return screen.getByRole('combobox', { name: '沉孔加工面' })
}

async function choose(name: string) {
  fireEvent.click(face())
  const option = await screen.findByRole('option', { name })
  const popup = screen.getByRole('listbox')
  fireEvent.pointerDown(option, { pointerType: 'mouse', button: 0 })
  fireEvent.click(option, { detail: 1 })
  await waitFor(() => { expect(popup.isConnected).toBe(false) })
  expect(face().getAttribute('aria-expanded')).toBe('false')
  expect(face().textContent).toContain(name)
}

function blocked(message: string) {
  expect(screen.getByRole('alert').textContent).toContain(message)
  expect(button('生成新版').hasAttribute('disabled')).toBe(true)
}

it('adds just the thickness to an existing end view without inferring a counterbore', async () => {
  render(<FlangeEdit {...props} recipe={recipe} />)
  click('修改孔组')
  expect(screen.queryByLabelText('沉孔直径 (mm)')).toBeNull()
  expect(button('生成新版').hasAttribute('disabled')).toBe(true)
  change('法兰厚度 (mm)', '0')
  blocked('法兰厚度')
  change('法兰厚度 (mm)', '24.5')
  click('生成新版')
  await screen.findByRole('button', { name: '修改孔组' })
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({ ...request, thickness: 24.5 })
})

it('checks depth and shoulder clearance against the edited through holes and pitch circle', async () => {
  render(<FlangeEdit {...props} recipe={recipe} />)
  click('修改孔组')
  await choose('背面加工')
  blocked('法兰厚度')
  change('法兰厚度 (mm)', '24')
  change('孔径 (mm)', '20')
  change('沉孔直径 (mm)', '20')
  blocked('沉孔直径')
  change('沉孔直径 (mm)', '30')
  change('沉孔深度 (mm)', '24')
  blocked('沉孔深度')
  change('沉孔深度 (mm)', '4.5')
  change('分度圆直径 (mm)', '130')
  blocked('内孔')
  change('分度圆直径 (mm)', '170')
  blocked('外缘')
  change('分度圆直径 (mm)', '150')
  change('新孔数', '16')
  blocked('重叠')
  expect(cadDrawing).not.toHaveBeenCalled()
  change('新孔数', '8')
  click('生成新版')
  await screen.findByRole('button', { name: '修改孔组' })
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({
    ...request, holeCount: 8, holeDiameter: 20, thickness: 24,
    counterbore: { face: 'back', diameter: 30, depth: 4.5 },
  })
})

it('restores cancelled dimensions and removes only the counterbore with explicit null', async () => {
  render(<FlangeEdit {...props} recipe={original} />)
  click('修改孔组')
  change('法兰厚度 (mm)', '')
  blocked('法兰厚度')
  change('法兰厚度 (mm)', '25')
  change('沉孔深度 (mm)', '7')
  await choose('背面加工')
  fireEvent.keyDown(screen.getByLabelText('沉孔深度 (mm)'), { key: 'Escape' })
  click('修改孔组')
  expect(face().textContent).toContain('正面加工')
  expect(screen.getByDisplayValue('24')).toBeDefined()
  expect(screen.getByDisplayValue('6')).toBeDefined()
  expect(button('生成新版').hasAttribute('disabled')).toBe(true)
  await choose('无沉孔')
  expect(screen.queryByLabelText('沉孔深度 (mm)')).toBeNull()
  click('生成新版')
  await screen.findByRole('button', { name: '修改孔组' })
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({ ...request, counterbore: null })
})

it('keeps unsaved counterbore edits scoped to a revision while comparing drawings', () => {
  const view = render(<FlangeEdit {...props} recipe={original} />)
  click('修改孔组')
  change('沉孔深度 (mm)', '8')
  view.rerender(<FlangeEdit {...props} jobId="parent" recipe={original} />)
  click('修改孔组')
  expect(screen.getByDisplayValue('6')).toBeDefined()
  change('沉孔深度 (mm)', '5')
  view.rerender(<FlangeEdit {...props} recipe={original} />)
  expect(screen.getByDisplayValue('8')).toBeDefined()
  click('取消')
  view.rerender(<FlangeEdit {...props} jobId="parent" recipe={original} />)
  expect(screen.getByDisplayValue('5')).toBeDefined()
  expect(cadDrawing).not.toHaveBeenCalled()
})

it('keeps pending edits, retries an unchanged section once per request and renews the ID on edits', async () => {
  const pending = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('仍未完成'))
  const view = render(<FlangeEdit {...props} recipe={original} />)
  click('修改孔组')
  change('沉孔深度 (mm)', '8')
  view.rerender(<FlangeEdit {...props} recipe={original} drawing />)
  expect(screen.getByLabelText('沉孔深度 (mm)').hasAttribute('disabled')).toBe(true)
  view.rerender(<FlangeEdit {...props} recipe={original} />)
  click('生成新版')
  click('生成中…')
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({ ...request, counterbore: { ...counterbore, depth: 8 } })
  await act(async () => { pending.reject(new Error('生成失败')) })
  await screen.findByText('生成失败')
  expect(screen.getByDisplayValue('8')).toBeDefined()
  click('生成新版')
  await screen.findByText('仍未完成')
  expect(cadDrawing.mock.calls[1]).toEqual(cadDrawing.mock.calls[0])
  change('沉孔深度 (mm)', '9')
  expect(screen.queryByRole('alert')).toBeNull()
  click('生成新版')
  await screen.findByRole('button', { name: '修改孔组' })
  const ids = cadDrawing.mock.calls.map(([input]) => {
    if (!input || typeof input !== 'object' || !('requestId' in input)) throw new Error('Missing request ID')
    return input.requestId
  })
  expect(ids[2]).not.toBe(ids[0])
})

it('draws the shared CAD loops and axes for both faces, including the solid side of odd patterns', () => {
  const view = render(<FlangeSectionPreview recipe={recipe} />)
  expect(screen.queryByRole('img')).toBeNull()
  for (const current of [
    { ...recipe, thickness: 12 }, original,
    { ...original, holeCount: 5, startAngleDegrees: 35, counterbore: { ...counterbore, face: 'back' as const } },
  ]) {
    view.rerender(<FlangeSectionPreview recipe={current} />)
    const section = flangeSection(current)
    if (!section) throw new Error('Missing drawing section')
    const svg = screen.getByRole('img', { name: 'A-A 全剖' })
    expect(svg.getAttribute('width')).toBe('100%')
    expect(svg.getAttribute('viewBox')).toBe([-100, -section.backY, 200, current.thickness].join(' '))
    expect(svg.querySelector('g')?.getAttribute('transform')).toBe('scale(1 -1)')
    const polygons = Array.from(svg.querySelectorAll('polygon'))
    expect(polygons.map(polygon => polygon.getAttribute('points')))
      .toEqual(section.regions.map(region => region.points.map(point => point.join(',')).join(' ')))
    const pattern = svg.querySelector('pattern')?.id
    expect(pattern).toBeTruthy()
    for (const polygon of polygons) expect(polygon.getAttribute('fill')).toBe('url(#' + String(pattern) + ')')
    expect(Array.from(svg.querySelectorAll('g line'), line => Number(line.getAttribute('x1'))))
      .toEqual([0, ...section.axes.map(axis => axis.x)])
  }
})

it('keeps two revision previews independent while zooming and selecting an end-view hole', async () => {
  const parent = { ...first, flange: { drawingId: jobId, recipe: original } }
  const updated = { ...original, holeDiameter: 20, counterbore: { ...counterbore, depth: 9 } }
  const child = { ...first, jobId: 'c8252fc0-8145-4977-966e-f4f599ccfc0e', flange: { drawingId: jobId, parentId: jobId, recipe: updated } }
  cadDrawing.mockResolvedValue({ drawingId: child.jobId, rating: null })
  render(<FlangeWorkspace api={props.api} sessionId="demo" initial={child} versions={[parent, child]} />)
  click('查看图纸')
  fireEvent.click(await screen.findByRole('button', { name: '对比原版' }))
  const previews = screen.getAllByRole('img', { name: 'A-A 全剖' })
  expect(previews).toHaveLength(2)
  expect(new Set(previews.map(svg => svg.querySelector('pattern')?.id)).size).toBe(2)
  const walls = () => previews.map(svg => Array.from(svg.querySelectorAll('path[data-feature-id]'),
    path => path.getAttribute('data-feature-id')))
  expect(walls()).toEqual([['holes', 'counterbores'], ['holes', 'counterbores']])
  const points = () => previews.map(svg => svg.querySelector('polygon')?.getAttribute('points'))
  const before = points()
  expect(before[0]).not.toBe(before[1])
  click('放大')
  click('通孔 2')
  await waitFor(() => { expect(button('通孔 2').getAttribute('aria-pressed')).toBe('true') })
  expect(walls()).toEqual([[], []])
  click('通孔 3')
  expect(walls()).toEqual([['holes', 'counterbores'], ['holes', 'counterbores']])
  expect(points()).toEqual(before)
})
