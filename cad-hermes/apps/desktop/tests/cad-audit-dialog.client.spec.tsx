// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import { CadAuditDialog } from '../src/client/cad-audit-dialog.tsx'
import { DrawingActions } from '../src/client/cad-local-actions.tsx'
import { choose } from './cad-flange-group-controls.fixture.ts'
import { button, click, first, jobId, ticketId, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const sessionId = 'audit-session'
const report = {
  jobId, name: '法兰.dwg', version: '13.4.0', completed: true, partial: false,
  dimensions: 5, anomalies: 1, warnings: 0, errors: 0, candidates: 5,
  conflicts: 1, review: 0, duplicates: 0, notes: [],
  issues: [{ category: 'dimension', title: '轴段长度', detail: '图上标注 250 · 几何回读 180 mm', location: '句柄 6D' }],
}
const props = { sessionId, api: { cadDrawing }, retryPdf() {}, retrying: false, retryError: undefined }
const drawing = { ...first, hasAudit: true }

it('opens only an audited revision and displays the conflicting value before rechecking', async () => {
  const { rerender } = render(<DrawingActions {...props} drawing={first} />)
  expect(screen.queryByRole('button', { name: '审图详情' })).toBeNull()
  rerender(<DrawingActions {...props} drawing={drawing} />)
  expect(cadDrawing).not.toHaveBeenCalled()
  cadDrawing.mockResolvedValueOnce(report)
  click('审图详情')
  await screen.findByText(report.issues[0]?.detail ?? '')
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'audit-read', sessionId, jobId })
  expect(screen.getByText('句柄 6D')).toBeDefined()
  expect(screen.getByText('冲突 1')).toBeDefined()
  const retry = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(retry.promise)
  click('重新审图')
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'audit-recheck', sessionId, jobId })
  expect(button('重新审图').hasAttribute('disabled')).toBe(true)
  expect(screen.getByText('正在复查当前图版')).toBeDefined()
  await act(async () => { retry.resolve({ ...report, issues: [], anomalies: 0, conflicts: 0 }) })
  await screen.findByText('本次检查未发现异常，加工前仍需工程复核。')
  expect(screen.getByText('法兰.dwg · 本次复查')).toBeDefined()
  click('关闭')
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(button('下载 DWG 源文件').hasAttribute('disabled')).toBe(false)
})

it('rejects the wrong revision, retries the read and distinguishes an unavailable check from a clean one', async () => {
  render(<DrawingActions {...props} drawing={drawing} />)
  cadDrawing.mockResolvedValueOnce({ ...report, jobId: ticketId })
  click('审图详情')
  await screen.findByText('审图记录与当前图版不符，请重新读取。')
  cadDrawing.mockResolvedValueOnce({ ...report, completed: false, issues: [], anomalies: 0 })
  click('重新读取')
  await screen.findByText(/审图未完成/u)
  expect(screen.queryByText(/未发现异常/u)).toBeNull()
  expect(screen.queryByText('句柄 6D')).toBeNull()
})

it('starts at the first issue on each page and keeps the position and keyboard focus on a failed recheck', async () => {
  const issues = Array.from({ length: 17 }, (_, i) => ({ ...report.issues[0], title: `问题 ${i + 1}` }))
  const pending = Promise.withResolvers<unknown>()
  cadDrawing.mockResolvedValueOnce({ ...report, issues }).mockReturnValueOnce(pending.promise)
  render(<DrawingActions {...props} drawing={drawing} />)
  click('审图详情')
  await screen.findByText('问题 1')
  const viewport = screen.getByRole('region', { name: '审图问题' })
  expect(viewport.tabIndex).toBe(0)
  viewport.scrollTop = 480
  click('下一页')
  expect(viewport.scrollTop).toBe(0)
  expect(screen.getByText('问题 9')).toBeDefined()
  viewport.scrollTop = 110
  button('重新审图').focus()
  click('重新审图')
  expect(document.activeElement).toBe(button('关闭'))
  await act(async () => { pending.reject(new Error('复查失败')) })
  expect(screen.getByText('复查失败')).toBeDefined()
  expect(document.activeElement).toBe(button('重新审图'))
  expect(viewport.scrollTop).toBe(110)
  expect(screen.getByText('2 / 3')).toBeDefined()
  cadDrawing.mockResolvedValueOnce({ ...report, completed: false })
  click('重新审图')
  await screen.findByText(/复查未完成/u)
  expect(screen.getByText('问题 9')).toBeDefined()
  cadDrawing.mockResolvedValueOnce(report)
  click('重新审图')
  await screen.findByText('法兰.dwg · 本次复查')
  expect(viewport.scrollTop).toBe(0)
  expect(screen.queryByText('问题 9')).toBeNull()
})

