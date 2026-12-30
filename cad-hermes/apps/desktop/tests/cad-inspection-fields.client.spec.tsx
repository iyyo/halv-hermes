// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { inspectionSheet, type InspectionItem, type InspectionPosition, type InspectionSheet } from '../src/cad-inspection-contract.ts'
import { stemInspection, stemRecipe } from '../src/cad-stem-manifest.ts'
import { InspectionFields } from '../src/client/cad-inspection-fields.tsx'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

workspaceApi()
const needsAnimate = !('animate' in Element.prototype)
beforeEach(() => {
  if (needsAnimate) Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: () => ({
    cancel: vi.fn(), finish: vi.fn(), finished: Promise.resolve(), playState: 'finished', onfinish: null,
  }) })
})
afterEach(() => {
  if (needsAnimate) Reflect.deleteProperty(Element.prototype, 'animate')
})

const shaft: InspectionItem = {
  id: 'stem/segment-2-diameter', featureId: 'segment-2', name: '轴段 2轴径', statement: '轴段 2轴径 Ø40 k6 mm',
  unit: 'mm', nominal: 40, reference: false, designation: 'k6', lowerLimit: 40.002, upperLimit: 40.018,
  source: { path: 'stem.segments[1].diameter', original: 'Ø40 k6', status: '待核对原始要求' },
  review: '待工程复核', toleranceSource: 'S01 用户手册照片 · 轴 k6 · (30, 50] mm 列，来源待核',
  views: ['主视图'], dimensionId: 'segment-2-diameter',
  readback: { handle: 'A5', value: 40.00001, anchor: [95, -20] },
  positions: [{ id: 'stem/segment-2-diameter/segment-2', instanceId: 'segment-2', label: '轴段 2' }],
}
const total: InspectionItem = {
  ...shaft, id: 'stem/total-length', featureId: 'stem', name: '总长（参考）', statement: '总长（参考） 180 mm',
  nominal: 180, reference: true, designation: null, lowerLimit: null, upperLimit: null, toleranceSource: null,
  source: { path: 'stem.segments[*].length', original: null, status: '待核对原始要求' },
  dimensionId: 'total-length', readback: null, positions: [],
}
const sheet: InspectionSheet = {
  drawingId: 'stem', versionId: 'stem-v1', ruleVersion: 'stem-profile/1', part: 'stem', characteristics: [shaft, total],
}

function selected(item: InspectionItem, current = sheet) {
  return { sheet: current, item, position: item.positions[0], onItem: vi.fn(), onPosition: vi.fn() }
}

function detail(label: string) {
  return screen.getByText(label, { selector: 'dt' }).nextElementSibling?.textContent
}

async function choose(name: string, label: string) {
  fireEvent.click(screen.getByRole('combobox', { name }))
  const option = await screen.findByRole('option', { name: label })
  const popup = screen.getByRole('listbox')
  fireEvent.pointerDown(option, { pointerType: 'mouse', button: 0 })
  fireEvent.click(option, { detail: 1 })
  await waitFor(() => { expect(popup.isConnected).toBe(false) })
}

it('keeps sample limits, an independent DWG value and unmeasured status distinct', () => {
  render(<InspectionFields {...selected(shaft)} />)
  expect(screen.getByText(shaft.statement)).toBeDefined()
  expect(detail('名义值')).toBe('40 mm')
  expect(detail('CAD 回读')).toBe('40.00001 mm')
  expect(detail('公差')).toContain('k6')
  expect(screen.getByText('样例待核')).toBeDefined()
  expect(detail('下限')).toBe('40.002 mm')
  expect(detail('上限')).toBe('40.018 mm')
  expect(detail('现场实测')).toBe('未测')
  expect(detail('测点')).toBe('轴段 2')
  expect(screen.queryByRole('combobox', { name: '测点' })).toBeNull()
  expect(screen.queryByText(shaft.dimensionId)).toBeNull()
  click('来源依据')
  expect(detail('原注法')).toBe(shaft.source.original)
  expect(detail('参数来源')).toBe(shaft.source.path)
  expect(detail('公差来源')).toBe(shaft.toleranceSource)
  expect(detail('图元')).toBe(shaft.dimensionId)
  expect(detail('句柄')).toBe('A5')
  expect(detail('标注点 X / Y')).toBe('95 / -20 mm')
  expect(detail('视图')).toBe('主视图')
  expect(detail('规则版本')).toBe(sheet.ruleVersion)
  expect(detail('复核状态')).toBe(shaft.review)
  click('来源依据')
  expect(screen.queryByText('A5')).toBeNull()
})

