// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { PrecisionReview } from '../src/cad-precision-contract.ts'
import { CadPrecisionReview } from '../src/client/cad-precision-review.tsx'
import type { RestoreReviewApi } from '../src/client/cad-restore-review-types.ts'
import { click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const sessionId = 'ambiguous-tables'
const list = { action: 'precision-list', sessionId }
const message = 'PDF 中有多张尺寸表，请选取对应图页重新读图。'
const review: PrecisionReview = {
  jobId: 'a'.repeat(64), name: '连接端.dwg · 配套.pdf', revision: 1, units: 'mm', rows: [], decisions: [],
  titleEvidence: { dwg: [], pdf: [], pdfPageText: [true, true] },
}
const tableEvidence: NonNullable<PrecisionReview['tableEvidence']> = {
  page: 2, title: '连接端 DN80', units: 'mm',
  fields: [
    { name: 'DN', value: 80, text: '80' }, { name: 'L', value: 280, text: '280' },
    { name: 'L2', value: 140, text: '140' }, { name: 'D', value: 200, text: 'Ø200' },
    { name: 'D1', value: 160, text: 'Ø160', originRatio: [0.4, 0.7] }, { name: 'D2', value: 132, text: 'Ø132' },
    { name: 'b', value: 24, text: '24' }, { name: 'f', value: 2, text: '2' },
  ],
  holePattern: { count: 8, diameter: 18, text: '8-Ø18' },
}

function open(item: PrecisionReview) {
  const subscribe = vi.fn<NonNullable<RestoreReviewApi['cadDrawingSubscribe']>>().mockReturnValue(vi.fn())
  vi.stubGlobal('dshDesktop', { cadDrawing, cadDrawingSubscribe: subscribe })
  cadDrawing.mockResolvedValueOnce([item])
  render(<CadPrecisionReview sessionId={sessionId} />)
  return subscribe
}

it('多表未选定且没有单表数据时提示重新选页', async () => {
  open({ ...review, tableAmbiguous: true })
  expect((await screen.findByText(message)).getAttribute('role')).toBe('status')
  expect(screen.queryByRole('button', { name: /PDF 尺寸表/u })).toBeNull()
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith(list)
})

it('已展开的审阅更新为多表时，即使仍有表格数据也隐藏表值、孔组和定位入口', async () => {
  const subscribe = open({ ...review, tableEvidence })
  const title = 'PDF 尺寸表 · 第 2 页'
  await screen.findByRole('button', { name: title })
  click(title)
  await screen.findByRole('button', { name: '查看原图位置 · D1 Ø160' })
  expect(screen.getByText('Z-d 8-Ø18')).toBeTruthy()
  expect(screen.queryByText(message)).toBeNull()

  cadDrawing.mockResolvedValueOnce([{ ...review, revision: 2, tableAmbiguous: true, tableEvidence }])
  act(() => { subscribe.mock.calls.at(-1)?.[0]({ sessionId, type: 'precision-updated' }) })
  await screen.findByText(message)
  expect(screen.queryByRole('button', { name: title })).toBeNull()
  expect(screen.queryByRole('button', { name: /查看原图位置/u })).toBeNull()
  for (const field of tableEvidence.fields) expect(screen.queryByText(field.name + ' ' + field.text)).toBeNull()
  expect(screen.queryByText('Z-d 8-Ø18')).toBeNull()
  expect(cadDrawing.mock.calls).toEqual([[list], [list]])
})
