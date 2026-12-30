// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { inspectionSheet, type InspectionSheet } from '../src/cad-inspection-contract.ts'
import { stemInspection, type StemRecipe } from '../src/cad-stem-manifest.ts'
import { StemInspection } from '../src/client/cad-stem-inspection.tsx'
import { button, click, jobId, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const api = { cadDrawing }
const sessionId = 'stem-session'
const revisionId = 'd71a3a9c-f8b9-40a3-b327-f7e891ab73bc'

// jsdom 缺少 Web Animations。弹窗和选择器均等待完成回调再卸载。
const needsAnimate = !('animate' in Element.prototype)
beforeEach(() => {
  if (needsAnimate) Object.defineProperty(Element.prototype, 'animate', { configurable: true, value() {
    const animation = {
      onfinish: null as (() => void) | null, playState: 'finished', finished: Promise.resolve(),
      cancel() { animation.onfinish = null },
      finish() { animation.onfinish?.() },
    }
    queueMicrotask(() => { animation.finish() })
    return animation
  } })
})
afterEach(() => {
  if (needsAnimate) Reflect.deleteProperty(Element.prototype, 'animate')
})

function revision(versionId: string, diameter: number, length: number, withSlot = false) {
  const slot = { width: 8, totalLength: 36, depth: 4, offset: 20, face: 'front' as const }
  const recipe: StemRecipe = { units: 'mm', segments: [
    { length: 50, diameter: 30, square: { side: 14, length: 18, angleDegrees: 0 } },
    { id: 'guide', diameter, length, designation: 'k6', ...(withSlot && { slot }) },
    { id: 'tip', length: 40, diameter: 24 },
  ] }
  const source = stemInspection(recipe, jobId)
  const names = new Map(source.features.map(feature => [feature.id, feature.name]))
  const characteristics = source.characteristics.map(item => ({
    ...item, views: ['主视图'], toleranceSource: item.tolerance && item.tolerance.state !== 'review' ? item.tolerance.source : null,
    readback: versionId === revisionId && item.dimensionId === 'segment-guide-diameter'
      ? { handle: 'B5', anchor: [100, 0], value: 42.00001 } : null,
    positions: item.positions.map(point => ({
      ...point, label: 'angleDegrees' in point ? '对边 ' + String(point.angleDegrees) + '°' : names.get(item.featureId),
    })),
  }))
  return {
    props: { api, sessionId, jobId: versionId, stem: { drawingId: jobId, recipe } },
    request: { action: 'inspection-read', sessionId, jobId: versionId },
    sheet: inspectionSheet.parse({ ...source, versionId, part: 'stem', characteristics }),
  }
}

const first = revision(jobId, 40, 90)
const current = revision(revisionId, 42, 100)

it('检验详情按当前图版展示整轴基准与坐标，旧图无基准时隐藏', async () => {
  const version = revision(revisionId, 42, 100)
  version.props.stem.recipe.datums = { design: 'left', measurement: 'shoulder-2', assembly: 'right' }
  cadDrawing.mockResolvedValueOnce(version.sheet).mockResolvedValueOnce(first.sheet)
  const view = open(version)
  await screen.findByText('42.00001 mm')
  const detail = (label: string) => screen.getByText(label, { selector: 'dt' }).nextElementSibling?.textContent
  expect(detail('设计基准')).toBe('左端面 · 距左端 0 mm')
  expect(detail('测量基准')).toBe('轴肩 2 · 距左端 150 mm')
  expect(detail('装配基准')).toBe('右端面 · 距左端 190 mm')
  await choose('检验特性', '总长（参考）')
  expect(detail('测量基准')).toBe('轴肩 2 · 距左端 150 mm')
  expect(screen.queryByText('现场实测')).toBeNull()
  view.rerender(<StemInspection {...first.props} />)
  await screen.findByRole('combobox', { name: '检验特性' })
  expect(screen.queryByText('测量基准')).toBeNull()
})

function open(version = current) {
  const view = render(<StemInspection {...version.props} />)
  expect(cadDrawing).not.toHaveBeenCalled()
  click('检验特性')
  return view
}

async function choose(name: string, label: string) {
  const picker = screen.getByRole('combobox', { name })
  fireEvent.click(picker)
  const option = await screen.findByRole('option', { name: label })
  expect(screen.getByRole('dialog').contains(option)).toBe(true)
  fireEvent.pointerDown(option, { pointerType: 'mouse', button: 0 })
  fireEvent.click(option, { detail: 1 })
  await waitFor(() => {
    expect(picker.textContent, name).toContain(label)
    expect(picker.getAttribute('aria-expanded'), label).toBe('false')
  })
}

function selected(segment: string, characteristic: string) {
  expect(screen.getByRole('button', { pressed: true })).toBe(button(segment))
  expect(screen.getByRole('combobox', { name: '检验特性' }).textContent).toContain(characteristic)
}

it('打开弹窗才按会话和当前图版读取，加载完成后默认定位带配合公差的轴径', async () => {
  const pending = Promise.withResolvers<InspectionSheet>()
  cadDrawing.mockReturnValueOnce(pending.promise)
  open()
  await screen.findByRole('dialog', { name: '阀杆检验特性' })
  expect(screen.getByRole('status').textContent).toContain('正在读取检验特性')
  expect(screen.queryByRole('combobox')).toBeNull()
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith(current.request)
  await act(async () => { pending.resolve(current.sheet) })
  await screen.findByText('42.00001 mm')
  selected('轴段 2', '轴段 2轴径')
  expect(screen.queryByText('正在读取检验特性')).toBeNull()
  click('返回图纸')
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(button('检验特性')).toBeDefined()
})

it('点轴段展开对应轴径，切换检验特性和测点反向联动图纸，换项重置测点', async () => {
  cadDrawing.mockResolvedValueOnce(current.sheet)
  open()
  await screen.findByText('42.00001 mm')
  expect(screen.getByRole('dialog').getAttribute('data-details')).toBe('false')
  click('特征详情')
  expect(screen.getByRole('dialog').getAttribute('data-details')).toBe('true')
  click('收起详情')
  expect(screen.getByRole('dialog').getAttribute('data-details')).toBe('false')
  click('轴段 3')
  expect(screen.getByRole('dialog').getAttribute('data-details')).toBe('true')
  selected('轴段 3', '轴段 3轴径')
  expect(screen.getByText('待回读')).toBeDefined()
  await choose('检验特性', '方头对边')
  selected('轴段 1', '方头对边')
  await choose('测点', '对边 90°')
  expect(screen.getByRole('img', { name: '对边 90°' })).toBeDefined()
  click('轴段 2')
  selected('轴段 2', '轴段 2轴径')
  expect(screen.queryByRole('combobox', { name: '测点' })).toBeNull()
  await choose('检验特性', '方头对边')
  expect(screen.getByRole('img', { name: '对边 0°' })).toBeDefined()
  expect(cadDrawing).toHaveBeenCalledTimes(1)
})

it('槽端半径只显示参考值和 CAD 回读，切回槽宽才可实测', async () => {
  const version = revision(revisionId, 42, 100, true)
  const radius = version.sheet.characteristics.find(item => item.dimensionId === 'stem-detail-2-slot-radius-dimension')
  if (!radius) throw new Error('缺少槽端半径特性')
  radius.readback = { handle: 'D4', anchor: [80, 60], value: 4.0000000002 }
  cadDrawing.mockResolvedValueOnce(version.sheet)
  open(version)
  await screen.findByText('42.00001 mm')
  await choose('检验特性', '槽端半径')
  selected('轴段 2', '槽端半径')
  expect(screen.getByText('参考尺寸')).toBeDefined()
  for (const label of ['名义值', 'CAD 回读']) {
    expect(screen.getByText(label, { selector: 'dt' }).nextElementSibling?.textContent).toBe('4 mm')
  }
  expect(screen.queryByText('测点')).toBeNull()
  expect(screen.queryByText('现场实测')).toBeNull()
  expect(screen.queryByText('公差')).toBeNull()
  await choose('检验特性', '槽宽')
  expect(screen.getByText('现场实测')).toBeDefined()
  expect(screen.queryByText('参考尺寸')).toBeNull()
})

it('读取失败后原版重试，等待期间清除报错，旧清单显示待回读', async () => {
  const retry = Promise.withResolvers<InspectionSheet>()
  cadDrawing.mockRejectedValueOnce(new Error('清单暂时不可用')).mockReturnValueOnce(retry.promise)
  open(first)
  expect((await screen.findByRole('alert')).textContent).toContain('清单暂时不可用')
  click('重新读取')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByText('正在读取检验特性')).toBeDefined()
  expect(cadDrawing.mock.calls).toEqual([[first.request], [first.request]])
  await act(async () => { retry.resolve(first.sheet) })
  await screen.findByText('待回读')
  selected('轴段 2', '轴段 2轴径')
  expect(screen.getByText('40 mm')).toBeDefined()
})

