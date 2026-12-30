// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { PrecisionReview } from '../src/cad-precision-contract.ts'
import { CadPrecisionReview } from '../src/client/cad-precision-review.tsx'
import { choose } from './cad-flange-group-controls.fixture.ts'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const source: PrecisionReview = {
  jobId: 'a'.repeat(64), name: '法兰.dwg', revision: 1, units: 'mm', rows: [], decisions: [],
  viewMatches: [{
    circleHandle: 'A8', insertPath: ['10', 'A1'], viewName: '端视图', diameter: 6.499999999999997,
    projections: [
      { insertPath: ['10', 'B2'], viewName: '主视图', edgeHandles: ['C1', 'C2'], axis: 'x' },
      { insertPath: ['10', 'D3'], viewName: '左视图', edgeHandles: ['E1', 'E2'], axis: 'y' },
    ],
  }],
}
const conflict: PrecisionReview = {
  jobId: 'b'.repeat(64), name: '阀盖.dwg', revision: 1, units: 'mm', decisions: [],
  rows: [{ id: '11', handle: '11', view: '主视图', unit: 'mm', status: '待核', options: [
    { id: 'native', label: '原生测量', value: 8, text: '8' },
  ] }],
}

function open(reviews: PrecisionReview[]) {
  vi.stubGlobal('dshDesktop', { cadDrawing })
  cadDrawing.mockResolvedValueOnce(reviews)
  render(<CadPrecisionReview sessionId="current" />)
}

it('纯候选图纸显示原图名，展开后逐个核对来源圆和两个立面的几何信息', async () => {
  open([source])
  await screen.findByText(/法兰\.dwg/u)
  expect(button('跨视图候选').getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByText(/0\/0/u)).toBeNull()
  expect(screen.queryByRole('button', { name: '保存确认' })).toBeNull()
  click('跨视图候选')
  expect(button('跨视图候选').getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByText(/仅用于定位，不自动判定为同一特性/u)).toBeTruthy()
  expect(screen.getByText('来源 · 端视图')).toBeTruthy()
  expect(screen.getByText('图块路径 10/A1')).toBeTruthy()
  expect(screen.getByText('圆句柄 A8')).toBeTruthy()
  expect(screen.getByText('直径 6.5 mm')).toBeTruthy()
  for (const [view, path, edges, axis] of [['主视图', '10/B2', 'C1 / C2', 'X'], ['左视图', '10/D3', 'E1 / E2', 'Y']] as const) {
    const elevation = screen.getByText('立面 · ' + view).parentElement
    expect(elevation?.textContent).toContain('图块路径 ' + path)
    expect(elevation?.textContent).toContain('边线句柄 ' + edges)
    expect(elevation?.textContent).toContain('投影轴 ' + axis)
  }
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({ action: 'precision-list', sessionId: 'current' })
})

it('按来源路径加载 DWG 局部对照，失败可重试，缩放与收起独立于 PDF', async () => {
  open([{ ...source, viewMatches: source.viewMatches?.map(match => ({
    ...match, pdfLocation: { page: 2, dimensionId: 'A1/11', originRatio: [0.2, 0.5] },
  })) }])
  await screen.findByRole('button', { name: '跨视图候选' })
  click('跨视图候选')
  const show = '对照 DWG · 10/A1/A8'
  const hide = '收起对照 · 10/A1/A8'
  const image = { mediaType: 'image/png', data: 'AAAA', width: 1200, height: 400 }
  expect(button(show).getAttribute('aria-expanded')).toBe('false')
  const request = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(request.promise)
  click(show)
  expect(button(hide).getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByText('正在读取 DWG 对照图')).toBeTruthy()
  expect(screen.getByText(/来源圆、各投影、独立详图.*高亮仅供核对/u)).toBeTruthy()
  const payload = { action: 'precision-view-image', sessionId: 'current', jobId: source.jobId, pageId: '10/A1/A8' }
  expect(cadDrawing).toHaveBeenLastCalledWith(payload)
  request.reject(new Error('private path'))
  expect(await screen.findByText(/原图已移动或换版，请重新选择图纸/u)).toBeTruthy()
  cadDrawing.mockResolvedValueOnce(image)
  click('重试')
  expect(cadDrawing).toHaveBeenLastCalledWith(payload)
  const dwg = await screen.findByRole('img', { name: 'DWG 图块局部对照 · 10/A1/A8' })
  click('放大')
  expect(screen.getByText('150%')).toBeTruthy()
  cadDrawing.mockResolvedValueOnce(image)
  click('定位 PDF 第 2 页 · 直径 6.5 mm · 端视图 · 圆句柄 A8 · A1/11')
  const pdf = await screen.findByRole('img', { name: '原图预览 · 第 2 页' })
  expect(dwg.isConnected).toBe(true)
  click(hide)
  expect(dwg.isConnected).toBe(false)
  expect(pdf.isConnected).toBe(true)
  expect(button(show).getAttribute('aria-expanded')).toBe('false')
})

it('英文 DXF 局部对照沿用原请求，失败和重试均显示实际来源', async () => {
  document.documentElement.lang = 'en'
  open([{ ...source, name: '法兰.dxf' }])
  await screen.findByRole('button', { name: 'Cross-view candidates' })
  click('Cross-view candidates')
  cadDrawing.mockRejectedValueOnce(new Error('private'))
  click('Compare DXF · 10/A1/A8')
  expect(await screen.findByText(/Cannot load the DXF comparison/u)).toBeTruthy()
  cadDrawing.mockResolvedValueOnce({ mediaType: 'image/png', data: 'AAAA', width: 1200, height: 400 })
  click('Retry')
  expect(await screen.findByRole('img', { name: 'DXF block comparison · 10/A1/A8' })).toBeTruthy()
  expect(cadDrawing).toHaveBeenLastCalledWith({
    action: 'precision-view-image', sessionId: 'current', jobId: source.jobId, pageId: '10/A1/A8',
  })
})

it('切换纯候选和旧版冲突图纸时按当前图纸显示候选、计数和保存入口', async () => {
  open([source, conflict])
  expect(await screen.findByRole('combobox', { name: '选择图纸' })).toHaveProperty('textContent', source.name)
  click('跨视图候选')
  await choose('选择图纸', conflict.name)
  expect(screen.queryByRole('button', { name: '跨视图候选' })).toBeNull()
  expect(screen.queryByText('圆句柄 A8')).toBeNull()
  expect(screen.getByText('已确认 0/1')).toBeTruthy()
  expect(button('保存确认')).toHaveProperty('disabled', true)
  await choose('选择图纸', source.name)
  expect(button('跨视图候选').getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByRole('button', { name: '保存确认' })).toBeNull()
  expect(screen.queryByText(/已确认/u)).toBeNull()
})

it('混合图纸展开和收起候选时保留手选依据，查看几何对应不触发保存', async () => {
  open([{ ...source, rows: conflict.rows }])
  await screen.findByRole('button', { name: '跨视图候选' })
  await choose('确认依据 11', '原生测量 · 8 mm')
  click('跨视图候选')
  click('跨视图候选')
  expect(screen.getByRole('combobox', { name: '确认依据 11' }).textContent).toContain('原生测量 · 8 mm')
  expect(screen.getByText('已确认 0/1')).toBeTruthy()
  expect(button('保存确认')).toHaveProperty('disabled', false)
  expect(cadDrawing).toHaveBeenCalledOnce()
})
