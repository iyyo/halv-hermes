// @vitest-environment jsdom
import { useCallback, useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { PrecisionDecision, PrecisionRow } from '../src/cad-precision-contract.ts'
import { decisionFor, PrecisionRowEditor, type PrecisionEdit } from '../src/client/cad-precision-row.tsx'
import { choose } from './cad-flange-group-controls.fixture.ts'
import { click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const jobId = 'a'.repeat(64)
const row: PrecisionRow = {
  id: '12/A', handle: 'A', view: '法兰 · 12', unit: 'mm', status: '冲突',
  options: [
    { id: 'native', label: '原生测量', text: '6', value: 6 },
    { id: 'pdf-0', page: 1, label: 'PDF 第 1 页候选', text: '7', value: 7, pdfBlocked: true },
    { id: 'pdf-1', page: 2, label: 'PDF 第 2 页候选', text: '8', value: 8 },
  ],
}
const pdf = { id: row.id, source: 'pdf-1', value: 8 }
const draft = { source: pdf.source, reason: '', value: '' }
const label = 'PDF 视图/特性位置'
const location = '主视图右上角法兰孔'

function Editor({ saved, pending = false, blocked = false }: {
  saved?: PrecisionDecision
  pending?: boolean
  blocked?: boolean
}) {
  const [edit, setEdit] = useState<PrecisionEdit>()
  const update = useCallback((_id: string, next?: PrecisionEdit) => { setEdit(next) }, [])
  return <PrecisionRowEditor sessionId="session" jobId={jobId} format="DXF" row={{ ...row, pdfBlocked: blocked }}
    saved={saved} pending={pending} edit={edit} disabled={false} zh update={update} />
}

it('PDF 位置去除首尾空格后须为 1 至 120 字，其他来源不提交位置', () => {
  expect(decisionFor(row, draft)).toBeUndefined()
  expect(decisionFor(row, { ...draft, pdfView: '  ' })).toBeUndefined()
  expect(decisionFor(row, { ...draft, pdfView: '孔'.repeat(121) })).toBeUndefined()
  const pdfView = '孔'.repeat(120)
  expect(decisionFor(row, { ...draft, pdfView: ' ' + pdfView + ' ' })).toEqual({ ...pdf, pdfView })
  expect(decisionFor(row, { ...draft, source: 'native', pdfView })).toEqual({ id: row.id, source: 'native', value: 6 })
})

it('只限制受阻页，仍可定位，另一页可选并填写视图', async () => {
  vi.stubGlobal('dshDesktop', { cadDrawing })
  cadDrawing.mockResolvedValueOnce({ data: 'AAAA', mediaType: 'image/png', width: 100, height: 100 })
  render(<Editor />)
  expect(decisionFor(row, { ...draft, source: 'pdf-0', pdfView: location })).toBeUndefined()
  expect(screen.queryByLabelText(label)).toBeNull()
  click('定位 · 7 mm')
  expect(cadDrawing).toHaveBeenCalledWith({ action: 'precision-image', sessionId: 'session', jobId, pageId: '1' })
  await screen.findByRole('img')
  click('收起预览')
  fireEvent.click(screen.getByRole('combobox', { name: '确认依据 12/A' }))
  const option = await screen.findByRole('option', { name: 'PDF 第 2 页候选 · 8 mm' })
  expect(screen.queryByRole('option', { name: /PDF 第 1 页/u })).toBeNull()
  fireEvent.pointerEnter(option, { pointerType: 'mouse' })
  fireEvent.pointerDown(option, { pointerType: 'mouse', button: 0 })
  fireEvent.click(option, { detail: 1 })
  expect(screen.getByText('法兰 · 12 · A')).toBeTruthy()
  expect(screen.getByText('DXF 块/视图 · 句柄')).toBeTruthy()
  const input = screen.getByLabelText(label)
  expect(input).toHaveProperty('maxLength', 120)
  expect(input).toHaveProperty('required', true)
  expect(screen.getByRole('alert')).toBeTruthy()
  fireEvent.change(input, { target: { value: location } })
  expect(screen.queryByRole('alert')).toBeNull()
})

it('整行限制 PDF 后仍可选原生测量和手动更正', async () => {
  render(<Editor blocked />)
  expect(decisionFor({ ...row, pdfBlocked: true }, { ...draft, pdfView: location })).toBeUndefined()
  await choose('确认依据 12/A', '原生测量 · 6 mm')
  await choose('确认依据 12/A', '手动更正')
  expect(screen.getByLabelText('更正原因')).toBeTruthy()
  expect(screen.queryByLabelText(label)).toBeNull()
})

it('旧版 PDF 待核对时允许补录，编辑后显示未保存', () => {
  const view = render(<Editor saved={pdf} pending />)
  expect(screen.getByText('已保存 · 待核对')).toBeTruthy()
  expect(view.container.querySelector('[data-state="warning"]')).toBeTruthy()
  const input = screen.getByLabelText(label)
  expect(input).toHaveProperty('value', '')
  fireEvent.change(input, { target: { value: location } })
  expect(input).toHaveProperty('value', location)
  expect(screen.getByText('未保存')).toBeTruthy()
  expect(screen.queryByText('已保存 · 待核对')).toBeNull()
})

it('回显已保存位置，并按待核对状态区分确认结果', () => {
  const saved = { ...pdf, pdfView: location }
  const view = render(<Editor saved={saved} pending />)
  expect(screen.getByLabelText(label)).toHaveProperty('value', location)
  expect(screen.getByText('已保存 · 待核对')).toBeTruthy()
  view.rerender(<Editor saved={saved} />)
  expect(screen.getByText('已确认')).toBeTruthy()
})
