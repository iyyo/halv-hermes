// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { PrecisionTitles } from '../src/client/cad-precision-titles.tsx'
import { CadPrecisionReview } from '../src/client/cad-precision-review.tsx'
import type { PrecisionReview } from '../src/cad-precision-contract.ts'
import { choose } from './cad-flange-group-controls.fixture.ts'
import { click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()

const paired: PrecisionReview = {
  jobId: 'a'.repeat(64), name: '阀体.dxf · 说明.pdf', units: 'mm', revision: 1, rows: [], decisions: [],
  titleEvidence: {
    dwg: [{ field: 'number', value: 'V01', handle: '11' }, { field: 'revision', value: 'A', handle: '12' }],
    pdfPageText: [false, true, true, true],
    pdf: [
      { page: 2, field: 'number', value: 'V01' }, { page: 2, field: 'revision', value: 'B' },
      { page: 3, field: 'number', value: 'V01' }, { page: 3, field: 'revision', value: 'A' },
      { page: 4, field: 'number', value: 'V01' },
    ],
  },
}

it('仅图签从原图审阅进入，无字页按需预览，逐页核对不提交确认', async () => {
  vi.stubGlobal('dshDesktop', { cadDrawing })
  cadDrawing.mockResolvedValueOnce([paired]).mockResolvedValue({ data: 'AAAA', width: 20, height: 10, mediaType: 'image/png' })
  render(<CadPrecisionReview sessionId="drawing" />)
  await screen.findByRole('button', { name: '原图审阅' })
  expect(screen.getByText('DXF · 图号 V01 (11) · 版次 A (12)')).toBeTruthy()
  expect(screen.getByText(/本页未提取到文字/u)).toBeTruthy()
  expect(screen.queryByText(/换算值|已确认|0\/0/u)).toBeNull()
  expect(screen.queryByRole('button', { name: /保存确认|检验|生成端视图/u })).toBeNull()
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({ action: 'precision-list', sessionId: 'drawing' })
  click('对照 PDF')
  await screen.findByRole('img', { name: '原图预览 · 第 1 页' })
  const request = { action: 'precision-image', sessionId: 'drawing', jobId: paired.jobId }
  expect(cadDrawing).toHaveBeenLastCalledWith({ ...request, pageId: '1' })
  await choose('PDF 页码', 'PDF 第 2 页')
  expect(screen.getByText('图号或版次不一致，PDF 仅可预览')).toBeTruthy()
  expect(cadDrawing).toHaveBeenLastCalledWith({ ...request, pageId: '2' })
  click('收起 PDF')
  await choose('PDF 页码', 'PDF 第 3 页')
  expect(screen.getByText('图号、版次相符，请核对视图和特性位置')).toBeTruthy()
  await choose('PDF 页码', 'PDF 第 4 页')
  expect(screen.getByText('图号或版次缺失，请对照原页核对图签。')).toBeTruthy()
  expect(cadDrawing).toHaveBeenCalledTimes(3)
})

it('普通尺寸审阅可查看没有候选的页，翻页保留尺寸选择，切图重置页码和预览', async () => {
  vi.stubGlobal('dshDesktop', { cadDrawing })
  const conflict: PrecisionReview = {
    ...paired, jobId: 'b'.repeat(64), name: '零件.dwg · 配图.pdf',
    rows: [{ id: 'A', handle: 'A', view: '主视图', unit: 'mm', status: '冲突', options: [
      { id: 'native', label: '原生测量', value: 6, text: '6' },
      { id: 'pdf-1', label: 'PDF 第 2 页候选', page: 2, value: 8, text: '8' },
      { id: 'pdf-0', label: 'PDF 第 3 页候选', page: 3, value: 7, text: '7' },
    ] }],
  }
  cadDrawing.mockResolvedValueOnce([conflict, paired]).mockResolvedValue({ data: 'AAAA', width: 20, height: 10, mediaType: 'image/png' })
  render(<CadPrecisionReview sessionId="drawing" />)
  await screen.findByRole('button', { name: '尺寸冲突确认' })
  expect(screen.getByText(/PDF 第 1 页 · 本页未提取到文字/u)).toBeTruthy()
  const older = screen.getByText('图号或版次不一致，PDF 仅可预览')
  const matching = screen.getByText('图号、版次相符，请核对视图和特性位置')
  expect(older.parentElement?.textContent).toContain('PDF 第 2 页 · 图号 V01 · 版次 B')
  expect(matching.parentElement?.textContent).toContain('PDF 第 3 页 · 图号 V01 · 版次 A')
  await choose('确认依据 A', '原生测量 · 6 mm')
  await choose('PDF 页码', 'PDF 第 2 页')
  click('对照 PDF')
  await screen.findByRole('img', { name: '原图预览 · 第 2 页' })
  expect(older.isConnected && matching.isConnected).toBe(true)
  expect(screen.getByRole('combobox', { name: '确认依据 A' }).textContent).toContain('原生测量')
  await choose('选择图纸', paired.name)
  expect(screen.getByRole('combobox', { name: 'PDF 页码' }).textContent).toBe('PDF 第 1 页')
  expect(screen.getByRole('button', { name: '对照 PDF' }).getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByRole('img', { name: '原图预览 · 第 2 页' })).toBeNull()
  expect(cadDrawing).toHaveBeenCalledTimes(2)
})

it('无文字页的轮廓读数仅定位到原页，同值文字候选仍可选作依据', async () => {
  vi.stubGlobal('dshDesktop', { cadDrawing })
  const review: PrecisionReview = {
    ...paired, titleEvidence: { dwg: [], pdf: [], pdfPageText: [false, false, true] },
    rows: [{ id: 'A', handle: 'A', view: '主视图', unit: 'mm', status: '冲突', options: [
      { id: 'native', label: '原生测量', value: 9, text: '9' },
      { id: 'pdf-0', page: 2, label: 'PDF 第 2 页轮廓读数', outline: true,
        text: 'Ø8.00', value: 8, originRatio: [0.4, 0.7] },
      { id: 'pdf-1', page: 3, label: 'PDF 第 3 页候选', text: '8', value: 8 },
    ] }],
  }
  cadDrawing.mockResolvedValueOnce([review]).mockResolvedValueOnce({ data: 'AAAA', width: 20, height: 10, mediaType: 'image/png' })
  render(<CadPrecisionReview sessionId="drawing" />)
  await screen.findByText('PDF 第 1 页 · 本页未提取到文字，请对照原页核对图签。')
  expect(screen.getByText(/PDF 第 2 页 · 本页未提取到文字层内容，轮廓读数仅可定位/u)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '定位 · 8 mm', description: /第 2 页轮廓读数.*Ø8\.00.*仅可定位/u }))
  const marker = await screen.findByRole('img', { name: '当前来源位置框' })
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'precision-image', sessionId: 'drawing', jobId: paired.jobId, pageId: '2' })
  expect(marker.style.left).toBe('38.5%')
  expect(marker.style.top).toBe('68%')
  expect(screen.queryByLabelText('PDF 视图/特性位置')).toBeNull()
  expect(screen.getByRole('button', { name: '保存确认' })).toHaveProperty('disabled', true)
  fireEvent.click(screen.getByRole('combobox', { name: '确认依据 A' }))
  expect(await screen.findByRole('option', { name: 'PDF 第 3 页候选 · 8 mm' })).toBeTruthy()
  expect(screen.queryByRole('option', { name: /轮廓读数/u })).toBeNull()
})

