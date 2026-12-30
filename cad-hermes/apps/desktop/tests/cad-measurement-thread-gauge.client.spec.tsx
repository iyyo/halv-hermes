// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { inspectionSheet, type InspectionItem } from '../src/cad-inspection-contract.ts'
import { measurementDesignOf, measurementRequest } from '../src/cad-measurement-contract.ts'
import { stemInspection, stemRecipe } from '../src/cad-stem-manifest.ts'
import { MeasurementEntry } from '../src/client/cad-measurement-entry.tsx'
import { button, click, jobId, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const api = { cadDrawing }
const manifest = stemInspection(stemRecipe.parse({ units: 'mm', segments: [
  { diameter: 30, length: 50, thread: {
    kind: 'internal', diameter: 8, pitch: 1.25, grade: '5H', hand: 'right', length: 12,
    drillDiameter: 6.8, drillDepth: 16, tipDepth: 2,
  } },
  { diameter: 24, length: 40, thread: {
    kind: 'external', diameter: 24, pitch: 2, grade: '6g', hand: 'left', length: 16, rootDiameter: 21,
  } },
] }), jobId)
const sheet = inspectionSheet.parse({
  ...manifest, part: 'stem', characteristics: manifest.characteristics.map(row => ({
    ...row, readback: null, toleranceSource: null, views: ['主视图'],
    positions: row.positions.map(point => ({ ...point, label: row.name })),
  })),
})
const plug = '使用螺纹塞规'
const ring = '使用螺纹环规'
const numeric = '实测值 (mm)'
const needsAnimate = !('animate' in Element.prototype)

beforeEach(() => {
  if (needsAnimate) Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: () => ({
    cancel: vi.fn(), finish: vi.fn(), finished: Promise.resolve(), playState: 'finished', onfinish: null,
  }) })
  cadDrawing.mockImplementation(async (raw) => {
    const request = measurementRequest.parse(raw)
    const { action, sessionId: _session, ...target } = request
    if (action === 'measurement-history') return { ...target, total: 0, rows: [] }
    const item = sheet.characteristics.find(row => row.id === request.itemId)
    const point = item?.positions.find(row => row.id === request.positionId)
    if (!item || !point) throw new Error('测点与图纸不符')
    return { ...target, id: randomUUID(), design: measurementDesignOf(sheet, item, point),
      operatorId: '12', createdAt: '2026-12-27T09:00:00Z', reason: 'UNKNOWN_CALIBRATION' }
  })
})

afterEach(() => {
  if (needsAnimate) Reflect.deleteProperty(Element.prototype, 'animate')
})

function characteristic(path: string) {
  const item = sheet.characteristics.find(row => row.source.path === 'stem.segments' + path)
  if (!item) throw new Error('缺少检验特性 ' + path)
  return item
}

function entry(item: InspectionItem, part = sheet.part) {
  const position = item.positions[0]
  if (!position) throw new Error('缺少测点')
  return <MeasurementEntry api={api} sessionId="thread" sheet={{ ...sheet, part }}
    item={item} position={position} onAdvance={vi.fn()} />
}

function fill(name: string, value: string) {
  fireEvent.change(screen.getByLabelText(name), { target: { value } })
}

async function select(name: string, label: string) {
  const picker = screen.getByRole('combobox', { name })
  fireEvent.click(picker)
  const option = await screen.findByRole('option', { name: label })
  fireEvent.pointerDown(option, { pointerType: 'mouse', button: 0 })
  fireEvent.click(option, { detail: 1 })
  await waitFor(() => {
    expect(picker.textContent).toContain(label)
    expect(screen.queryByRole('listbox')).toBeNull()
  })
}

const inner = characteristic('[0].thread.pitch')
const outer = characteristic('[1].thread.pitch')

async function open(item = inner, part = sheet.part) {
  const view = render(entry(item, part))
  click('实测记录')
  await screen.findByLabelText('工序')
  fill('工序', '车螺纹')
  fill('批次', 'B1')
  fill('件号', '01')
  click('查看测点')
  await screen.findByLabelText(numeric)
  return view
}

