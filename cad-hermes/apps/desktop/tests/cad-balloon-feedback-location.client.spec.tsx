// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { BalloonPlan } from '../src/cad-balloon-contract.ts'
import type { feedbackTicket } from '../src/cad-feedback-contract.ts'
import { FlangeHistory } from '../src/client/cad-flange-history.tsx'
import { cadDrawing, current, open, sessionId } from './cad-balloon-workspace.fixture.tsx'
import { button, click, jobId, ticketId } from './cad-flange-workspace.fixture.ts'
import './cad-flange-group-controls.fixture.ts'

type Ticket = ReturnType<typeof feedbackTicket.parse>
const bore = current.rows.find(row => row.number === 2)
if (!bore) throw new Error('缺少内孔气泡')
const balloon = {
  operation: current.operation, mode: current.mode, revision: current.revision,
  number: bore.number, key: bore.key, signature: bore.signature, itemId: jobId + '/bore', problem: '错误' as const,
}
const ticket: Ticket = {
  id: ticketId, drawingId: jobId, category: '气泡', description: '请核对内孔', balloon,
  state: 'ACTIVE', revision: 6, createdAt: '2026-12-29T10:00:00',
}
const entry = '精车 · 按组 · 修订 2 · 气泡 02 错误'

async function showTicket(detail = ticket, id = ticket.id) {
  cadDrawing.mockResolvedValueOnce({ rows: [{ ...ticket, id }], total: 1 }).mockResolvedValueOnce({ ticket: detail, events: [] })
  fireEvent.click(await screen.findByText('反馈记录'))
  fireEvent.click(await screen.findByText(entry))
  await screen.findByText(detail.description)
}

async function closeHistory() {
  const history = screen.getByRole('dialog', { name: /工单详情/u })
  fireEvent.click(within(history).getByRole('button', { name: '关闭' }))
  await waitFor(() => { expect(document.activeElement?.textContent).toBe('反馈记录') })
}

it('从 01 的反馈记录定位 02，关闭两层弹窗，切换和重复定位均聚焦图面编号', async () => {
  await open()
  expect(button('气泡 01').getAttribute('aria-pressed')).toBe('true')
  const target = button('气泡 02')
  for (let attempt = 0; attempt < 2; attempt++) {
    click('反馈')
    await showTicket()
    click('定位气泡 02')
    await waitFor(() => { expect(document.activeElement === target).toBe(true) })
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(target.getAttribute('aria-pressed')).toBe('true')
  }
  expect(cadDrawing).toHaveBeenCalledTimes(6)
})

it('说明发送失败后可查询记录，保留输入和重试号，收到工单后可定位', async () => {
  await open()
  click('反馈')
  const input = await screen.findByLabelText('问题说明')
  fireEvent.change(input, { target: { value: '  请查看外径  ' } })
  cadDrawing.mockRejectedValueOnce(new Error('offline'))
  click('提交反馈')
  await screen.findByText(/待发送/u)
  const request = cadDrawing.mock.calls.at(-1)
  await showTicket()
  expect(button('定位气泡 02')).toHaveProperty('disabled', true)
  expect(screen.getByText(/提交或清空问题说明/u)).toBeDefined()
  fireEvent.click(button('定位气泡 02'))
  await closeHistory()
  expect(input).toHaveProperty('value', '  请查看外径  ')
  cadDrawing.mockResolvedValueOnce({ ticket: ticketId })
  click('重试')
  await screen.findByText(/已提交 · 工单号/u)
  expect(cadDrawing.mock.calls.at(-1)).toEqual(request)
  await showTicket()
  click('定位气泡 02')
  await waitFor(() => { expect(document.activeElement?.getAttribute('aria-label')).toBe('气泡 02') })
})

