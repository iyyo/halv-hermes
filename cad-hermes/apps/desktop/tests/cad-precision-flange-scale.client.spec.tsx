// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { precisionReview, type PrecisionReview } from '../src/cad-precision-contract.ts'
import { CadPrecisionReview } from '../src/client/cad-precision-review.tsx'
import { choose } from './cad-flange-group-controls.fixture.ts'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const details = '查看换算与句柄依据'
const sideDetails = '查看侧视图换算与句柄依据'
const side = {
  scale: 0.8, profileHandles: ['E1', 'E2', 'E3'],
  thickness: { raw: 0.3040000000012, value: 0.38, decimals: 2, insertHandle: '3BE', textHandle: 'F2' },
  faceDiameter: { raw: 1.104, value: 1.38, decimals: 2, insertHandle: '3BD', textHandle: 'F1' },
  faceHeight: { raw: 0.05, value: 0.063, decimals: 3, insertHandle: '3BF', textHandle: 'F3' },
}
const evidence: NonNullable<PrecisionReview['flangeScale']> = {
  scale: 0.8000000000032, unit: 'in', outerHandle: 'A1', holeHandles: ['B1', 'B2', 'B3', 'B4'],
  outer: { raw: 2.8000000000112, value: 3.5, insertHandle: 'C1', textHandle: 'D1' },
  hole: { raw: 0.4960000000019838, value: 0.62, insertHandle: 'C2', textHandle: 'D2' },
  pitch: { raw: 1.9000000000076, value: 2.375, insertHandle: 'C3', textHandle: 'D3' },
}
const source: PrecisionReview = {
  jobId: 'a'.repeat(64), name: '产品图.dwg', revision: 1, units: 'in', rows: [], decisions: [], flangeScale: evidence,
}

async function open(reviews: PrecisionReview[]) {
  vi.stubGlobal('dshDesktop', { cadDrawing })
  cadDrawing.mockResolvedValueOnce(reviews)
  render(<CadPrecisionReview sessionId="scale" />)
  return screen.findByRole('region', { name: '法兰比例待核' })
}

it('只读展示待核比例与孔数，展开后按标注换算毫米并逐项列出原图依据', async () => {
  const panel = await open([source])
  expect(button(details).getAttribute('aria-expanded')).toBe('false')
  expect(within(panel).getByText('图面 ×0.8 · 4 孔')).toBeTruthy()
  expect(within(panel).getByText('图面值 ÷ 0.8 = 英寸标注 · 1 in = 25.4 mm')).toBeTruthy()
  expect(screen.getByText('仅依据 DWG，待核对原图版次和 PDF。换算值仅供比对。')).toBeTruthy()
  expect(screen.queryByRole('button', { name: sideDetails })).toBeNull()
  click(details)
  expect(button(details).getAttribute('aria-expanded')).toBe('true')
  for (const [label, conversion, insert, text] of [
    ['外径 · 图面 Ø2.8', '3.5 in = 88.9 mm', 'C1', 'D1'],
    ['孔径 · 图面 Ø0.496', '0.62 in = 15.748 mm', 'C2', 'D2'],
    ['分度圆直径 · 图面 Ø1.9', '2.375 in = 60.325 mm', 'C3', 'D3'],
  ] as const) {
    const row = within(panel).getByText(label).parentElement?.parentElement
    expect(row?.textContent).toContain(conversion)
    expect(row?.textContent).toContain('块参照句柄 ' + insert)
    expect(row?.textContent).toContain('文字句柄 ' + text)
  }
  expect(within(panel).getByText('外圆句柄 A1')).toBeTruthy()
  expect(within(panel).getByText('孔圆句柄 B1、B2、B3、B4')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /检验|生成端视图|保存确认/u })).toBeNull()
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({ action: 'precision-list', sessionId: 'scale' })
})

