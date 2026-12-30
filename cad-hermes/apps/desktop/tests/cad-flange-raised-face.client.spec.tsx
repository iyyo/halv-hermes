// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flangeSection } from '../src/cad-flange-section.ts'
import { FlangeEdit } from '../src/client/cad-flange-edit.tsx'
import { FlangeChanges } from '../src/client/cad-flange-sketch.tsx'
import { FlangeWorkspace } from '../src/client/cad-flange-workspace.tsx'
import { button, click, first, jobId, recipe, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const props = { api: { cadDrawing }, sessionId: 'rf', jobId }
const request = { action: 'flange-revise', sessionId: 'rf', jobId, holeCount: 4, requestId: expect.any(String) as unknown }
const raisedFace = { face: 'front' as const, diameter: 125, height: 4 }
const blind = { ...recipe, kind: 'blind' as const, boreDiameter: 0, thickness: 24, raisedFace }
const revised = { ...blind, thickness: 20, raisedFace: { face: 'back' as const, diameter: 115, height: 12 } }
const nextId = '7fba5987-bf13-437f-98c4-a0e32b493401'

// The shared Animate UI select uses Web Animations to move its selection highlight.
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

async function chooseFace(name: string) {
  const trigger = screen.getByRole('combobox', { name: '凸台工作面' })
  fireEvent.click(trigger)
  const option = await screen.findByRole('option', { name })
  const popup = screen.getByRole('listbox')
  fireEvent.pointerDown(option, { pointerType: 'mouse', button: 0 })
  fireEvent.click(option, { detail: 1 })
  await waitFor(() => { expect(popup.isConnected).toBe(false) })
  expect(trigger.textContent).toContain(name)
}

function blocked(reason: string) {
  expect(screen.getByRole('alert').textContent).toContain(reason)
  expect(button('生成新版').hasAttribute('disabled')).toBe(true)
}

it('requires base thickness, a diameter outside the bore and a positive height to add RF', async () => {
  render(<FlangeEdit {...props} recipe={recipe} />)
  click('修改孔组')
  expect(screen.queryByLabelText('凸台直径 (mm)')).toBeNull()
  await chooseFace('正面')
  blocked('基体净厚')
  change('基体净厚 (mm)', '24')
  change('凸台直径 (mm)', '100')
  blocked('内孔')
  change('凸台直径 (mm)', '125')
  blocked('凸台高度')
  change('凸台高度 (mm)', '4')
  change('孔径 (mm)', '25')
  blocked('通孔')
  change('孔径 (mm)', '18')
  click('生成新版')
  await screen.findByRole('button', { name: '修改孔组' })
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({ ...request, thickness: 24, raisedFace })
})

it('uses the matching counterbore face for clearance and keeps the other machining operation intact', async () => {
  const counterbore = { face: 'back' as const, diameter: 30, depth: 5 }
  render(<FlangeEdit {...props} recipe={{ ...blind, counterbore }} />)
  click('修改孔组')
  expect(screen.queryByRole('alert')).toBeNull()
  await chooseFace('背面')
  blocked('沉孔')
  change('凸台直径 (mm)', '120')
  blocked('沉孔')
  change('凸台直径 (mm)', '119')
  click('生成新版')
  await screen.findByRole('button', { name: '修改孔组' })
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({ ...request, raisedFace: { face: 'back', diameter: 119, height: 4 } })
})

it('retains independent RF drafts through a late failure, retries by ID and removes only the chosen RF', async () => {
  const pending = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(pending.promise)
  const view = render(<FlangeEdit {...props} recipe={blind} />)
  click('修改孔组')
  change('凸台高度 (mm)', '5.5')
  click('生成新版')
  expect(screen.getByLabelText('凸台高度 (mm)').hasAttribute('disabled')).toBe(true)
  view.rerender(<FlangeEdit {...props} jobId={nextId} recipe={revised} />)
  click('修改孔组')
  await chooseFace('无凸台')
  await act(async () => { pending.reject(new Error('改图失败')) })
  expect(screen.queryByRole('alert')).toBeNull()
  view.rerender(<FlangeEdit {...props} recipe={blind} />)
  expect(screen.getByRole('alert').textContent).toBe('改图失败')
  expect(screen.getByLabelText('凸台高度 (mm)')).toHaveProperty('value', '5.5')
  click('生成新版')
  await screen.findByRole('button', { name: '修改孔组' })
  expect(cadDrawing.mock.calls[0]?.[0]).toEqual({ ...request, raisedFace: { ...raisedFace, height: 5.5 } })
  expect(cadDrawing.mock.calls[1]).toEqual(cadDrawing.mock.calls[0])
  view.rerender(<FlangeEdit {...props} jobId={nextId} recipe={revised} />)
  expect(screen.queryByLabelText('凸台高度 (mm)')).toBeNull()
  click('生成新版')
  await screen.findByRole('button', { name: '修改孔组' })
  expect(cadDrawing).toHaveBeenLastCalledWith({ ...request, jobId: nextId, raisedFace: null })
})

it('keeps Electron and Python diagnostics out of the form and resubmits the same change', async () => {
  const message = "Error invoking remote method 'drawing': Error: CAD DWG 转换与回读失败，Traceback\nFile delivery.py"
  cadDrawing.mockRejectedValueOnce(new Error(message)).mockResolvedValueOnce(undefined)
  render(<FlangeEdit {...props} recipe={blind} />)
  click('修改孔组')
  change('凸台高度 (mm)', '3')
  click('生成新版')
  expect((await screen.findByRole('alert')).textContent).toBe('DWG 转换或回读失败，请重试。')
  expect(screen.getByLabelText('凸台高度 (mm)')).toHaveProperty('value', '3')
  click('生成新版')
  await screen.findByRole('button', { name: '修改孔组' })
  expect(cadDrawing.mock.calls[1]).toEqual(cadDrawing.mock.calls[0])
})

it('inherits an unmodified RF on a hole change and displays additions, removals and dimension changes', async () => {
  const view = render(<FlangeEdit {...props} recipe={blind} />)
  click('修改孔组')
  change('新孔数', '6')
  click('生成新版')
  await screen.findByRole('button', { name: '修改孔组' })
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({ ...request, holeCount: 6 })
  const plain = { ...blind, raisedFace: undefined }
  view.rerender(<FlangeChanges before={plain} after={blind} added={0} removed={0} />)
  expect(screen.getByText('凸台密封面 RF 无 → 正面 Ø125 高 4 mm')).toBeDefined()
  view.rerender(<FlangeChanges before={blind} after={plain} added={0} removed={0} />)
  expect(screen.getByText('凸台密封面 RF 正面 Ø125 高 4 mm → 无')).toBeDefined()
  const resized = { ...blind, raisedFace: { ...raisedFace, height: 3, diameter: 118 } }
  view.rerender(<FlangeChanges before={blind} after={resized} added={0} removed={0} />)
  expect(screen.getByText('凸台直径 Ø125 → Ø118 mm')).toBeDefined()
  expect(screen.getByText('凸台高度 4 → 3 mm')).toBeDefined()
})

it('keeps a legacy bored end view free of RF labels and extra circles', async () => {
  cadDrawing.mockResolvedValue({ drawingId: jobId, rating: null })
  render(<FlangeWorkspace {...props} initial={first} versions={[first]} />)
  click('查看图纸')
  await screen.findByText('法兰端视图')
  expect(screen.getByText('内孔')).toBeDefined()
  expect(screen.queryByText(/凸台|盲法兰/u)).toBeNull()
  expect(document.querySelector('.halv-flange-part > svg > circle[r="50"]')).toBeTruthy()
  expect(screen.queryByRole('img', { name: 'A-A 全剖' })).toBeNull()
})

it('aligns opposite RF faces to the base back even when CAD shifts a tall boss for annotation clearance', async () => {
  const parent = { ...first, flange: { drawingId: jobId, recipe: blind } }
  const child = { ...first, jobId: nextId, flange: { drawingId: jobId, parentId: jobId, recipe: revised } }
  cadDrawing.mockResolvedValue({ drawingId: nextId, rating: null })
  render(<FlangeWorkspace {...props} initial={child} versions={[parent, child]} />)
  click('查看图纸')
  await screen.findByText('盲法兰端视图与 A-A 全剖')
  expect(screen.getByText('盲法兰')).toBeDefined()
  expect(screen.queryByText('内孔')).toBeNull()
  expect(screen.getByText('基体净厚')).toBeDefined()
  click('对比原版')
  expect(screen.getByText('凸台密封面 RF 正面 Ø125 高 4 mm → 背面 Ø115 高 12 mm')).toBeDefined()
  const ends = document.querySelectorAll('.halv-flange-part > svg')
  expect(ends).toHaveLength(2)
  const cuts = screen.getAllByRole('img', { name: 'A-A 全剖' })
  expect(cuts).toHaveLength(2)
  for (const [index, part] of [blind, revised].entries()) {
    const end = ends.item(index)
    expect(end.querySelectorAll(':scope > circle')).toHaveLength(3)
    const ring = end.querySelector('[data-feature-id="raised-face"]')
    expect(ring?.getAttribute('r')).toBe(String(part.raisedFace.diameter / 2))
    expect(ring?.getAttribute('stroke-dasharray')).toBe(index === 0 ? null : '4 2')
    const section = flangeSection(part)
    const cut = cuts[index]
    if (!section || !cut) throw new Error('Missing A-A section')
    expect(cut.getAttribute('viewBox')).toBe([-100, -section.backY - 12, 200, 40].join(' '))
    expect(Array.from(cut.querySelectorAll('polygon'), polygon => polygon.getAttribute('points')))
      .toEqual(section.regions.map(region => region.points.map(point => point.join(',')).join(' ')))
  }
  // jsdom drops container units from the CSSOM. Observe the values React writes to each sheet.
  const sheets = document.querySelectorAll<HTMLElement>('.halv-flange-sheet')
  expect(sheets).toHaveLength(2)
  const left = vi.spyOn(sheets.item(0).style, 'width', 'set')
  const right = vi.spyOn(sheets.item(1).style, 'width', 'set')
  click('放大')
  click('缩小')
  expect(left.mock.calls).toHaveLength(2)
  expect(left.mock.calls).toEqual(right.mock.calls)
  const widths = left.mock.calls.map(([width]) => Number(/min\(([\d.]+)cqw/u.exec(width)?.[1]))
  expect(widths[0]).toBeGreaterThan(widths[1] ?? 0)
  left.mockRestore()
  right.mockRestore()
  click('原版通孔 2')
  expect(button('通孔 2').getAttribute('aria-pressed')).toBe('true')
})
