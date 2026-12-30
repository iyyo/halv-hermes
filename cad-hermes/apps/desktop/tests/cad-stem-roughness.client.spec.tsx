// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { inspectionSheet } from '../src/cad-inspection-contract.ts'
import { stemInspection, stemRecipe } from '../src/cad-stem-manifest.ts'
import { stemSurfaces } from '../src/cad-stem-surfaces.ts'
import { surfaceGeometry } from '../src/cad-surface-geometry.ts'
import { InspectionFields } from '../src/client/cad-inspection-fields.tsx'
import { StemEdit } from '../src/client/cad-stem-edit.tsx'
import { previewSegment, segmentValues } from '../src/client/cad-stem-edit-values.ts'
import { inspectionProjection } from '../src/client/cad-stem-inspection-geometry.ts'
import { StemInspectionView } from '../src/client/cad-stem-inspection-view.tsx'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const left = { length: 50, diameter: 30, square: { side: 14, length: 18, angleDegrees: 0 } }
const middle = { length: 90, diameter: 40, designation: 'k6',
  slot: { face: 'front', width: 8, totalLength: 36, depth: 4, offset: 20, original: '槽宽 8' } }
const right = { length: 40, diameter: 24 }
const roughness = { parameter: 'Ra', value: 1.6, unit: 'μm', removal: 'required', original: 'Ra1.60' }
const plain = stemRecipe.parse({ units: 'mm', segments: [left, middle, right] })
const annotated = stemRecipe.parse({ units: 'mm', segments: [left, { ...middle, roughness }, right] })
const valueLabel = '粗糙度值 (μm)'
const needsAnimate = !('animate' in Element.prototype)

beforeEach(() => {
  if (needsAnimate) Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: () => ({
    cancel: vi.fn(), finish: vi.fn(), finished: Promise.resolve(), playState: 'finished', onfinish: null,
  }) })
})
afterEach(() => {
  if (needsAnimate) Reflect.deleteProperty(Element.prototype, 'animate')
})

function editor(jobId: string, recipe = plain) {
  return <StemEdit key={jobId} api={{ cadDrawing }} sessionId="surface" jobId={jobId} recipe={recipe} busy={false} />
}

async function choose(name: string, option: string | RegExp) {
  const trigger = screen.getByRole('combobox', { name })
  act(() => { trigger.focus() })
  fireEvent.click(trigger)
  const target = await screen.findByRole('option', { name: option })
  const popup = screen.getByRole('listbox')
  fireEvent.pointerEnter(target, { pointerType: 'mouse' })
  fireEvent.pointerDown(target, { pointerType: 'mouse', button: 0 })
  fireEvent.click(target, { detail: 1 })
  await waitFor(() => {
    expect(trigger.getAttribute('aria-expanded'), name).toBe('false')
    expect(trigger.textContent, name).toMatch(option)
    expect(screen.queryByRole('listbox')).toBeNull()
    // Base UI keeps options mounted for keyboard typeahead after the trigger gains focus.
    if (popup.isConnected) expect(popup.closest('[hidden]')).not.toBeNull()
  })
}

function fill(value: string) {
  fireEvent.change(screen.getByLabelText(valueLabel), { target: { value } })
}

async function submit(jobId: string, changes: object) {
  click('生成新版')
  await screen.findByRole('button', { name: '轴段与公差' })
  const requestId: unknown = expect.any(String)
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({
    action: 'stem-revise', sessionId: 'surface', jobId, requestId,
    index: 1, length: 90, diameter: 40, ...changes,
  })
}