it('按页核对图签，未提取文字的原页可查看，切页后只请求新版面', async () => {
  vi.stubGlobal('dshDesktop', { cadDrawing })
  const review: PrecisionReview = {
    jobId: 'd'.repeat(64), name: '产品图.dwg · 产品图.pdf', units: '图纸单位', revision: 1, rows: [], decisions: [],
    titleEvidence: {
      dwg: [{ field: 'number', value: 'F01', handle: '11' }, { field: 'revision', value: 'A', handle: '12' }],
      pdf: [
        { page: 2, field: 'number', value: 'F01' }, { page: 2, field: 'revision', value: 'B' },
        { page: 3, field: 'number', value: 'F01' }, { page: 3, field: 'revision', value: 'A' },
      ],
    },
    flangeScale: {
      unit: 'in', scale: 0.8, outerHandle: '1', holeHandles: ['2', '3', '4', '5'], pdfPageText: [false, true, true],
      outer: { raw: 2.8, value: 3.5, insertHandle: '6', textHandle: '7' },
      pitch: { raw: 1.904, value: 2.38, insertHandle: '8', textHandle: '9' },
      hole: { raw: 0.496, value: 0.62, insertHandle: 'A', textHandle: 'B' },
    },
  }
  const { rerender } = render(<PrecisionTitles review={review} zh sessionId="drawing" />)
  expect(screen.getByText('换算值仅依据 DWG，供比对使用。')).toBeTruthy()
  expect(screen.getByText(/本页未提取到文字/u)).toBeTruthy()
  expect(cadDrawing).not.toHaveBeenCalled()
  cadDrawing.mockResolvedValue({ data: 'AAAA', width: 20, height: 10, mediaType: 'image/png' })
  click('对照 PDF')
  const request = { action: 'precision-image', jobId: review.jobId, sessionId: 'drawing' }
  expect(cadDrawing).toHaveBeenCalledWith({ ...request, pageId: '1' })
  await choose('PDF 页码', 'PDF 第 2 页')
  expect(screen.getByText('图号或版次不一致，PDF 仅可预览')).toBeTruthy()
  expect(cadDrawing).toHaveBeenLastCalledWith({ ...request, pageId: '2' })
  await choose('PDF 页码', 'PDF 第 3 页')
  expect(screen.getByText('图号、版次相符，请核对视图和特性位置')).toBeTruthy()
  expect(cadDrawing).toHaveBeenLastCalledWith({ ...request, pageId: '3' })
  const next = { ...review, name: '产品图.dxf · 产品图.pdf', jobId: 'c'.repeat(64) }
  rerender(<PrecisionTitles review={next} zh sessionId="drawing" />)
  expect(screen.getByText('DXF · 图号 F01 (11) · 版次 A (12)')).toBeTruthy()
  expect(screen.getByText('换算值仅依据 DXF，供比对使用。')).toBeTruthy()
  expect(screen.getByText(/本页未提取到文字/u)).toBeTruthy()
  expect(screen.getByRole('button', { name: '对照 PDF' }).getAttribute('aria-expanded')).toBe('false')
  expect(cadDrawing).toHaveBeenCalledTimes(3)
})