it('distinguishes a 45° chamfer callout from an independent CAD angle measurement', () => {
  const item: InspectionItem = {
    ...shaft, name: '倒角角度', statement: '左端外圆倒角 2×45°', unit: '°', nominal: 45,
    dimensionId: 'stem-detail-1-chamfer-note-1', textOnly: true, readback: null,
    lowerLimit: null, upperLimit: null, designation: null, toleranceSource: null,
  }
  render(<InspectionFields {...selected(item, { ...sheet, characteristics: [item] })} />)
  expect(detail('标注方式')).toBe('详图角度文字标注')
  expect(screen.queryByText('CAD 回读')).toBeNull()
  expect(detail('现场实测')).toBe('未测')
})

it('drops previous evidence when the next revision has no reading or resolved tolerance', () => {
  const view = render(<InspectionFields {...selected(shaft)} />)
  click('来源依据')
  const item = { ...shaft, statement: '轴段 2轴径 Ø42 K6 mm', nominal: 42, designation: 'K6', readback: null,
    source: { ...shaft.source, original: null }, lowerLimit: null, upperLimit: null, toleranceSource: null }
  view.rerender(<InspectionFields {...selected(item, { ...sheet, versionId: 'stem-v2', characteristics: [item] })} />)
  expect(detail('名义值')).toBe('42 mm')
  expect(detail('CAD 回读')).toBe('待回读')
  expect(detail('公差')).toContain('K6')
  expect(screen.getByText('待核')).toBeDefined()
  expect(screen.queryByText('样例待核')).toBeNull()
  expect(screen.queryByText('40.018 mm')).toBeNull()
  expect(screen.queryByText('A5')).toBeNull()
  expect(screen.queryByText('Ø40 k6')).toBeNull()
  expect(screen.getByText('待核对原始要求')).toBeDefined()
})

it('navigates with the original characteristic IDs and keeps reference lengths out of measurement', async () => {
  const props = selected(shaft)
  const view = render(<InspectionFields {...props} />)
  expect(button('上一项')).toHaveProperty('disabled', true)
  click('下一项')
  expect(props.onItem).toHaveBeenCalledExactlyOnceWith(total.id)
  expect(detail('名义值')).toBe('40 mm')
  view.rerender(<InspectionFields {...props} item={total} position={undefined} />)
  expect(button('下一项')).toHaveProperty('disabled', true)
  expect(screen.getByText('参考尺寸')).toBeDefined()
  expect(detail('CAD 回读')).toBe('待回读')
  expect(screen.queryByText('测点')).toBeNull()
  expect(screen.queryByText('未测')).toBeNull()
  await choose('检验特性', shaft.name)
  expect(props.onItem).toHaveBeenNthCalledWith(2, shaft.id)
  expect(props.onPosition).not.toHaveBeenCalled()
})

it('selects a counterbore by measurement ID and updates coordinates only from the workspace', async () => {
  const first: InspectionPosition = { id: 'depth/c1', instanceId: 'c1', holeId: 'h1', label: '沉孔 1', center: [75, 0] }
  const second: InspectionPosition = { id: 'depth/c2', instanceId: 'c2', holeId: 'h2', label: '沉孔 2', center: [0, 75] }
  const item: InspectionItem = {
    ...total, id: 'depth', featureId: 'counterbores', name: '沉孔深度', statement: '圆柱沉孔深度 5 mm，自正面起算',
    nominal: 5, reference: false, positions: [first, second], views: ['端视图', 'A-A 全剖'],
    source: { ...total.source, path: 'flange.recipe.counterbore.depth' }, dimensionId: 'counterbore-depth-dimension',
  }
  const props = selected(item, { drawingId: 'flange', versionId: 'flange-v1', part: 'flange',
    ruleVersion: 'flange-section/1', characteristics: [item] })
  const view = render(<InspectionFields {...props} />)
  await choose('测点', second.label)
  expect(props.onPosition).toHaveBeenCalledExactlyOnceWith(second.id)
  expect(props.onItem).not.toHaveBeenCalled()
  expect(detail('圆心 X / Y')).toBe('75 / 0 mm')
  view.rerender(<InspectionFields {...props} position={second} />)
  expect(detail('圆心 X / Y')).toBe('0 / 75 mm')
  expect(screen.getByRole('combobox', { name: '测点' }).textContent).toContain(second.label)
  click('来源依据')
  expect(detail('视图')).toBe('端视图、A-A 全剖')
})