it('closes the old dialog when the selected drawing changes during a check', async () => {
  const slow = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(slow.promise)
  const view = render(<DrawingActions {...props} drawing={drawing} />)
  click('审图详情')
  await screen.findByText('正在读取审图记录')
  view.rerender(<DrawingActions {...props} drawing={{ ...drawing, jobId: ticketId }} />)
  await act(async () => { slow.resolve(report) })
  expect(screen.queryByRole('dialog')).toBeNull()
  cadDrawing.mockResolvedValueOnce({ ...report, jobId: ticketId, issues: [], anomalies: 0, conflicts: 0 })
  click('审图详情')
  await screen.findByText(/未发现异常/u)
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'audit-read', sessionId, jobId: ticketId })
  expect(screen.queryByText('句柄 6D')).toBeNull()
})

it('discards a late response when the user closes and opens the dialog again', async () => {
  const slow = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(slow.promise).mockResolvedValueOnce({ ...report, partial: true, issues: [] })
  render(<DrawingActions {...props} drawing={drawing} />)
  click('审图详情')
  await screen.findByText('正在读取审图记录')
  click('关闭')
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  click('审图详情')
  await screen.findByText(/结果不完整/u)
  await act(async () => { slow.resolve(report) })
  expect(screen.queryByText('句柄 6D')).toBeNull()
  expect(screen.getByText(/结果不完整/u)).toBeDefined()
})

it('filters actual issues before paging and keeps the local review on failed rechecks', async () => {
  const issues = Array.from({ length: 20 }, (_, i) => ({
    category: i % 2 ? 'review' : 'dimension', title: `标注 ${i + 1}`, detail: `实测 ${i}`, location: `句柄 ${i}`,
  }))
  const local = { ...report, localOnly: true, completed: false, issues, notes: ['方头按原图版核对'] }
  const retry = Promise.withResolvers<unknown>()
  cadDrawing.mockResolvedValueOnce(local).mockReturnValueOnce(retry.promise)
  render(<DrawingActions {...props} drawing={drawing} />)
  click('审图详情')
  await screen.findByText('法兰.dwg · 图版复核')
  expect(screen.getByText('仅核对本地图版与 DWG 回读。启用卖鱼佬 CAD 后可重新审图。')).toBeDefined()
  expect(screen.getByText('方头按原图版核对')).toBeDefined()
  expect(screen.queryByText(/内核|文件规范|尺寸标注|检验气泡候选|审图未完成/u)).toBeNull()
  const region = screen.getByRole('region', { name: '审图问题' })
  expect(region.tabIndex).toBe(0)
  expect(screen.getAllByRole('article')).toHaveLength(8)
  click('下一页')
  region.scrollTop = 50
  await choose('问题分类', '待核对 10')
  expect(region.scrollTop).toBe(0)
  expect(region.textContent?.startsWith('标注 2')).toBe(true)
  expect(screen.getByText('1 / 2')).toBeDefined()
  expect(screen.getByText('标注 2')).toBeDefined()
  expect(screen.queryByText('标注 1')).toBeNull()
  click('下一页')
  expect(document.activeElement).toBe(region)
  expect(screen.getAllByRole('article')).toHaveLength(2)
  expect(screen.getByText('标注 18')).toBeDefined()
  expect(screen.getByText('实测 17')).toBeDefined()
  expect(screen.getByText('句柄 17')).toBeDefined()
  region.scrollTop = 75
  click('重新审图')
  expect(screen.getByRole('combobox')).toHaveProperty('disabled', true)
  expect(button('上一页')).toHaveProperty('disabled', true)
  await act(async () => { retry.resolve({ ...local, notes: [], issues: [] }) })
  await screen.findByText(/复查未完成/u)
  expect(screen.getByRole('combobox').textContent).toContain('待核对 10')
  expect(screen.getByText('2 / 2')).toBeDefined()
  expect(screen.getByText('标注 18')).toBeDefined()
  expect(region.scrollTop).toBe(75)
  await choose('问题分类', '全部问题 20')
  expect(screen.getByText('1 / 3')).toBeDefined()
  expect(screen.getByText('方头按原图版核对')).toBeDefined()
  cadDrawing.mockResolvedValueOnce(report)
  click('重新审图')
  await screen.findByText('法兰.dwg · 本次复查')
  expect(screen.getByText('内核 13.4.0')).toBeDefined()
  expect(screen.queryByRole('combobox')).toBeNull()
  expect(screen.queryByText(/仅核对本地图版/u)).toBeNull()
})