it('键槽段可独立新增粗糙度，按图纸与轴段恢复草稿并校验 μm 精度', async () => {
  const view = render(editor('add'))
  click('轴段与公差')
  expect(screen.getByRole('combobox', { name: '外圆粗糙度' }).textContent).toContain('无')
  expect(screen.queryByLabelText(valueLabel)).toBeNull()
  await choose('外圆粗糙度', 'Ra')
  expect(screen.getByRole('alert').textContent).toContain('请填写外圆粗糙度值')
  expect(screen.getByRole('combobox', { name: '材料去除方式' }).textContent).toContain('未指定')
  for (const value of ['0', '-1', '1000000.000001', '1.1234567']) {
    fill(value)
    expect(screen.getByRole('alert').textContent).toContain('1000000 μm，最多六位小数')
    expect(button('生成新版')).toHaveProperty('disabled', true)
  }
  fill('1000000')
  expect(button('生成新版')).toHaveProperty('disabled', false)
  fill('0.000001')
  await choose('材料去除方式', '禁止去除材料')
  await choose('选择轴段', /轴段 1/u)
  expect(screen.queryByLabelText(valueLabel)).toBeNull()
  await choose('选择轴段', /轴段 2/u)
  view.rerender(editor('other', annotated))
  click('轴段与公差')
  expect(screen.getByLabelText(valueLabel)).toHaveProperty('value', '1.6')
  click('取消')
  view.rerender(editor('add'))
  expect(screen.getByLabelText(valueLabel)).toHaveProperty('value', '0.000001')
  expect(screen.getByLabelText('槽宽 (mm)')).toHaveProperty('value', '8')
  await submit('add', { roughness: { parameter: 'Ra', value: 0.000001, unit: 'μm', removal: 'prohibited' } })
})

it('改回原值后继承原注法，只提交同段的键槽修改', async () => {
  render(editor('retain', annotated))
  click('轴段与公差')
  const summary = screen.getByRole('button', { name: /原图参数.*外圆 Ra 1.6 μm/u })
  expect(summary.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByText(/原正面键槽宽/u)).toBeNull()
  expect(screen.queryByText('外圆粗糙度原注法 · Ra1.60')).toBeNull()
  fill('3.2')
  fireEvent.click(summary)
  expect(screen.getByText('原段长 90 mm · 原轴径 Ø40 mm')).toBeDefined()
  expect(screen.getByText(/原正面键槽宽 8 mm/u)).toBeDefined()
  expect(screen.getByText('原注法 · 槽宽 8')).toBeDefined()
  expect(screen.getByText('原外圆粗糙度 Ra 1.6 μm · 要求去除材料')).toBeDefined()
  expect(screen.getByText('外圆粗糙度原注法 · Ra1.60')).toBeDefined()
  click('原图参数')
  expect(screen.queryByText('原注法 · 槽宽 8')).toBeNull()
  expect(screen.getByLabelText(valueLabel)).toHaveProperty('value', '3.2')
  fill('1.600')
  expect(button('生成新版')).toHaveProperty('disabled', true)
  fireEvent.change(screen.getByLabelText('槽宽 (mm)'), { target: { value: '9' } })
  await submit('retain', { slot: { ...middle.slot, width: 9 } })
})

it('切换 Rz 清除旧原注法，选择无显式删除外圆粗糙度', async () => {
  const view = render(editor('replace', annotated))
  click('轴段与公差')
  await choose('外圆粗糙度', 'Rz')
  await submit('replace', { roughness: { parameter: 'Rz', value: 1.6, unit: 'μm', removal: 'required' } })
  cadDrawing.mockClear()
  view.rerender(editor('remove', annotated))
  click('轴段与公差')
  await choose('外圆粗糙度', '无')
  expect(screen.queryByLabelText(valueLabel)).toBeNull()
  expect(screen.queryByRole('combobox', { name: '材料去除方式' })).toBeNull()
  await submit('remove', { roughness: null })
})

it('仅修改值或去除方式时，预览与提交同步清除旧注法', () => {
  const segment = annotated.segments[1]!
  const values = segmentValues(segment)
  expect(previewSegment(annotated, 1, values).segment?.roughness).toEqual(roughness)
  for (const patch of [{ roughnessValue: '0.8' }, { removal: 'unspecified' }] as const) {
    const preview = previewSegment(annotated, 1, { ...values, ...patch })
    expect(preview.segment?.roughness).toBeDefined()
    expect(preview.segment?.roughness).not.toHaveProperty('original')
    expect(preview.changes?.roughness).toEqual(preview.segment?.roughness)
  }
})

