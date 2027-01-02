// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { PrecisionReview } from '../src/cad-precision-contract.ts'
import { CadPrecisionReview } from '../src/client/cad-precision-review.tsx'
import { SourceBalloonWorkspace } from '../src/client/cad-source-balloon-workspace.tsx'
import type { RestoreReviewApi } from '../src/client/cad-restore-review-types.ts'
import type { PositionGroup } from '../src/client/cad-source-location-state.ts'
import { choose } from './cad-flange-group-controls.fixture.ts'
import { click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const subscribe = vi.fn<NonNullable<RestoreReviewApi['cadDrawingSubscribe']>>()
const sessionId = 'position-review'
const pair: PositionGroup = {
  group: 'G1', x: .2, y: .3, text: '位置度 ⌀0,050 C AA B',
  holes: [{ x: .25, y: .5 }, { x: .75, y: .5 }],
}
const four: PositionGroup = {
  group: 'G3', x: .8, y: .7, text: '位置度 Ø0.08 B A',
  holes: [...pair.holes, { x: .5, y: .25 }, { x: .5, y: .75 }],
}
const original = { id: 'sha256:' + '1'.repeat(64), name: '连接端.dwg' }
const review = {
  jobId: 'a'.repeat(64), name: '连接端.dwg · 配套.pdf', revision: 1, units: 'mm', rows: [], decisions: [],
  balloonSource: { ...original, groups: [pair, four] },
} satisfies PrecisionReview
const other = {
  ...review, jobId: 'b'.repeat(64), balloonSource: { ...review.balloonSource, id: 'sha256:' + '2'.repeat(64) },
}
const identity = { ...original, sessionId, page: 1, precisionJobId: review.jobId }
const sheet = {
  image: { width: 1000, height: 1000, data: 'iVBORw0KGgoAAA==' },
  method: 'cad', pages: 1, page: 1, revision: 0, incomplete: false,
  marks: [pair, four].map(({ x, y, text }) => ({ x, y, text, original: text, checked: false })),
  positionGroups: [pair, four],
}

beforeEach(() => {
  subscribe.mockReset().mockReturnValue(vi.fn())
  vi.stubGlobal('dshDesktop', { cadDrawing, cadDrawingSubscribe: subscribe })
})

async function open(...reviews: PrecisionReview[]) {
  cadDrawing.mockResolvedValueOnce(reviews)
  render(<CadPrecisionReview sessionId={sessionId} />)
  await screen.findByRole('button', { name: '生成气泡图' })
}

it('无尺寸冲突的单组审阅直接显示孔组和完整读数，打开配套 PDF 对应的 DWG', async () => {
  await open({ ...review, balloonSource: { ...original, groups: [four] } })
  expect(screen.getByText('G3 · 4 孔 · ' + four.text)).toBeTruthy()
  expect(screen.queryByRole('button', { name: '预览气泡图' })).toBeNull()
  expect(screen.queryByText(/未找到跨视图源圆/u)).toBeNull()
  expect(screen.queryByRole('combobox', { name: '位置度孔组' })).toBeNull()
  cadDrawing.mockResolvedValueOnce(sheet)
  click('生成气泡图')
  expect(await screen.findByRole('textbox', { name: '气泡 02 · 尺寸读数' })).toHaveProperty('value', four.text)
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'source-balloon-read', ...identity })
})

it('选择位置度孔组后按原件打开，切换同名图纸时重新选定当前图的孔组', async () => {
  await open(review, other)
  await choose('位置度孔组', 'G3 · 4 孔 · ' + four.text)
  cadDrawing.mockResolvedValueOnce(sheet)
  click('生成气泡图')
  expect(await screen.findByRole('textbox')).toHaveProperty('value', four.text)
  click('返回图纸')
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  await choose('选择图纸', other.name + ' · ' + other.jobId.slice(0, 8))
  expect(screen.getByRole('combobox', { name: '位置度孔组' })).toHaveProperty('textContent', 'G1 · 2 孔 · ' + pair.text)
  cadDrawing.mockResolvedValueOnce(sheet)
  click('生成气泡图')
  expect(await screen.findByRole('textbox')).toHaveProperty('value', pair.text)
  expect(cadDrawing).toHaveBeenLastCalledWith({
    action: 'source-balloon-read', ...identity, id: other.balloonSource.id, precisionJobId: other.jobId,
  })
})

it.each(['DWG', 'DXF'])('%s 空孔组仅显示原图入口，按当前图纸打开普通读数', async (format) => {
  const name = '阀杆.' + format.toLowerCase()
  await open({ ...review, name: name + ' · 配套.pdf', balloonSource: { ...original, name, groups: [] } })
  expect(screen.getByText(format + ' 原图')).toBeTruthy()
  expect(screen.queryByRole('combobox', { name: '位置度孔组' })).toBeNull()
  const reading = { x: .3, y: .5, text: '(180)', original: '(180)', checked: false }
  cadDrawing.mockResolvedValueOnce({ ...sheet, marks: [reading], positionGroups: [] })
  click('生成气泡图')
  expect(await screen.findByRole('textbox')).toHaveProperty('value', reading.text)
  expect(screen.queryByText(/未能唯一匹配/u)).toBeNull()
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'source-balloon-read', ...identity, name })
})