it('侧视图在半个末位边界保留几何和标注值，独立展开并核对轮廓及尺寸来源', async () => {
  const panel = await open([{ ...source, flangeScale: { ...evidence, side } }])
  expect(button(sideDetails).getAttribute('aria-expanded')).toBe('false')
  expect(within(panel).getByText('凸台高度需人工核对：几何 1.5875 mm，标注 1.6002 mm。')).toBeTruthy()
  expect(within(panel).getAllByText(/需人工核对/u)).toHaveLength(1)
  click(sideDetails)
  expect(button(sideDetails).getAttribute('aria-expanded')).toBe('true')
  expect(button(details).getAttribute('aria-expanded')).toBe('false')
  expect(screen.getByText('轮廓 INSERT 句柄 E1、E2、E3')).toBeTruthy()
  for (const [label, geometry, annotation, insert, text] of [
    ['基体净厚 · 图面 0.304', '0.38 in = 9.652 mm', '0.38 in = 9.652 mm', '3BE', 'F2'],
    ['凸台直径 · 图面 1.104', '1.38 in = 35.052 mm', '1.38 in = 35.052 mm', '3BD', 'F1'],
    ['凸台高度 · 图面 0.05', '0.0625 in = 1.5875 mm', '0.063 in = 1.6002 mm', '3BF', 'F3'],
  ] as const) {
    const row = within(panel).getByText(label).parentElement
    expect(row?.textContent).toContain('几何 ' + geometry)
    expect(row?.textContent).toContain('标注 ' + annotation)
    expect(row?.textContent).toContain('块参照句柄 ' + insert)
    expect(row?.textContent).toContain('文字句柄 ' + text)
  }
  click(details)
  expect(button(sideDetails).getAttribute('aria-expanded')).toBe('true')
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({ action: 'precision-list', sessionId: 'scale' })
})

it('侧视使用独立比例，逐项提示差异并保留标注末尾的零', async () => {
  const scaled = {
    ...side, scale: 2, thickness: { ...side.thickness, raw: 0.75 }, faceDiameter: { ...side.faceDiameter, raw: 2.75 },
    faceHeight: { ...side.faceHeight, raw: 0.121, value: 0.06 },
  }
  await open([{ ...source, flangeScale: { ...evidence, side: scaled } }])
  expect(screen.getByText('基体净厚需人工核对：几何 9.525 mm，标注 9.652 mm。')).toBeTruthy()
  expect(screen.getByText('凸台直径需人工核对：几何 34.925 mm，标注 35.052 mm。')).toBeTruthy()
  expect(screen.getByText('凸台高度需人工核对：几何 1.5367 mm，标注 1.524 mm。')).toBeTruthy()
  click(sideDetails)
  expect(screen.getByText('几何 0.0605 in = 1.5367 mm')).toBeTruthy()
  expect(screen.getByText('标注 0.060 in = 1.524 mm')).toBeTruthy()
})

it('侧视超出标注半个末位时契约拒绝，去除侧视的端视仍有效', () => {
  const invalid = { ...side, faceHeight: { ...side.faceHeight, raw: 0.04999 } }
  expect(precisionReview.safeParse({ ...source, flangeScale: { ...evidence, side: invalid } }).success).toBe(false)
  expect(precisionReview.safeParse(source).success).toBe(true)
})

it('英文摘要在展开前说明仅依据 DWG，原图版次与 PDF 仍待核对', async () => {
  document.documentElement.lang = 'en'
  vi.stubGlobal('dshDesktop', { cadDrawing })
  cadDrawing.mockResolvedValueOnce([{ ...source, flangeScale: { ...evidence, side } }])
  render(<CadPrecisionReview sessionId="scale" />)
  expect(await screen.findByText(
    'Based on the DWG only. Verify the original drawing revision and PDF. Converted values are for comparison only.',
  )).toBeTruthy()
  expect(button('Conversions and source handles').getAttribute('aria-expanded')).toBe('false')
  expect(screen.getByText('Verify raised face height manually. Geometry 1.5875 mm, annotation 1.6002 mm.')).toBeTruthy()
  click('Side view conversions and source handles')
  expect(screen.getByText('Annotation 0.063 in = 1.6002 mm')).toBeTruthy()
})

it('切图后收起依据并使用新图的比例、孔数和句柄', async () => {
  await open([source, {
    ...source, jobId: 'b'.repeat(64), name: '另一张图.dwg',
    flangeScale: {
      ...evidence, scale: 2, outerHandle: 'AA', holeHandles: ['11', '12', '13'],
      outer: { ...evidence.outer, raw: 7 }, hole: { ...evidence.hole, raw: 1.24 }, pitch: { ...evidence.pitch, raw: 4.75 },
    },
  }])
  click(details)
  await choose('选择图纸', '另一张图.dwg')
  expect(button(details).getAttribute('aria-expanded')).toBe('false')
  expect(screen.getByText('图面 ×2 · 3 孔')).toBeTruthy()
  click(details)
  expect(screen.getByText('孔径 · 图面 Ø1.24')).toBeTruthy()
  expect(screen.getByText('孔圆句柄 11、12、13')).toBeTruthy()
  expect(screen.queryByText('外圆句柄 A1')).toBeNull()
  expect(cadDrawing).toHaveBeenCalledOnce()
})