it.each([
  [inner, plug, 'M8×1.25-5H 右旋'],
  [outer, ring, 'M24×2-6g 左旋'],
] as const)('量规 %# 点击后只填全称，复测仅继承通止规方式', async (item, action, specification) => {
  await open(item)
  expect(screen.getByText(specification)).toBeTruthy()
  expect(screen.getByLabelText('量具')).toHaveProperty('value', '')
  click(action)
  const instrument = action.slice(2) + ' ' + specification
  expect(screen.getByLabelText('量具')).toHaveProperty('value', instrument)
  expect(screen.getByLabelText('量具编号')).toHaveProperty('value', '')
  expect(screen.getAllByText('请选择')).toHaveLength(2)
  fill('量具编号', 'G-01')
  await select('通端', '不通过')
  expect(button('保存')).toHaveProperty('disabled', true)
  await select('止端', '通过')
  expect(cadDrawing).toHaveBeenCalledTimes(1)
  click('保存')
  await screen.findByText('实测已保存')
  expect(cadDrawing.mock.calls[1]?.[0]).toMatchObject({
    action: 'measurement-save', itemId: item.id, input: {
      instrument, gaugeId: 'G-01', reading: { kind: 'GAUGE', go: false, noGo: true },
    },
  })
  click('新增复测')
  expect(screen.getByLabelText('记录方式').textContent).toContain('通止规')
  expect(screen.getAllByText('请选择')).toHaveLength(2)
  expect(screen.getByLabelText('量具')).toHaveProperty('value', '')
  expect(screen.getByLabelText('量具编号')).toHaveProperty('value', '')
  expect(button('保存')).toHaveProperty('disabled', true)
  click('返回历史')
  click('新增复测')
  await select('记录方式', '数值')
  expect(screen.getByLabelText(numeric)).toHaveProperty('value', '')
  await select('记录方式', '通止规')
  click(action)
  fill('量具编号', 'G-02')
  click('返回历史')
  click('继续录入')
  expect(screen.getByLabelText('量具编号')).toHaveProperty('value', 'G-02')
  click('返回历史')
  click('放弃并返回')
  click('新增复测')
  expect(screen.getByLabelText('量具')).toHaveProperty('value', '')
  expect(screen.getAllByText('请选择')).toHaveLength(2)
  expect(screen.getByLabelText('量具编号')).toHaveProperty('value', '')
})

it('螺距上次为数值时仍以空白数值复测', async () => {
  await open()
  fill('量具', '测量仪')
  fill('量具编号', 'N-01')
  fill(numeric, '1.250')
  click('保存')
  await screen.findByText('实测已保存')
  click('新增复测')
  expect(screen.getByLabelText(numeric)).toHaveProperty('value', '')
  expect(screen.getByLabelText('量具')).toHaveProperty('value', '')
})

it('保护手写量具、数值和通止观测，切换方式保留输入', async () => {
  await open()
  fill('量具', '手填量具')
  expect(button(plug)).toHaveProperty('disabled', true)
  click(plug)
  expect(screen.getByLabelText('量具')).toHaveProperty('value', '手填量具')
  fill('量具', '')
  fill(numeric, '1.250')
  expect(button(plug)).toHaveProperty('disabled', true)
  fill(numeric, '')
  fill('量具编号', 'G-05')
  click(plug)
  await select('通端', '不通过')
  await select('记录方式', '数值')
  expect(screen.getByLabelText('量具')).toHaveProperty('value', '')
  expect(screen.getByLabelText('量具编号')).toHaveProperty('value', 'G-05')
  expect(button(plug)).toHaveProperty('disabled', true)
  fill(numeric, '1.250')
  await select('记录方式', '通止规')
  expect(screen.getByLabelText('通端').textContent).toContain('不通过')
  expect(screen.getByLabelText('量具')).toHaveProperty('value', '螺纹塞规 M8×1.25-5H 右旋')
  fill('量具', '手写名称')
  await select('记录方式', '数值')
  expect(screen.getByLabelText(numeric)).toHaveProperty('value', '1.250')
  expect(screen.getByLabelText('量具')).toHaveProperty('value', '手写名称')
})

it('切件确认可撤销，明确切换后以及切换检验特性时均隔离草稿', async () => {
  const view = await open()
  click(plug)
  fill('量具编号', 'G-01')
  click('切换工件')
  click('继续录入')
  expect(screen.getByLabelText('量具编号')).toHaveProperty('value', 'G-01')
  click('切换工件')
  click('放弃并切换')
  fill('件号', '02')
  click('查看测点')
  await screen.findByLabelText(numeric)
  expect(screen.getByLabelText('量具编号')).toHaveProperty('value', '')
  click(plug)
  view.rerender(entry(outer))
  await screen.findByLabelText(numeric)
  expect(button(ring)).toHaveProperty('disabled', false)
  expect(screen.getByLabelText('量具')).toHaveProperty('value', '')
  expect(cadDrawing.mock.calls.at(-1)?.[0]).toMatchObject({ itemId: outer.id, scope: { piece: '02' } })
})

it('底孔和法兰均不显示螺纹量规入口', async () => {
  const view = await open(characteristic('[0].thread.drillDiameter'))
  expect(screen.queryByRole('button', { name: /使用螺纹/u })).toBeNull()
  view.rerender(entry(inner, 'flange'))
  await screen.findByLabelText(numeric)
  expect(screen.queryByRole('button', { name: /使用螺纹/u })).toBeNull()
})