it('拒绝同图纸的错版清单，切到新版时立即清空旧错误并重新加载', async () => {
  const pending = Promise.withResolvers<InspectionSheet>()
  cadDrawing.mockResolvedValueOnce(current.sheet).mockReturnValueOnce(pending.promise)
  const view = open(first)
  expect((await screen.findByRole('alert')).textContent).toContain('检验清单与所选图版不匹配')
  expect(screen.queryByText('42.00001 mm')).toBeNull()
  view.rerender(<StemInspection {...current.props} />)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByText('正在读取检验特性')).toBeDefined()
  await act(async () => { pending.resolve(current.sheet) })
  await screen.findByText('42.00001 mm')
  expect(cadDrawing.mock.calls).toEqual([[first.request], [current.request]])
})

it('切版后旧请求迟到，保留新版清单和用户刚选中的轴段', async () => {
  const stale = Promise.withResolvers<InspectionSheet>()
  cadDrawing.mockReturnValueOnce(stale.promise).mockResolvedValueOnce(current.sheet)
  const view = open(first)
  await screen.findByText('正在读取检验特性')
  view.rerender(<StemInspection {...current.props} />)
  await screen.findByText('42.00001 mm')
  click('轴段 3')
  await act(async () => { stale.resolve(first.sheet) })
  selected('轴段 3', '轴段 3轴径')
  click('轴段 2')
  expect(screen.getByText('42.00001 mm')).toBeDefined()
  expect(screen.queryByText('40 mm')).toBeNull()
  expect(cadDrawing.mock.calls).toEqual([[first.request], [current.request]])
})
