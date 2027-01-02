// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { PrecisionReview } from '../src/cad-precision-contract.ts'
import { CadPrecisionReview } from '../src/client/cad-precision-review.tsx'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const sessionId = 'table-review'
const jobId = 'a'.repeat(64)
const list = { action: 'precision-list', sessionId }
const title = 'PDF 尺寸表 · 第 2 页'
const table: NonNullable<PrecisionReview['tableEvidence']> = {
  page: 2, title: 'Q944F-40C DN80', units: 'mm',
  fields: [
    { name: 'DN', value: 80, text: '80' }, { name: 'L', value: 280, text: '280' },
    { name: 'L2', value: 140, text: '140' }, { name: 'D', value: 200, text: 'Ø200' },
    { name: 'D1', value: 160, text: 'Ø160' }, { name: 'D2', value: 132, text: 'Ø132' },
    { name: 'b', value: 24, text: '24' }, { name: 'f', value: 2, text: '2' },
  ],
  holePattern: { count: 8, diameter: 18, text: '8-Ø18' },
}

async function open(review: Partial<PrecisionReview>) {
  vi.stubGlobal('dshDesktop', { cadDrawing, cadDrawingSubscribe: () => vi.fn() })
  cadDrawing.mockResolvedValueOnce([{
    jobId, name: '阀门.dwg · 配套.pdf', revision: 1, units: 'mm', rows: [], decisions: [],
    titleEvidence: { dwg: [], pdf: [], pdfPageText: [true, true] }, ...review,
  } satisfies PrecisionReview])
  render(<CadPrecisionReview sessionId={sessionId} />)
  await screen.findByRole('region', { name: '精度审阅' })
}

it('没有尺寸表证据时隐藏入口', async () => {
  await open({})
  expect(screen.queryByRole('button', { name: /PDF 尺寸表/u })).toBeNull()
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith(list)
})

it('尺寸表默认折叠，无坐标的尺寸和孔组只显示原文', async () => {
  await open({ tableEvidence: table })
  expect(button(title).getAttribute('aria-expanded')).toBe('false')
  click(title)
  expect(button(title).getAttribute('aria-expanded')).toBe('true')
  const cells = within(await screen.findByRole('group', { name: title }))
  for (const field of table.fields) expect(cells.getByText(field.name + ' ' + field.text)).toBeTruthy()
  expect(cells.getByText('Z-d 8-Ø18')).toBeTruthy()
  expect(cells.queryByRole('button')).toBeNull()
  expect(screen.queryByRole('img', { name: /原图预览/u })).toBeNull()
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith(list)
})

it('切换尺寸和孔组时按表格所在页定位，再点收起，全程只读', async () => {
  await open({
    rows: [{ id: 'A', handle: 'A', view: '主视图', unit: 'mm', status: '待核', options: [] }],
    tableEvidence: {
      ...table,
      fields: table.fields.map(field => field.name === 'D1' ? { ...field, originRatio: [0.4, 0.7] } : field),
      holePattern: { ...table.holePattern, originRatio: [0.8, 0.3] },
    },
  })
  click(title)
  const diameter = '查看原图位置 · D1 Ø160'
  const holes = '查看原图位置 · Z-d 8-Ø18'
  const page = '原图预览 · 第 2 页'
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith(list)
  cadDrawing.mockResolvedValue({ mediaType: 'image/png', data: 'AAAA', width: 800, height: 600 })
  click(diameter)
  await screen.findByRole('img', { name: page })
  const first = screen.getByRole('img', { name: '当前来源位置框 · D1 Ø160' })
  expect(parseFloat(first.style.left)).toBeCloseTo(38.5)
  expect(parseFloat(first.style.top)).toBeCloseTo(68)
  expect(button(diameter).getAttribute('aria-pressed')).toBe('true')
  expect(button(holes).getAttribute('aria-pressed')).toBe('false')

  click(holes)
  const second = await screen.findByRole('img', { name: '当前来源位置框 · Z-d 8-Ø18' })
  expect(parseFloat(second.style.left)).toBeCloseTo(78.5)
  expect(parseFloat(second.style.top)).toBeCloseTo(28)
  expect(screen.queryByRole('img', { name: '当前来源位置框 · D1 Ø160' })).toBeNull()
  expect(button(diameter).getAttribute('aria-pressed')).toBe('false')
  expect(button(holes).getAttribute('aria-pressed')).toBe('true')
  click(holes)
  expect(screen.queryByRole('img', { name: page })).toBeNull()
  expect(button(holes).getAttribute('aria-pressed')).toBe('false')
  expect(button('保存确认')).toHaveProperty('disabled', true)
  expect(cadDrawing.mock.calls).toEqual([[list], [{ action: 'precision-image', sessionId, jobId, pageId: '2' }]])
})
