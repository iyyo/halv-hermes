// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CadUsageSection } from '../src/client/CadUsageSection.tsx'

beforeEach(() => {
  vi.stubGlobal('matchMedia', vi.fn((media: string) => ({ media, matches: false,
    addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() })))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('shows personal usage and refreshes points and history after check-in', async () => {
  const initial = {
    checkin: { date: '2026-12-24', checkedIn: false, streak: 6, balance: 30 },
    chatTurns: 12,
    skillInvocations: 4,
    drawingArchives: 2,
    pointsHistory: [],
  }
  const checkin = vi.fn().mockResolvedValue({
    ...initial,
    checkin: { ...initial.checkin, checkedIn: true, streak: 7, balance: 40 },
    pointsHistory: [{ id: 7, description: '每日签到 · 连续第 7 天', delta: 10, balanceAfter: 40, createdAt: '2026-12-24' }],
  })
  vi.stubGlobal('halvCadAccount', { read: vi.fn().mockResolvedValue(initial), checkin })
  render(<CadUsageSection />)
  const button = await screen.findByRole('button', { name: '每日签到' })
  fireEvent.click(button)
  expect((await screen.findByText('今日已签到')).getAttribute('data-tone')).toBe('success')
  expect(screen.queryByRole('button', { name: '每日签到' })).toBeNull()
  expect(checkin).toHaveBeenCalledOnce()
  expect(screen.getByText('40', { selector: 'dd' })).toBeDefined()
  expect(screen.getByText('12', { selector: 'dd' })).toBeDefined()
  fireEvent.click(screen.getByRole('tab', { name: '积分明细' }))
  expect(await screen.findByText('每日签到 · 连续第 7 天')).toBeDefined()
  expect(screen.getByText('余额 40')).toBeDefined()
})

it('loads only the selected activity detail when a row is expanded', async () => {
  const history = vi.fn(async (request: { view: string }) => {
    if (request.view === 'events') return { counts: { chat: 1, skill: 0, drawing: 0 }, nextCursor: null,
      items: [{ kind: 'chat', id: '20', label: '校准球阀尺寸', occurredAt: '2026-12-24T11:10:23' }] }
    if (request.view === 'month') return { days: [{ date: '2026-12-23', chat: 1, skill: 0, drawing: 0, checkedIn: true }] }
    return { question: '校准球阀尺寸', answer: '已生成校准报告', model: 'CAD', durationMs: 1200 }
  })
  vi.stubGlobal('halvCadAccount', {
    read: vi.fn().mockResolvedValue({ checkin: { date: '2026-12-24', checkedIn: false, streak: 0, balance: 5 },
      chatTurns: 1, skillInvocations: 0, drawingArchives: 0, pointsHistory: [] }), history,
  })
  render(<CadUsageSection />)
  const row = await screen.findByRole('button', { name: /校准球阀尺寸/ })
  expect(history).toHaveBeenCalledExactlyOnceWith({ view: 'events', date: '2026-12-24', kind: 'all' })
  fireEvent.click(row)
  expect(await screen.findByText('已生成校准报告')).toBeDefined()
  expect(history).toHaveBeenLastCalledWith({ view: 'detail', kind: 'chat', id: '20' })
  fireEvent.click(screen.getByRole('button', { name: /2026-12-24/ }))
  const marker = await screen.findByText('有用量', { selector: 'span' })
  const dateButton = marker.closest('[role="button"]')
  expect(dateButton).not.toBeNull()
  fireEvent.click(dateButton!)
  expect(await screen.findByRole('button', { name: /2026-12-23/ })).toBeDefined()
  expect(history).toHaveBeenLastCalledWith({ view: 'events', date: '2026-12-23', kind: 'all' })
})

it('shows a retry when account usage is unavailable and reads the real balance on retry', async () => {
  const read = vi.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce({
    checkin: { date: '2026-12-24', checkedIn: false, streak: 0, balance: 17 },
    chatTurns: 3,
    skillInvocations: 2,
    drawingArchives: 1,
    pointsHistory: [],
  })
  vi.stubGlobal('halvCadAccount', { read, checkin: vi.fn() })
  render(<CadUsageSection />)
  expect(await screen.findByRole('alert')).toBeDefined()
  expect(screen.queryByText('可用积分')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  expect(await screen.findByText('17', { selector: 'dd' })).toBeDefined()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('keeps the selected day totals visible while loading a different activity filter', async () => {
  const counts = { chat: 1, skill: 2, drawing: 0 }
  const history = vi.fn().mockResolvedValueOnce({
    counts, nextCursor: null,
    items: [{ kind: 'chat', id: '20', label: '校准球阀尺寸', occurredAt: '2026-12-24T11:10:23' }],
  }).mockImplementationOnce(() => new Promise(() => {}))
  vi.stubGlobal('halvCadAccount', {
    read: vi.fn().mockResolvedValue({ checkin: { date: '2026-12-24', checkedIn: false, streak: 0, balance: 5 },
      chatTurns: 1, skillInvocations: 2, drawingArchives: 0, pointsHistory: [] }), history,
  })
  render(<CadUsageSection />)
  fireEvent.click(await screen.findByRole('button', { name: '技能 2' }))
  expect(history).toHaveBeenLastCalledWith({ view: 'events', date: '2026-12-24', kind: 'skill' })
  expect(screen.getByRole('button', { name: '全部 3' })).toBeDefined()
  expect(screen.getByRole('button', { name: '技能 2' }).getAttribute('aria-pressed')).toBe('true')
  expect(screen.queryByText('校准球阀尺寸')).toBeNull()
})