function surfaceSheet(recipe = annotated) {
  const manifest = stemInspection(recipe, 'stem')
  const row = manifest.characteristics.find(entry => entry.dimensionId === 'segment-2-roughness')
  if (!row) throw new Error('缺少外圆粗糙度特性')
  return inspectionSheet.parse({ ...manifest, part: 'stem', characteristics: [{
    ...row, views: ['主视图'], toleranceSource: null, readback: { handle: 'B4', value: row.nominal, anchor: [84, 37.5] },
    positions: row.positions.map(position => ({ ...position, label: '轴段 2' })),
  }] })
}

it.each(['unspecified', 'prohibited'])('短轴段错层引出 Rz，视口容纳完整符号和文字 %s', (removal) => {
  const recipe = stemRecipe.parse({ units: 'mm', segments: [
    { diameter: 20, length: 6 }, { diameter: 30, length: 8, roughness: { ...roughness, parameter: 'Rz', value: 0.000001, removal } },
    { diameter: 24, length: 6, roughness },
  ] })
  const item = surfaceSheet(recipe).characteristics[0]!
  const { surfaces } = stemSurfaces(inspectionProjection(recipe))
  const entity = surfaces.find(row => row.entity.id === item.dimensionId)!.entity
  const { lines, circle, insert, text } = surfaceGeometry(entity)
  const { container } = render(<StemInspectionView recipe={recipe} item={item} position={item.positions[0]} onSegment={vi.fn()} />)
  const mark = screen.getByRole('img')
  const strokes = Array.from(mark.querySelectorAll('line'), line =>
    ['x1', 'y1', 'x2', 'y2'].map(key => Number(line.getAttribute(key))))
  expect(strokes).toEqual(lines.map(pair => pair.flat()))
  const ring = mark.querySelector('circle')
  if (circle) {
    expect(['cx', 'cy', 'r'].map(key => Number(ring?.getAttribute(key)))).toEqual([...circle.center, circle.radius])
  } else expect(ring).toBeNull()
  expect(container.querySelectorAll('text')).toHaveLength(1)
  const label = screen.getByText(text)
  expect(label.getAttribute('transform')).toBe('scale(1 -1)')
  expect(Number(label.getAttribute('x'))).toBe(insert[0])
  expect(Number(label.getAttribute('y'))).toBe(-insert[1])
  expect(Number(label.getAttribute('font-size'))).toBe(entity.height)
  const box = container.querySelector('svg')!.getAttribute('viewBox')!.split(' ').map(Number)
  expect(box[0]! + box[2]!).toBeGreaterThan(Math.max(...lines.flat().map(([x]) => x)))
  expect(-box[1]!).toBeGreaterThan(insert[1] + entity.height)
})

it('TEXT 图纸标注值与现场实测分开显示，保留单个测点、文字句柄及锚点', () => {
  const sheet = surfaceSheet()
  const item = sheet.characteristics[0]!
  const props = { sheet, item, position: item.positions[0], onItem: vi.fn(), onPosition: vi.fn() }
  const view = render(<InspectionFields {...props} />)
  const detail = (label: string) => screen.getByText(label, { selector: 'dt' }).nextElementSibling?.textContent
  expect(detail('图纸标注值')).toBe('1.6 μm')
  expect(screen.queryByText('CAD 回读')).toBeNull()
  expect(detail('现场实测')).toBe('未测')
  expect(detail('测点')).toBe('轴段 2')
  click('来源依据')
  expect(detail('原注法')).toBe('Ra1.60')
  expect(detail('句柄')).toBe('B4')
  expect(detail('标注点 X / Y')).toBe('84 / 37.5 mm')
  view.rerender(<InspectionFields {...props} item={{ ...item, readback: null }} />)
  expect(detail('图纸标注值')).toBe('待回读')
  expect(screen.queryByText('B4')).toBeNull()
})
