// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { inspectionSheet } from '../src/cad-inspection-contract.ts'
import { stemInspection, type StemRecipe } from '../src/cad-stem-manifest.ts'
import { StemEdit } from '../src/client/cad-stem-edit.tsx'
import { previewSegment, segmentValues } from '../src/client/cad-stem-edit-values.ts'
import { stemDelta } from '../src/client/cad-stem-delta.ts'
import { StemInspectionView } from '../src/client/cad-stem-inspection-view.tsx'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const original = '2×B2.5/8 中心孔，工作锥大径6.3，端面至圆柱末端深7，钻尖深0.75'
const hole = { form: 'B', diameter: 2.5, outerDiameter: 8, seatDiameter: 6.3, depth: 7, tipDepth: 0.75 } as const
const centerHole = { ...hole, original }
const left = { length: 40, diameter: 30 }
const right = { length: 60, diameter: 24 }
const roughness = { parameter: 'Ra', value: 1.6, unit: 'μm', removal: 'required' } as const
const recipe: StemRecipe = { units: 'mm', segments: [{ ...left, centerHole, roughness }, { ...right, centerHole }] }
const needsAnimate = !('animate' in Element.prototype)
beforeEach(() => {
  if (needsAnimate) Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: () => ({
    cancel: vi.fn(), finish: vi.fn(), finished: Promise.resolve(), playState: 'finished', onfinish: null,
  }) })
})
afterEach(() => {
  if (needsAnimate) Reflect.deleteProperty(Element.prototype, 'animate')
})

function open(jobId: string, sample = recipe) {
  render(<StemEdit api={{ cadDrawing }} jobId={jobId} recipe={sample} busy={false} sessionId="stem" />)
  click('轴段与公差')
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

function fill(field: string, value: string) {
  fireEvent.change(screen.getByLabelText(field + ' (mm)'), { target: { value } })
}

it('替换方头时显式移除，五项齐全后预览剖面，钻尖深度必须为正', async () => {
  open('add-center', { units: 'mm', segments: [{ ...left, square: { side: 10, length: 15, angleDegrees: 0 } }, right] })
  await choose('轴段特征', 'B 型中心孔')
  expect(screen.getByRole('alert').textContent).toContain('中心孔小径')
  fill('中心孔小径', '2.5')
  fill('保护锥大径', '8')
  fill('工作锥大径', '6.3')
  fill('端面至圆柱末端深度', '7')
  expect(screen.getByRole('alert').textContent).toContain('钻尖深度')
  expect(screen.queryByPlaceholderText('平底填 0')).toBeNull()
  fill('钻尖深度', '0')
  expect(button('生成新版')).toHaveProperty('disabled', true)
  expect(screen.queryByRole('img', { name: /中心孔剖面/u })).toBeNull()
  fill('钻尖深度', '0.75')
  expect(screen.getByRole('img', { name: '左端中心孔剖面预览' }).querySelector('[data-layer="SECTION"]')).toBeTruthy()
  expect(screen.getByText(/含钻尖总深 7.75 mm/u)).toBeDefined()
  click('生成新版')
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({
    action: 'stem-revise', jobId: 'add-center', sessionId: 'stem', requestId: expect.any(String) as unknown,
    index: 0, ...left, centerHole: hole, square: null,
  })
})

it('两端独立编辑，切换轴段保留草稿，右端提交保留原注法', async () => {
  open('edit-center')
  fill('钻尖深度', '0.8')
  await choose('选择轴段', /轴段 2/u)
  expect(screen.getByRole('img', { name: '右端中心孔剖面预览' })).toBeDefined()
  expect(screen.getByLabelText('钻尖深度 (mm)')).toHaveProperty('value', '0.75')
  fill('钻尖深度', '0.9')
  await choose('选择轴段', /轴段 1/u)
  expect(screen.getByLabelText('钻尖深度 (mm)')).toHaveProperty('value', '0.8')
  await choose('选择轴段', /轴段 2/u)
  click('生成新版')
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({
    action: 'stem-revise', jobId: 'edit-center', sessionId: 'stem', requestId: expect.any(String) as unknown,
    index: 1, ...right, centerHole: { ...centerHole, tipDepth: 0.9 },
  })
})

it('改段长省略未变的中心孔，移除只发 null，外圆粗糙度继承', () => {
  const values = segmentValues({ ...left, centerHole, roughness })
  expect(previewSegment(recipe, 0, { ...values, length: '41' }).changes).toEqual({ index: 0, ...left, length: 41 })
  const removed = previewSegment(recipe, 0, { ...values, choice: 'none' })
  expect(removed.changes).toEqual({ index: 0, ...left, centerHole: null })
  expect(removed.segment?.roughness).toEqual(roughness)
})

it.each([
  ['outerDiameter', '30'], ['seatDiameter', '8'], ['diameter', '6.3'],
  ['depth', '3.7'], ['tipDepth', '33'], ['tipDepth', '0.0001'],
])('非法尺寸 %s=%s 阻止提交和预览', (key, value) => {
  const values = segmentValues({ ...left, centerHole, roughness })
  const inputs = { centerHole: { ...values.inputs.centerHole, [key]: value } }
  expect(previewSegment(recipe, 0, { ...values, inputs })).toEqual({ error: expect.any(String) as unknown })
})

it('对比按端别展示移除和五个尺寸的独立变化', () => {
  const revised = { ...centerHole, diameter: 3, outerDiameter: 9, seatDiameter: 7, depth: 8, tipDepth: 1 }
  const rows = stemDelta(recipe, { units: 'mm', segments: [{ ...left, roughness }, { ...right, centerHole: revised }] })
  expect(rows[0]).toContain('移除左端 B 型中心孔')
  expect(rows.filter(row => row.includes('右端 B 型中心孔'))).toHaveLength(5)
  expect(rows.at(-1)).toContain('钻尖深度 0.75 mm → 1 mm')
})

it.each([1, 2])('轴段 %i 的五项检验分别落在自身剖面和对应尺寸线上', (index) => {
  const sheet = stemInspection(recipe, 'stem')
  const featureId = `stem-detail-${index}-centerHole`
  const items = sheet.characteristics.filter(row => row.featureId === featureId)
  expect(items).toHaveLength(5)
  for (const row of items) {
    const item = inspectionSheet.shape.characteristics.element.parse({
      ...row, readback: null, toleranceSource: null, views: ['详图'],
      positions: row.positions.map(point => ({ ...point, label: '中心孔' })),
    })
    const view = render(<StemInspectionView recipe={recipe} item={item} position={item.positions[0]} onSegment={vi.fn()} />)
    const mark = screen.getByRole('img')
    expect(mark.getAttribute('aria-label')).toContain((index === 1 ? '左端' : '右端') + 'B 型中心孔 · ' + item.name)
    expect(mark.getAttribute('data-dimension-id')).toBe(featureId + '-' + row.parameter + '-dimension')
    expect(mark.querySelector('[data-entity-id="' + featureId + '-section"]')).toBeTruthy()
    const line = mark.querySelector('polyline[stroke-width="2"]')?.getAttribute('points')
    if (!line) throw new Error('缺少中心孔尺寸线')
    const [, first, last] = line.split(' ').map(pair => pair.split(',').map(Number))
    if (!first || !last) throw new Error('缺少尺寸界线')
    const dx = last[0]! - first[0]!
    const dy = last[1]! - first[1]!
    expect(Math.hypot(dx, dy)).toBeCloseTo(item.nominal, 8)
    if (row.parameter === 'depth' || row.parameter === 'tipDepth') expect(Math.sign(dx)).toBe(index === 1 ? 1 : -1)
    view.unmount()
  }
})