it('按精度审阅区域区分同名按钮，关闭后焦点回到原入口', async () => {
  await open(review)
  render(<SourceBalloonWorkspace api={{ cadDrawing }} sessionId={sessionId} upload={original} choices={[]} />)
  expect(screen.getAllByRole('button', { name: '生成气泡图' })).toHaveLength(2)
  const region = screen.getByRole('region', { name: '精度审阅' })
  const toolbar = within(region).getByRole('group', { name: '精度审阅原图气泡' })
  const trigger = within(toolbar).getByRole('button', { name: '生成气泡图' })
  cadDrawing.mockResolvedValueOnce(sheet)
  trigger.focus()
  fireEvent.click(trigger)
  await screen.findByRole('textbox')
  click('返回图纸')
  await waitFor(() => { expect(document.activeElement === trigger).toBe(true) })
})

it('后台清空审阅列表时保留原图与未保存读数，仍须明确放弃才能关闭', async () => {
  await open(review)
  cadDrawing.mockResolvedValueOnce(sheet)
  click('生成气泡图')
  const text = '手动核对中'
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: text } })
  cadDrawing.mockResolvedValueOnce([])
  await act(async () => {
    subscribe.mock.calls.at(-1)?.[0]({ type: 'precision-updated', sessionId })
  })
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'precision-list', sessionId })
  expect(screen.queryByRole('dialog', { name: '原图气泡草稿' })).toBeTruthy()
  expect(screen.getByRole('textbox')).toHaveProperty('value', text)
  cadDrawing.mockRejectedValueOnce(new Error('图纸审阅依据已变化，请重新读图。'))
  click('保存草稿')
  await screen.findByText('图纸审阅依据已变化，请重新读图。')
  expect(cadDrawing).toHaveBeenLastCalledWith(expect.objectContaining({
    action: 'source-balloon-save', ...identity, revision: 0,
  }))
  click('返回图纸')
  click('继续编辑')
  expect(screen.getByRole('textbox')).toHaveProperty('value', text)
  click('返回图纸')
  click('放弃并关闭')
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(screen.queryByRole('button', { name: '生成气泡图' })).toBeNull()
  expect(cadDrawing).toHaveBeenCalledTimes(4)
  const panel = screen.getByRole('region', { name: '精度审阅' })
  await waitFor(() => { expect(panel.contains(document.activeElement)).toBe(true) })
  cadDrawing.mockResolvedValueOnce([other])
  click('刷新')
  await screen.findByRole('button', { name: '生成气泡图' })
  cadDrawing.mockResolvedValueOnce(sheet)
  click('生成气泡图')
  expect(await screen.findByRole('textbox')).toHaveProperty('value', pair.text)
  expect(cadDrawing).toHaveBeenLastCalledWith({
    action: 'source-balloon-read', ...identity, id: other.balloonSource.id, precisionJobId: other.jobId,
  })
})

it.each(['空孔组', '无原件'])('后台新增%s审阅时仍能保存原图草稿，关闭后显示新图状态', async (kind) => {
  await open(review)
  cadDrawing.mockResolvedValueOnce(sheet)
  click('生成气泡图')
  const text = '位置度 Ø0.05 C AA B'
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: text } })
  const next: PrecisionReview = {
    jobId: 'c'.repeat(64), name: '阀杆.dxf', revision: 1, units: 'mm', decisions: [],
    rows: [{ id: 'A', handle: 'A', view: '主视图', unit: 'mm', status: '待核', options: [] }],
    balloonSource: kind === '空孔组' ? { id: 'sha256:' + '3'.repeat(64), name: '阀杆.dxf', groups: [] } : undefined,
  }
  cadDrawing.mockResolvedValueOnce([next, review])
  await act(async () => {
    subscribe.mock.calls.at(-1)?.[0]({ type: 'precision-updated', sessionId, opened: true, jobId: next.jobId })
  })
  expect(screen.getByRole('textbox')).toHaveProperty('value', text)
  const marks = sheet.marks.map((mark, index) => index === 0 ? { ...mark, text } : mark)
  cadDrawing.mockResolvedValueOnce({ revision: 1, marks })
  click('保存草稿')
  await screen.findByText('草稿已保存')
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'source-balloon-save', ...identity, revision: 0, marks })
  click('返回图纸')
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(screen.getByRole('combobox', { name: '选择图纸' })).toHaveProperty('textContent', next.name)
  expect(screen.queryByRole('combobox', { name: '位置度孔组' })).toBeNull()
  if (next.balloonSource) {
    expect(screen.getByText('DXF 原图')).toBeTruthy()
    expect(screen.getByRole('button', { name: '生成气泡图' })).toBeTruthy()
  } else {
    expect(screen.queryByRole('button', { name: '生成气泡图' })).toBeNull()
    const panel = screen.getByRole('region', { name: '精度审阅' })
    await waitFor(() => { expect(panel.contains(document.activeElement)).toBe(true) })
  }
})