it('未发送工单回复阻止定位，回复在途禁用，失败后原号重试', async () => {
  await open()
  click('反馈')
  const reply: Ticket = { ...ticket, state: 'NEED_INFO' }
  await showTicket(reply)
  fireEvent.change(screen.getByLabelText('补充说明'), { target: { value: '内孔尺寸有误' } })
  expect(button('定位气泡 02')).toHaveProperty('disabled', true)
  const pending = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(pending.promise)
  click('提交补充')
  const request = cadDrawing.mock.calls.at(-1)
  fireEvent.click(button('定位气泡 02'))
  expect(button('返回记录')).toHaveProperty('disabled', true)
  await act(async () => { pending.reject(new Error('offline')) })
  await screen.findByText(/未收到回执/u)
  await closeHistory()
  await showTicket({ ...ticket, id: jobId }, jobId)
  expect(button('定位气泡 02')).toHaveProperty('disabled', true)
  expect(screen.getByText(/提交或清空工单回复/u)).toBeDefined()
  await closeHistory()
  await showTicket(reply)
  expect(screen.getByLabelText('补充说明')).toHaveProperty('value', '内孔尺寸有误')
  const updated = { ...ticket, revision: ticket.revision + 1 }
  cadDrawing.mockResolvedValueOnce(updated).mockResolvedValueOnce({ ticket: updated, events: [] })
  click('提交补充')
  await screen.findByText('处理中')
  expect(cadDrawing.mock.calls.at(-2)).toEqual(request)
  expect(button('定位气泡 02')).toHaveProperty('disabled', false)
})

it('发送当前气泡的反馈后仍保留历史工单的补充草稿', async () => {
  await open()
  click('反馈')
  const input = await screen.findByLabelText('问题说明')
  const detail: Ticket = { ...ticket, state: 'NEED_INFO' }
  await showTicket(detail)
  fireEvent.change(screen.getByLabelText('补充说明'), { target: { value: '内孔待复测' } })
  await closeHistory()
  fireEvent.change(input, { target: { value: '外径标注偏移' } })
  cadDrawing.mockResolvedValueOnce({ ticket: jobId })
  click('提交反馈')
  await screen.findByText(/已提交 · 工单号/u)
  await showTicket(detail)
  expect(screen.getByLabelText('补充说明')).toHaveProperty('value', '内孔待复测')
  expect(button('定位气泡 02')).toHaveProperty('disabled', true)
})

function history(plan: BalloonPlan) {
  const onLocate = vi.fn<(key: string) => void>()
  render(<FlangeHistory api={{ cadDrawing }} sessionId={sessionId} jobId={jobId}
    balloon={{ plan, onLocate, finalFocus: () => false, unsent: false, sending: false }} />)
  return onLocate
}

it.each([
  { id: jobId }, { drawingId: ticketId }, { category: '孔位' }, { balloon: null }, { featureId: 'hole-0-of-1' },
  ...[{ operation: '磨削' }, { mode: 'hole' as const }, { revision: ticket.revision }, { itemId: jobId + '/outer' },
    { signature: 'changed' }, { number: 1 }, { key: 'unknown' }].map(patch => ({ balloon: { ...balloon, ...patch } })),
])('工单定位不匹配时仍可查看详情 %j', async (patch) => {
  const onLocate = history(current)
  await showTicket({ ...ticket, ...patch })
  expect(screen.queryByRole('button', { name: /定位气泡/u })).toBeNull()
  expect(onLocate).not.toHaveBeenCalled()
})

it('同号停用气泡不能定位', async () => {
  history({ ...current, rows: current.rows.map(row => ({ ...row, retired: true })) })
  await showTicket()
  expect(screen.queryByRole('button', { name: /定位气泡/u })).toBeNull()
})

it('工单和草稿属于同一张其他图版时不能跳出当前图版', async () => {
  history({ ...current, jobId: ticketId })
  await showTicket({ ...ticket, drawingId: ticketId })
  expect(screen.queryByRole('button', { name: /定位气泡/u })).toBeNull()
})

it('逐孔工单必须命中同一孔实例，未放置的活动行也能返回清单', async () => {
  const featureId = 'hole-1-of-4'
  const key = JSON.stringify([balloon.itemId, featureId])
  const row = { key, signature: balloon.signature, number: 2, locked: false, center: null, retired: false }
  const onLocate = history({ ...current, mode: 'hole', rows: [row] })
  const detail: Ticket = { ...ticket, featureId, balloon: { ...balloon, key, mode: 'hole' } }
  await showTicket({ ...detail, featureId: 'hole-3-of-4' })
  expect(screen.queryByRole('button', { name: /定位气泡/u })).toBeNull()
  cadDrawing.mockResolvedValueOnce({ ticket: detail, events: [] })
  click('刷新')
  fireEvent.click(await screen.findByRole('button', { name: '定位气泡 02' }))
  expect(onLocate).toHaveBeenCalledExactlyOnceWith(key)
})
