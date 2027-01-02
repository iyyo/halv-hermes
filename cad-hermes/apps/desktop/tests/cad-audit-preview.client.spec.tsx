// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { AuditIssue, DrawingAudit } from '../src/cad-audit-contract.ts'
import { CadAuditDialog } from '../src/client/cad-audit-dialog.tsx'
import { choose } from './cad-flange-group-controls.fixture.ts'
import { button, click, jobId, ticketId, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const api = { cadDrawing }
const sessionId = 'audit-preview'
const hash = 'b'.repeat(64)
const image = { data: 'AAAA', mediaType: 'image/png', width: 1200, height: 800 }
const issue: AuditIssue = {
  category: 'dimension', title: '尺寸文字重叠', detail: 'D1 与 D2', location: '句柄 6D',
  pdf: { page: 2, hash, bboxRatio: [.3, .45, .06, .025] },
}
const other: AuditIssue = {
  category: 'review', title: '尺寸越框', detail: '', location: '',
  pdf: { page: 1, hash, bboxRatio: [.7, .6, .2, .1] },
}
const legacy: AuditIssue = { category: 'review', title: '核对基准', detail: '', location: '句柄 33' }
const report: DrawingAudit = {
  jobId, name: '法兰.dwg', version: '13.4.0', completed: true, partial: false,
  dimensions: 5, anomalies: 1, warnings: 0, errors: 0, candidates: 5,
  conflicts: 0, review: 0, duplicates: 0, notes: [], issues: [issue, other, legacy],
}
const first = '定位 PDF · 第 2 页 · 尺寸文字重叠'
const second = '定位 PDF · 第 1 页 · 尺寸越框'
const request = { action: 'audit-image', sessionId, jobId, page: 2, hash }
const preview = { name: '原图预览' }
const marker = { name: '当前来源位置框 · 尺寸文字重叠' }

async function open(issues = report.issues) {
  cadDrawing.mockResolvedValueOnce({ ...report, issues })
  const view = render(<CadAuditDialog api={api} sessionId={sessionId} jobId={jobId} />)
  click('审图详情')
  await screen.findByRole('button', { name: first })
  return view
}

it('按当前问题的原件摘要和页码读取并缩放，切换只显示一处，再点收起', async () => {
  await open()
  expect(cadDrawing).toHaveBeenCalledTimes(1)
  expect(screen.getAllByRole('button', { name: /定位 PDF/u })).toHaveLength(2)
  cadDrawing.mockResolvedValue(image)
  click(first)
  const box = await screen.findByRole('img', marker)
  expect(cadDrawing).toHaveBeenLastCalledWith(request)
  expect(screen.getByRole('img', { name: '原图预览 · 第 2 页' })).toBeTruthy()
  expect(parseFloat(box.style.left)).toBeCloseTo(30)
  expect(parseFloat(box.style.top)).toBeCloseTo(45)
  expect(parseFloat(box.style.width)).toBeCloseTo(6)
  expect(parseFloat(box.style.height)).toBeCloseTo(2.5)
  expect(button('收起 PDF · 第 2 页 · 尺寸文字重叠').getAttribute('aria-expanded')).toBe('true')
  click('放大')
  expect(screen.getByLabelText('缩放比例').textContent).toBe('300%')
  click('适合宽度')
  expect(screen.getByLabelText('缩放比例').textContent).toBe('100%')
  click(second)
  const article = screen.getAllByRole('article')[1]!
  await within(article).findByRole('img', { name: '当前来源位置框 · 尺寸越框' })
  expect(cadDrawing).toHaveBeenLastCalledWith({ ...request, page: 1 })
  expect(screen.getAllByRole('region', preview)).toHaveLength(1)
  expect(screen.queryByRole('img', marker)).toBeNull()
  expect(button(first).getAttribute('aria-expanded')).toBe('false')
  click('收起 PDF · 第 1 页 · 尺寸越框')
  expect(screen.queryByRole('region', preview)).toBeNull()
  expect(cadDrawing).toHaveBeenCalledTimes(3)
})

it('翻页、筛选和复查立即收起预览，旧请求和复查失败不会恢复选中', async () => {
  await open([issue, ...Array<AuditIssue>(7).fill(legacy), other])
  const slow = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(slow.promise)
  click(first)
  expect(screen.getByText('正在读取原图')).toBeTruthy()
  click('下一页')
  expect(screen.queryByRole('region', preview)).toBeNull()
  cadDrawing.mockResolvedValueOnce(image)
  click(second)
  await screen.findByRole('img', { name: '当前来源位置框 · 尺寸越框' })
  await act(async () => { slow.reject(new Error('过期错误')) })
  expect(screen.queryByText('过期错误')).toBeNull()
  await choose('问题分类', '尺寸异常 1')
  expect(screen.queryByRole('region', preview)).toBeNull()
  cadDrawing.mockResolvedValueOnce(image)
  click(first)
  await screen.findByRole('img', marker)
  const recheck = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(recheck.promise)
  button('重新审图').focus()
  click('重新审图')
  expect(screen.queryByRole('region', preview)).toBeNull()
  expect(button(first)).toHaveProperty('disabled', true)
  await act(async () => { recheck.reject(new Error('复查失败')) })
  expect(document.activeElement).toBe(button('重新审图'))
  expect(screen.getByText('复查失败')).toBeTruthy()
  expect(button(first).getAttribute('aria-expanded')).toBe('false')
})

it('权限受限和换版显示可重试的行内提示，重试沿用原摘要', async () => {
  await open()
  cadDrawing.mockRejectedValueOnce(new Error("Error invoking remote method 'cad': Error: 无权查看此 PDF。"))
    .mockRejectedValueOnce(new Error('原 PDF 已变化，请重新审图。'))
    .mockRejectedValueOnce(new Error('EACCES: permission denied, C:\\private\\secret.pdf'))
    .mockResolvedValueOnce(image)
  click(first)
  await screen.findByText('无权查看此 PDF。')
  click('重试')
  await screen.findByText('原 PDF 已变化，请重新审图。')
  click('重试')
  await screen.findByText(/无法预览本版 PDF/u)
  expect(screen.queryByText(/secret.pdf/u)).toBeNull()
  expect(screen.queryByRole('img', marker)).toBeNull()
  click('重试')
  await screen.findByRole('img', marker)
  expect(cadDrawing.mock.calls.slice(1)).toEqual([[request], [request], [request], [request]])
})

it('关闭重开和换图版后丢弃旧预览响应', async () => {
  const view = await open()
  const closed = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(closed.promise)
  click(first)
  click('关闭')
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  cadDrawing.mockResolvedValueOnce(report)
  click('审图详情')
  await screen.findByRole('button', { name: first })
  await act(async () => { closed.resolve(image) })
  expect(screen.queryByRole('region', preview)).toBeNull()
  const replaced = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(replaced.promise)
  click(first)
  view.rerender(<CadAuditDialog api={api} sessionId={sessionId} jobId={ticketId} />)
  expect(screen.queryByRole('dialog')).toBeNull()
  cadDrawing.mockResolvedValueOnce({ ...report, jobId: ticketId })
  click('审图详情')
  await screen.findByRole('button', { name: first })
  await act(async () => { replaced.resolve(image) })
  expect(screen.queryByRole('region', preview)).toBeNull()
})