it('keeps a notes-only local review readable without claiming a clean kernel check', async () => {
  cadDrawing.mockResolvedValueOnce({ ...report, localOnly: true, completed: false, notes: ['方头规则未命中'], issues: [] })
  render(<DrawingActions {...props} drawing={drawing} />)
  click('审图详情')
  await screen.findByText('方头规则未命中')
  expect(screen.queryByText(/内核|未发现异常|审图未完成/u)).toBeNull()
  expect(button('重新审图')).toHaveProperty('disabled', false)
})

it('keeps the rule and feature list accessible without offering a recheck when DWG readback is missing', async () => {
  cadDrawing.mockResolvedValueOnce({ ...report, completed: false, localOnly: true, missingReadback: true, notes: ['企标 V2'] })
  render(<DrawingActions {...props} drawing={drawing} />)
  click('审图详情')
  await screen.findByText('仅显示本版要求和特性清单。缺少 DWG 回读，重新出图后可复查。')
  expect(screen.getByText('企标 V2')).toBeDefined()
  expect(screen.getByText('句柄 6D')).toBeDefined()
  expect(screen.queryByRole('button', { name: /重新审图|重新读取/u })).toBeNull()
  expect(screen.queryByText(/内核|启用卖鱼佬/u)).toBeNull()
})

it('isolates unkeyed session and revision switches even when an earlier recheck rejects during the next read', async () => {
  const old = Promise.withResolvers<unknown>()
  const current = Promise.withResolvers<unknown>()
  cadDrawing.mockResolvedValueOnce(report).mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
  const view = render(<CadAuditDialog api={props.api} sessionId={sessionId} jobId={jobId} />)
  click('审图详情')
  await screen.findByText('句柄 6D')
  click('重新审图')
  view.rerender(<CadAuditDialog api={props.api} sessionId="other" jobId={jobId} />)
  expect(screen.queryByRole('dialog')).toBeNull()
  click('审图详情')
  await act(async () => { old.reject(new Error('旧版复查失败')) })
  expect(screen.queryByText('旧版复查失败')).toBeNull()
  expect(screen.getByText('正在读取审图记录')).toBeDefined()
  expect(button('重新读取')).toHaveProperty('disabled', true)
  view.rerender(<CadAuditDialog api={props.api} sessionId="other" jobId={ticketId} />)
  await act(async () => { current.resolve(report) })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByText('句柄 6D')).toBeNull()
})