it('keeps a zero degree note pending and preserves a numeric zero reading', () => {
  const item: InspectionItem = {
    ...total, id: 'stem/angleDegrees', name: '方头转角', statement: '方头转角 0°', unit: '°', nominal: 0,
    reference: false, dimensionId: 'square-note-1', positions: [{ id: 'angle/square', instanceId: 'square', label: '方头' }],
  }
  const view = render(<InspectionFields {...selected(item, { ...sheet, characteristics: [item] })} />)
  expect(detail('名义值')).toBe('0°')
  expect(detail('CAD 回读')).toBe('待回读')
  const measured: InspectionItem = { ...shaft, readback: { value: 0, handle: 'AF', anchor: [0, 0] } }
  view.rerender(<InspectionFields {...selected(measured, { ...sheet, characteristics: [measured] })} />)
  expect(detail('CAD 回读')).toBe('0 mm')
  expect(detail('现场实测')).toBe('未测')
})

it('distinguishes matching keyway names by detail view and selects the original ID', async () => {
  const slots = [1, 3].map(index => ({
    ...total, id: `stem/slot-${index}/width`, featureId: `slot-${index}`, dimensionId: `slot-${index}-width-dimension`,
    reference: false, nominal: 8, name: '槽宽', statement: `轴段 ${index} · 轴向长圆键槽 · 槽宽 8 mm`,
    views: ['主视图', `轴段 ${index} · 轴向长圆键槽`],
  }))
  const props = selected(shaft, { ...sheet, characteristics: [shaft, ...slots] })
  render(<InspectionFields {...props} />)
  await choose('检验特性', '槽宽 · 轴段 3 · 轴向长圆键槽')
  expect(props.onItem).toHaveBeenCalledExactlyOnceWith('stem/slot-3/width')
})

it.each([{ value: 6.799999999999999, text: '6.8 mm' }, { value: 6.800000001, text: '6.800000001 mm' }])(
  '回读 $value 只消除浮点尾差，保留原始读数、名义值和极限尺寸', ({ value, text }) => {
    const item: InspectionItem = {
      ...shaft, nominal: 6.8000000001, lowerLimit: 6.7999999999, upperLimit: 6.8000000002,
      readback: { value, handle: 'B1', anchor: [0, 0] },
    }
    render(<InspectionFields {...selected(item, { ...sheet, characteristics: [item] })} />)
    expect(detail('CAD 回读')).toBe(text)
    expect(item.readback?.value).toBe(value)
    expect(detail('名义值')).toBe('6.8000000001 mm')
    expect(detail('下限')).toBe('6.7999999999 mm')
    expect(detail('上限')).toBe('6.8000000002 mm')
  })

it('从实际阀杆清单区分两端同规格内螺纹的底孔直径', async () => {
  const thread = { kind: 'internal', diameter: 8, pitch: 1.25, grade: '6H', hand: 'right', length: 12,
    drillDiameter: 6.8, drillDepth: 16, tipDepth: 0 }
  const segments = [{ diameter: 30, length: 50, thread }, { diameter: 40, length: 90 }, { diameter: 24, length: 40, thread }]
  const manifest = stemInspection(stemRecipe.parse({ units: 'mm', segments }), 'stem')
  const views = new Map(manifest.views.map(view => [view.id, view.name]))
  const features = new Map(manifest.features.map(feature => [feature.id, feature.name]))
  const characteristics = manifest.characteristics.map(row => ({
    ...row, readback: null, toleranceSource: null,
    views: ('viewIds' in row ? row.viewIds : [row.viewId]).map(id => views.get(id)),
    positions: row.positions.map(point => ({ ...point, label: features.get(row.featureId) })),
  }))
  const current = inspectionSheet.parse({ ...manifest, part: 'stem', characteristics })
  const left = current.characteristics.find(row => row.name === '底孔直径')
  if (!left) throw new Error('缺少底孔直径')
  const props = selected(left, current)
  render(<InspectionFields {...props} />)
  expect(screen.getByRole('combobox', { name: '检验特性' }).textContent).toContain('底孔直径 · 轴段 1 · 左端内螺纹')
  await choose('检验特性', '底孔直径 · 轴段 3 · 右端内螺纹')
  expect(props.onItem).toHaveBeenCalledExactlyOnceWith('stem/stem-detail-3-thread-internal/drillDiameter')
})
